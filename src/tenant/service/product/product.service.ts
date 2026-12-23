import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Brackets,
  DataSource,
  EntityManager,
  In,
  Like,
  QueryFailedError,
  SelectQueryBuilder,
} from 'typeorm';
import {
  Flavour,
  Product,
  ProductBrand,
  ProductCategory,
  ProductFlavour,
  ProductPricing,
  Uom,
} from 'src/tenant-db/entities/product.entity';
import { Company } from 'src/tenant-db/entities/company.entity';
import { Asset, AssetStatus } from 'src/tenant-db/entities/asset.entity';
import {
  ASSET_RULES,
  AssetEntityType,
  AssetPurpose,
} from '../../config/asset-rules.config';
import { CreateProductDto } from '../../dto/product/create-product.dto';
import { UpdateProductDto } from '../../dto/product/update-product.dto';
import { ActivityLogService } from '../activity-log.service';
import { NotificationService } from '../notification.service';
import { TenantJob, TenantJobService } from '../tenant-job.service';
import { S3Service } from 'src/common/s3/s3.service';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import * as XLSX from 'xlsx';

type ParsedProductImportRow = {
  row: number;
  companyCode: string;
  categorySlug: string;
  brandName: string | null;
  skuCode: string;
  name: string;
  description: string | null;
  hsCode: string | null;
  isActive: boolean;
  flavourSkus: string[];
  uomName: string;
  tradePrice: string;
  retailPrice: string;
  quantity: number;
  gst: string;
  offer: string;
};

@Injectable()
export class ProductService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly s3Service: S3Service,
    private readonly notificationService: NotificationService,
    private readonly tenantJobService: TenantJobService,
  ) {}

  private dedupeAssetIdsPreserveOrder(ids: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of ids) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  private async collectApprovedProductImageUrls(
    manager: EntityManager,
    tenantCode: string,
    assetIds: string[],
    user: { userId: string },
  ): Promise<string[]> {
    const assetRepo = manager.getRepository(Asset);
    const urls: string[] = [];

    for (const assetId of assetIds) {
      const asset = await assetRepo.findOne({ where: { id: assetId } });
      if (!asset) {
        throw new NotFoundException(`Asset ${assetId} not found`);
      }
      if (asset.uploadedById !== user.userId) {
        throw new ForbiddenException(`Not allowed to use asset ${assetId}`);
      }
      if (asset.status !== AssetStatus.APPROVED) {
        throw new BadRequestException(
          `Asset ${assetId} must be confirmed (APPROVED) before attaching to a product`,
        );
      }
      if (asset.purpose !== AssetPurpose.PRODUCT_IMAGE) {
        throw new BadRequestException(`Asset ${assetId} is not a product image`);
      }
      if (asset.entityId != null || asset.attachedAt != null) {
        throw new BadRequestException(`Asset ${assetId} is already linked to an entity`);
      }
      const productImageRules = ASSET_RULES[AssetPurpose.PRODUCT_IMAGE];
      const tempPrefix = `tenants/${tenantCode}/temp/uploads/${asset.id}.`;
      const finalPrefix = `tenants/${tenantCode}/${productImageRules.folder}/${asset.id}.`;
      if (!asset.s3Key.startsWith(tempPrefix) && !asset.s3Key.startsWith(finalPrefix)) {
        throw new BadRequestException(`Asset ${assetId} has an unexpected storage key`);
      }
      urls.push(this.s3Service.getObjectUrl(asset.s3Key));
    }

    return urls;
  }

  private parseCsvIds(value?: string | null): string[] {
    if (!value?.trim()) {
      return [];
    }
    return value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }

  private slugifyImportValue(value: string): string {
    return value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-');
  }

  private flavourSkuPrefix(name: string): string {
    const compact = name.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (!compact) {
      return 'FLV';
    }
    return compact.slice(0, 3).padEnd(3, 'X');
  }

  private async generateFlavourSku(tenantDb: DataSource, name: string): Promise<string> {
    const prefix = this.flavourSkuPrefix(name);
    const existing = await tenantDb
      .getRepository(Flavour)
      .createQueryBuilder('flavour')
      .select(['flavour.id', 'flavour.sku'])
      .where(
        new Brackets((sub) => {
          sub
            .where('flavour.sku = :prefix', { prefix })
            .orWhere('flavour.sku LIKE :pattern', { pattern: `${prefix}%` });
        }),
      )
      .getMany();

    const used = new Set(
      existing.map((flavour) => flavour.sku).filter((sku): sku is string => Boolean(sku)),
    );

    if (!used.has(prefix)) {
      return prefix;
    }

    let sequence = 2;
    while (used.has(`${prefix}${sequence}`)) {
      sequence += 1;
    }

    return `${prefix}${sequence}`;
  }

  private async findOrCreateImportCategory(
    tenantDb: DataSource,
    rawValue: string,
    user: any,
  ): Promise<ProductCategory> {
    const value = rawValue.trim();
    const slug = this.slugifyImportValue(value) || value.toLowerCase();
    const categoryRepo = tenantDb.getRepository(ProductCategory);

    const existing = await categoryRepo
      .createQueryBuilder('category')
      .where('LOWER(category.slug) = LOWER(:slug)', { slug })
      .orWhere('LOWER(category.slug) = LOWER(:raw)', { raw: value })
      .orWhere('LOWER(category.name) = LOWER(:raw)', { raw: value })
      .getOne();
    if (existing) {
      return existing;
    }

    try {
      return await categoryRepo.save(
        categoryRepo.create({
          name: value,
          slug,
          createdBy: user.userId,
        }),
      );
    } catch (error) {
      if (!(error instanceof QueryFailedError)) {
        throw error;
      }
      const created = await categoryRepo
        .createQueryBuilder('category')
        .where('LOWER(category.slug) = LOWER(:slug)', { slug })
        .orWhere('LOWER(category.name) = LOWER(:raw)', { raw: value })
        .getOne();
      if (created) {
        return created;
      }
      throw error;
    }
  }

  private async findOrCreateImportBrand(
    tenantDb: DataSource,
    rawValue: string,
  ): Promise<ProductBrand> {
    const name = rawValue.trim();
    const brandRepo = tenantDb.getRepository(ProductBrand);
    const existing = await brandRepo
      .createQueryBuilder('brand')
      .where('LOWER(brand.name) = LOWER(:name)', { name })
      .getOne();
    if (existing) {
      return existing;
    }

    try {
      return await brandRepo.save(brandRepo.create({ name }));
    } catch (error) {
      if (!(error instanceof QueryFailedError)) {
        throw error;
      }
      const created = await brandRepo
        .createQueryBuilder('brand')
        .where('LOWER(brand.name) = LOWER(:name)', { name })
        .getOne();
      if (created) {
        return created;
      }
      throw error;
    }
  }

  private async findOrCreateImportFlavour(
    tenantDb: DataSource,
    rawValue: string,
  ): Promise<Flavour> {
    const value = rawValue.trim();
    const flavourRepo = tenantDb.getRepository(Flavour);
    const existing = await flavourRepo
      .createQueryBuilder('flavour')
      .where('LOWER(flavour.sku) = LOWER(:value)', { value })
      .orWhere('LOWER(flavour.name) = LOWER(:value)', { value })
      .getOne();
    if (existing) {
      return existing;
    }

    const sku = await this.generateFlavourSku(tenantDb, value);
    try {
      return await flavourRepo.save(flavourRepo.create({ name: value, sku }));
    } catch (error) {
      if (!(error instanceof QueryFailedError)) {
        throw error;
      }
      const created = await flavourRepo
        .createQueryBuilder('flavour')
        .where('LOWER(flavour.sku) = LOWER(:value)', { value })
        .orWhere('LOWER(flavour.name) = LOWER(:value)', { value })
        .orWhere('LOWER(flavour.sku) = LOWER(:sku)', { sku })
        .getOne();
      if (created) {
        return created;
      }
      throw error;
    }
  }

  private async findOrCreateImportUom(
    tenantDb: DataSource,
    rawValue: string,
  ): Promise<Uom> {
    const name = rawValue.trim();
    const uomRepo = tenantDb.getRepository(Uom);
    const existing = await uomRepo
      .createQueryBuilder('uom')
      .where('LOWER(uom.name) = LOWER(:name)', { name })
      .getOne();
    if (existing) {
      return existing;
    }

    const baseUom = await uomRepo.findOne({ where: { isBase: true } });
    const makeBase = !baseUom;

    try {
      return await uomRepo.save(
        uomRepo.create({
          name,
          isBase: makeBase,
          childUomId: makeBase ? null : baseUom.id,
        }),
      );
    } catch (error) {
      if (!(error instanceof QueryFailedError)) {
        throw error;
      }
      const created = await uomRepo
        .createQueryBuilder('uom')
        .where('LOWER(uom.name) = LOWER(:name)', { name })
        .getOne();
      if (created) {
        return created;
      }
      throw error;
    }
  }

  private async ensureCategoryExists(tenantDb: DataSource, categoryId: string) {
    const category = await tenantDb.getRepository(ProductCategory).findOne({
      where: { id: categoryId },
      select: ['id'],
    });
    if (!category) {
      throw new NotFoundException('Product category not found');
    }
  }

  private async ensureBrandExists(tenantDb: DataSource, brandId: string) {
    const brand = await tenantDb.getRepository(ProductBrand).findOne({
      where: { id: brandId },
      select: ['id'],
    });
    if (!brand) {
      throw new NotFoundException('Product brand not found');
    }
  }

  private async ensureCompanyExists(tenantDb: DataSource, companyId: string) {
    const company = await tenantDb.getRepository(Company).findOne({
      where: { id: companyId, isDeleted: false },
      select: ['id', 'isActive'],
    });
    if (!company) {
      throw new NotFoundException('Company not found');
    }
    if (!company.isActive) {
      throw new ConflictException('Company is inactive');
    }
  }

  private async ensureSkuUnique(
    tenantDb: DataSource,
    skuCode: string,
    excludeProductId?: string,
  ) {
    const qb = tenantDb
      .getRepository(Product)
      .createQueryBuilder('product')
      .where('product.skuCode = :skuCode', { skuCode })
      .andWhere('product.isDelete = :isDelete', { isDelete: false });

    if (excludeProductId) {
      qb.andWhere('product.id != :excludeProductId', { excludeProductId });
    }

    const existing = await qb.getOne();
    if (existing) {
      throw new ConflictException('Product with this SKU already exists');
    }
  }

  private async loadFlavoursByIds(tenantDb: DataSource, flavourIds: string[]) {
    const uniqueFlavourIds = [...new Set(flavourIds)];
    const flavours = await tenantDb.getRepository(Flavour).find({
      where: { id: In(uniqueFlavourIds) },
      select: ['id', 'name', 'sku'],
    });

    if (flavours.length !== uniqueFlavourIds.length) {
      throw new NotFoundException('One or more flavours not found');
    }

    return flavours;
  }

  private flavourSkuPart(flavour: Pick<Flavour, 'sku' | 'name'>): string {
    const fromSku = flavour.sku?.trim();
    if (fromSku) {
      return fromSku;
    }

    const compact = flavour.name.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (!compact) {
      return 'FLV';
    }
    return compact.slice(0, 3).padEnd(3, 'X');
  }

  private buildProductFlavourSku(
    productSku: string,
    flavour: Pick<Flavour, 'sku' | 'name'>,
  ): string {
    return `${productSku}-${this.flavourSkuPart(flavour)}`;
  }

  private normalizeDecimal(value?: string): string {
    const trimmed = value?.trim();
    return trimmed ? trimmed : '0';
  }

  private normalizeProductFlavours(
    items: Array<{ flavourId: string; productFlavourSku?: string }>,
  ): Array<{ flavourId: string; productFlavourSku?: string }> {
    const normalized = items.map((item) => {
      const sku = item.productFlavourSku?.trim();
      return {
        flavourId: item.flavourId.trim(),
        ...(sku ? { productFlavourSku: sku } : {}),
      };
    });

    const flavourIds = normalized.map((item) => item.flavourId);
    if (new Set(flavourIds).size !== flavourIds.length) {
      throw new BadRequestException('Duplicate flavourId in flavours list');
    }

    const providedSkus = normalized
      .map((item) => item.productFlavourSku?.toLowerCase())
      .filter((sku): sku is string => Boolean(sku));
    if (new Set(providedSkus).size !== providedSkus.length) {
      throw new BadRequestException('Duplicate productFlavourSku in flavours list');
    }

    return normalized;
  }

  private resolveProductFlavourSku(
    productSku: string,
    flavour: Flavour,
    providedSku?: string,
    existingSku?: string | null,
  ): string {
    if (providedSku?.trim()) {
      return providedSku.trim();
    }
    if (existingSku?.trim()) {
      return existingSku.trim();
    }
    return this.buildProductFlavourSku(productSku, flavour);
  }

  private async ensureUomsExist(tenantDb: DataSource, uomIds: string[]) {
    const uniqueUomIds = [...new Set(uomIds)];
    const count = await tenantDb.getRepository(Uom).count({
      where: { id: In(uniqueUomIds) },
    });

    if (count !== uniqueUomIds.length) {
      throw new NotFoundException('One or more UOMs not found');
    }
  }

  async create(tenantDb: DataSource, tenantCode: string, dto: CreateProductDto, user: any) {
    const categoryId = dto.categoryId.trim();
    const companyId = dto.companyId.trim();
    const brandId = dto.brandId?.trim();
    const skuCode = dto.skuCode.trim();
    const name = dto.name.trim();
    const description = dto.description?.trim() || null;
    const hsCode = dto.hsCode?.trim() || null;
    const productFlavours = this.normalizeProductFlavours(dto.flavours);

    await this.ensureCategoryExists(tenantDb, categoryId);
    await this.ensureCompanyExists(tenantDb, companyId);
    if (brandId) {
      await this.ensureBrandExists(tenantDb, brandId);
    }
    await this.ensureSkuUnique(tenantDb, skuCode);
    const flavours = await this.loadFlavoursByIds(
      tenantDb,
      productFlavours.map((item) => item.flavourId),
    );
    const flavourById = new Map(flavours.map((flavour) => [flavour.id, flavour]));
    await this.ensureUomsExist(
      tenantDb,
      dto.pricing.map((item) => item.uomId.trim()),
    );

    const uniqueAssetIds = dto.assetIds?.length
      ? this.dedupeAssetIdsPreserveOrder(
          dto.assetIds.map((id) => id.trim()).filter(Boolean),
        )
      : [];

    const createdProduct = await tenantDb.transaction(async (manager) => {
      const productRepo = manager.getRepository(Product);
      const productFlavourRepo = manager.getRepository(ProductFlavour);
      const productPricingRepo = manager.getRepository(ProductPricing);
      const assetRepo = manager.getRepository(Asset);

      let productImage: string | null = dto.image?.trim() || null;
      if (uniqueAssetIds.length) {
        const urls = await this.collectApprovedProductImageUrls(
          manager,
          tenantCode,
          uniqueAssetIds,
          user,
        );
        productImage = urls.join(',');
      }

      const product = productRepo.create({
        categoryId,
        companyId,
        brandId: brandId || null,
        skuCode,
        name,
        description,
        hsCode,
        image: productImage,
        isActive: dto.isActive,
        createdBy: user.userId,
      });

      const savedProduct = await productRepo.save(product);

      if (uniqueAssetIds.length) {
        const now = new Date();
        for (const assetId of uniqueAssetIds) {
          await assetRepo.update(
            { id: assetId },
            {
              entityType: AssetEntityType.PRODUCT,
              entityId: savedProduct.id,
              attachedAt: now,
            },
          );
        }
      }

      const flavourRows = productFlavours.map((item) => {
        const flavour = flavourById.get(item.flavourId)!;
        return productFlavourRepo.create({
          productId: savedProduct.id,
          flavourId: item.flavourId,
          productFlavourSku: this.resolveProductFlavourSku(
            skuCode,
            flavour,
            item.productFlavourSku,
          ),
        });
      });
      await productFlavourRepo.save(flavourRows);

      const pricingRows = dto.pricing.map((price) =>
        productPricingRepo.create({
          productId: savedProduct.id,
          uomId: price.uomId.trim(),
          tradePrice: price.tradePrice,
          retailPrice: price.retailPrice,
          quantity: Number(price.quantity),
          gst: this.normalizeDecimal(price.gst),
          offer: this.normalizeDecimal(price.offer),
        }),
      );
      await productPricingRepo.save(pricingRows);

      return savedProduct;
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'PRODUCT_CREATED',
      description: `Product ${createdProduct.name} created`,
      metadata: { productId: createdProduct.id, skuCode: createdProduct.skuCode },
    });

    return this.view(tenantDb, createdProduct.id, user);
  }

  async list(
    tenantDb: DataSource,
    page: number,
    limit: number,
    user: any,
    search?: string,
    categoryIdParam?: string,
    brandIdParam?: string,
    companyIdParam?: string,
  ) {
    const qb = tenantDb
      .getRepository(Product)
      .createQueryBuilder('product')
      .leftJoinAndSelect('product.category', 'category')
      .leftJoinAndSelect('product.company', 'company')
      .leftJoinAndSelect('product.brand', 'brand')
      .where('product.isDelete = :isDelete', { isDelete: false });
  
    if (categoryIdParam) {
      qb.andWhere('product.categoryId = :categoryId', { categoryId: categoryIdParam });
    }

    if (companyIdParam?.trim()) {
      qb.andWhere('product.companyId = :companyId', { companyId: companyIdParam.trim() });
    }
  
    if (brandIdParam) {
      qb.andWhere('product.brandId = :brandId', { brandId: brandIdParam });
    }
  
    if (search) {
      qb.andWhere('product.name LIKE :search', { search: `%${search}%` });
      qb.orWhere('product.skuCode LIKE :search', { search: `%${search}%` });
    }
  
    qb.orderBy('product.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);
  
    const [products, total] = await qb.getManyAndCount();
  
    const productIds = products.map((product) => product.id);
  
    let result = products as Array<
      Product & { flavourCount: number; pricingCount: number }
    >;
  
    if (productIds.length) {
      const flavourEntities = await tenantDb.getRepository(ProductFlavour).find({
        where: { productId: In(productIds) },
        relations: ['flavour'],
        select: {
          id: true,
          productId: true,
          flavourId: true,
          productFlavourSku: true,
          flavour: { id: true, name: true, sku: true },
        },
        order: { createdAt: 'ASC' },
      });

      const pricingRows = await tenantDb
        .getRepository(ProductPricing)
        .createQueryBuilder('pp')
        .select('pp.productId', 'productId')
        .addSelect('COUNT(*)', 'count')
        .where('pp.productId IN (:...productIds)', { productIds })
        .groupBy('pp.productId')
        .getRawMany<{ productId: string; count: string }>();

      const flavoursByProductId = new Map<string, ProductFlavour[]>();
      for (const flavour of flavourEntities) {
        const current = flavoursByProductId.get(flavour.productId) ?? [];
        current.push(flavour);
        flavoursByProductId.set(flavour.productId, current);
      }
      const pricingCountByProductId = new Map(
        pricingRows.map((row) => [row.productId, Number(row.count)]),
      );

      result = products.map((product) => {
        const flavours = flavoursByProductId.get(product.id) ?? [];
        return {
          ...product,
          flavours,
          flavourCount: flavours.length,
          pricingCount: pricingCountByProductId.get(product.id) ?? 0,
        };
      });
    }

    // total, totalActive, totalInactive, totalCategories
    const totalActive = await tenantDb.getRepository(Product).count({
      where: { isDelete: false, isActive: true },
    });
    const totalInactive = await tenantDb.getRepository(Product).count({
      where: { isDelete: false, isActive: false },
    });
    const totalProducts = await tenantDb.getRepository(Product).count({
      where: { isDelete: false },
    });
    const totalCategories = await tenantDb.getRepository(ProductCategory).count({
    });
  
    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'PRODUCT_LISTED',
      description: 'Products listed',
      metadata: { total, page, limit },
    });
  
    return { totalActive, totalInactive, totalProducts, totalCategories, result, meta: { total, page, limit }, };
  }

  async view(tenantDb: DataSource, id: string, user: any) {
    const product = await tenantDb
      .getRepository(Product)
      .createQueryBuilder('product')
      .leftJoinAndSelect('product.category', 'category')
      .leftJoinAndSelect('product.company', 'company')
      .leftJoinAndSelect('product.brand', 'brand')
      .leftJoinAndSelect('product.flavours', 'flavours')
      .leftJoinAndSelect('flavours.flavour', 'flavour')
      .leftJoinAndSelect('product.pricing', 'pricing')
      .leftJoinAndSelect('pricing.uom', 'uom')
      .leftJoinAndSelect('uom.childUom', 'childUom')
      .where('product.id = :id', { id })
      .andWhere('product.isDelete = :isDelete', { isDelete: false })
      .getOne();

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'PRODUCT_VIEWED',
      description: `Product ${product.name} viewed`,
      metadata: { productId: product.id },
    });

    return product;
  }

  async edit(
    tenantDb: DataSource,
    tenantId: string,
    id: string,
    dto: UpdateProductDto,
    user: any,
  ) {
    let logName: string;
    let logSku: string;

    await tenantDb.transaction(async (manager) => {
      const productRepo = manager.getRepository(Product);
      const product = await productRepo.findOne({
        where: { id, isDelete: false },
      });

      if (!product) {
        throw new NotFoundException('Product not found');
      }

      if (dto.categoryId !== undefined) {
        await this.ensureCategoryExists(tenantDb, dto.categoryId.trim());
        product.categoryId = dto.categoryId.trim();
      }

      if (dto.companyId !== undefined) {
        const nextCompanyId = dto.companyId.trim();
        await this.ensureCompanyExists(tenantDb, nextCompanyId);
        product.companyId = nextCompanyId;
      }

      if (dto.brandId !== undefined) {
        const nextBrandId = dto.brandId?.trim();
        if (nextBrandId) {
          await this.ensureBrandExists(tenantDb, nextBrandId);
          product.brandId = nextBrandId;
        } else {
          product.brandId = null;
        }
      }

      if (dto.skuCode !== undefined) {
        const skuCode = dto.skuCode.trim();
        await this.ensureSkuUnique(tenantDb, skuCode, id);
        product.skuCode = skuCode;
      }

      if (dto.name !== undefined) {
        product.name = dto.name.trim();
      }

      if (dto.description !== undefined) {
        product.description = dto.description?.trim() || null;
      }

      if (dto.hsCode !== undefined) {
        product.hsCode = dto.hsCode?.trim() || null;
      }

      const assetRepo = manager.getRepository(Asset);

      if (dto.assetIds !== undefined) {
        await assetRepo.update(
          {
            entityType: AssetEntityType.PRODUCT,
            entityId: product.id,
            purpose: AssetPurpose.PRODUCT_IMAGE,
          },
          {
            entityType: null,
            entityId: null,
            attachedAt: null,
          },
        );

        const uniqueAssetIds = dto.assetIds.length
          ? this.dedupeAssetIdsPreserveOrder(
              dto.assetIds.map((aid) => aid.trim()).filter(Boolean),
            )
          : [];

        if (uniqueAssetIds.length) {
          const urls = await this.collectApprovedProductImageUrls(
            manager,
            tenantId,
            uniqueAssetIds,
            user,
          );
          product.image = urls.join(',');
        } else {
          product.image = dto.image?.trim() || null;
        }
      } else if (dto.image !== undefined) {
        product.image = dto.image?.trim() || null;
      }

      if (dto.isActive !== undefined) {
        product.isActive = dto.isActive;
      }

      if (dto.flavours !== undefined) {
        const productFlavours = this.normalizeProductFlavours(dto.flavours);
        const requestedFlavourIds = productFlavours.map((item) => item.flavourId);
        const flavourById = requestedFlavourIds.length
          ? new Map(
              (await this.loadFlavoursByIds(tenantDb, requestedFlavourIds)).map((flavour) => [
                flavour.id,
                flavour,
              ]),
            )
          : new Map<string, Flavour>();

        const skuByFlavourId = new Map(
          productFlavours.map((item) => [item.flavourId, item.productFlavourSku]),
        );
        const productFlavourRepo = manager.getRepository(ProductFlavour);
        const existingFlavours = await productFlavourRepo.find({
          where: { productId: product.id },
        });
        const existingByFlavourId = new Map(
          existingFlavours.map((item) => [item.flavourId, item]),
        );

        const rowsToSave: ProductFlavour[] = [];

        for (const item of productFlavours) {
          const flavour = flavourById.get(item.flavourId)!;
          const existing = existingByFlavourId.get(item.flavourId);
          if (existing) {
            existing.productFlavourSku = this.resolveProductFlavourSku(
              product.skuCode,
              flavour,
              item.productFlavourSku,
              existing.productFlavourSku,
            );
            rowsToSave.push(existing);
            continue;
          }

          rowsToSave.push(
            productFlavourRepo.create({
              productId: product.id,
              flavourId: item.flavourId,
              productFlavourSku: this.resolveProductFlavourSku(
                product.skuCode,
                flavour,
                item.productFlavourSku,
              ),
            }),
          );
        }

        if (rowsToSave.length) {
          await productFlavourRepo.save(rowsToSave);
        }

        const flavourRowsToRemove = existingFlavours.filter(
          (item) => !skuByFlavourId.has(item.flavourId),
        );
        for (const row of flavourRowsToRemove) {
          try {
            await productFlavourRepo.delete({ id: row.id });
          } catch (error) {
            if (
              error instanceof QueryFailedError &&
              (error as any).driverError?.code === '23503'
            ) {
              throw new BadRequestException(
                `Flavour is already in use and cannot be removed from this product.`,
              );
            }
            throw error;
          }
        }
      }

      if (dto.pricing !== undefined) {
        if (dto.pricing.length) {
          await this.ensureUomsExist(
            tenantDb,
            dto.pricing.map((item) => item.uomId.trim()),
          );
        }
        const requestedPricingByUom = new Map(
          dto.pricing.map((item) => [
            item.uomId.trim(),
            {
              tradePrice: item.tradePrice,
              retailPrice: item.retailPrice,
              quantity: Number(item.quantity),
              gst: this.normalizeDecimal(item.gst),
              offer: this.normalizeDecimal(item.offer),
            },
          ]),
        );
        const requestedUomIds = [...requestedPricingByUom.keys()];
        const productPricingRepo = manager.getRepository(ProductPricing);
        const existingPricing = await productPricingRepo.find({
          where: { productId: product.id },
        });

        const existingPricingByUom = new Map(
          existingPricing.map((item) => [item.uomId, item]),
        );

        for (const [uomId, requestedPricing] of requestedPricingByUom) {
          const currentPricing = existingPricingByUom.get(uomId);
          if (currentPricing) {
            currentPricing.tradePrice = requestedPricing.tradePrice;
            currentPricing.retailPrice = requestedPricing.retailPrice;
            currentPricing.quantity = requestedPricing.quantity;
            currentPricing.gst = requestedPricing.gst;
            currentPricing.offer = requestedPricing.offer;
            await productPricingRepo.save(currentPricing);
            continue;
          }

          await productPricingRepo.save(
            productPricingRepo.create({
              productId: product.id,
              uomId,
              tradePrice: requestedPricing.tradePrice,
              retailPrice: requestedPricing.retailPrice,
              quantity: requestedPricing.quantity,
              gst: requestedPricing.gst,
              offer: requestedPricing.offer,
            }),
          );
        }

        const pricingRowsToRemove = existingPricing.filter(
          (item) => !requestedUomIds.includes(item.uomId),
        );
        for (const row of pricingRowsToRemove) {
          try {
            await productPricingRepo.delete({ id: row.id });
          } catch (error) {
            if (
              error instanceof QueryFailedError &&
              (error as any).driverError?.code === '23503'
            ) {
              throw new BadRequestException(
                `Pricing is already in use and cannot be removed from this product.`,
              );
            }
            throw error;
          }
        }
      }

      await productRepo.save(product);

      if (dto.assetIds !== undefined) {
        const uniqueAssetIds = dto.assetIds.length
          ? this.dedupeAssetIdsPreserveOrder(
              dto.assetIds.map((aid) => aid.trim()).filter(Boolean),
            )
          : [];
        if (uniqueAssetIds.length) {
          const now = new Date();
          for (const assetId of uniqueAssetIds) {
            await assetRepo.update(
              { id: assetId },
              {
                entityType: AssetEntityType.PRODUCT,
                entityId: product.id,
                attachedAt: now,
              },
            );
          }
        }
      }

      logName = product.name;
      logSku = product.skuCode;
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'PRODUCT_UPDATED',
      description: `Product ${logName} updated`,
      metadata: { productId: id, skuCode: logSku },
    });

    return this.view(tenantDb, id, user);
  }

  async updateStatus(tenantDb: DataSource, id: string, status: boolean, user: any) {
    const product = await tenantDb.getRepository(Product).findOne({
      where: { id, isDelete: false },
    });
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    product.isActive = status;
    await tenantDb.getRepository(Product).save(product);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'PRODUCT_STATUS_UPDATED',
      description: `Product ${product.name} status updated to ${status}`,
      metadata: { productId: product.id, status },
    });

    return {
      message: 'Product status updated successfully',
      product: {
        id: product.id,
        name: product.name,
        status: product.isActive,
      },
    };
  }

  private findColumnIndex(headers: string[], acceptedNames: string[]): number {
    return headers.findIndex((header) => acceptedNames.includes(header));
  }

  private parseBooleanCell(value: string, rowNumber: number): boolean {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'y'].includes(normalized)) {
      return true;
    }
    if (['false', '0', 'no', 'n'].includes(normalized)) {
      return false;
    }
    throw new BadRequestException(`Invalid isActive value at CSV row ${rowNumber}`);
  }

  private parseProductRowsFromFile(file: Express.Multer.File): ParsedProductImportRow[] {
    const extension = file.originalname.split('.').pop()?.toLowerCase();
    if (!extension || !['csv', 'xls', 'xlsx'].includes(extension)) {
      throw new BadRequestException('Only CSV, XLS, and XLSX files are supported');
    }

    const workbook = XLSX.read(file.buffer, { type: 'buffer' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      throw new BadRequestException('File is empty');
    }

    const sheet = workbook.Sheets[firstSheetName];
    const rows = XLSX.utils.sheet_to_json<Array<string | number | null>>(sheet, {
      header: 1,
      blankrows: false,
      raw: false,
    });

    if (!rows.length) {
      throw new BadRequestException('File is empty');
    }

    const headers = (rows[0] ?? []).map((value) => String(value ?? '').trim().toLowerCase());
    const companyCodeIndex = this.findColumnIndex(headers, ['companycode', 'company_code']);
    const categorySlugIndex = this.findColumnIndex(headers, ['categoryslug', 'category_slug']);
    const brandNameIndex = this.findColumnIndex(headers, ['brandname', 'brand_name']);
    const skuCodeIndex = this.findColumnIndex(headers, ['skucode', 'sku_code', 'sku']);
    const nameIndex = this.findColumnIndex(headers, ['name']);
    const descriptionIndex = this.findColumnIndex(headers, ['description']);
    const hsCodeIndex = this.findColumnIndex(headers, ['hscode', 'hs_code']);
    const isActiveIndex = this.findColumnIndex(headers, ['isactive', 'is_active']);
    const flavourSkusIndex = this.findColumnIndex(headers, [
      'flavourskus',
      'flavour_skus',
      'flavoursku',
    ]);
    const uomNameIndex = this.findColumnIndex(headers, ['uomname', 'uom_name', 'uom']);
    const tradePriceIndex = this.findColumnIndex(headers, ['tradeprice', 'trade_price']);
    const retailPriceIndex = this.findColumnIndex(headers, ['retailprice', 'retail_price']);
    const quantityIndex = this.findColumnIndex(headers, ['quantity', 'qty']);
    const gstIndex = this.findColumnIndex(headers, ['gst']);
    const offerIndex = this.findColumnIndex(headers, ['offer']);

    if (
      companyCodeIndex < 0 ||
      categorySlugIndex < 0 ||
      skuCodeIndex < 0 ||
      nameIndex < 0 ||
      isActiveIndex < 0 ||
      flavourSkusIndex < 0 ||
      uomNameIndex < 0 ||
      tradePriceIndex < 0 ||
      retailPriceIndex < 0 ||
      quantityIndex < 0
    ) {
      throw new BadRequestException(
        'CSV must contain headers: companyCode, categorySlug, skuCode, name, isActive, flavourSkus, uomName, tradePrice, retailPrice, quantity',
      );
    }

    const parsedRows: ParsedProductImportRow[] = [];
    for (let i = 1; i < rows.length; i += 1) {
      const row = rows[i] ?? [];
      const rowNumber = i + 1;
      const companyCode = String(row[companyCodeIndex] ?? '').trim();
      const categorySlug = String(row[categorySlugIndex] ?? '').trim();
      const brandNameRaw =
        brandNameIndex >= 0 ? String(row[brandNameIndex] ?? '').trim() : '';
      const skuCode = String(row[skuCodeIndex] ?? '').trim();
      const name = String(row[nameIndex] ?? '').trim();
      const description =
        descriptionIndex >= 0
          ? String(row[descriptionIndex] ?? '').trim() || null
          : null;
      const hsCode =
        hsCodeIndex >= 0 ? String(row[hsCodeIndex] ?? '').trim() || null : null;
      const isActiveRaw = String(row[isActiveIndex] ?? '').trim();
      const flavourSkusRaw = String(row[flavourSkusIndex] ?? '').trim();
      const uomName = String(row[uomNameIndex] ?? '').trim();
      const tradePrice = String(row[tradePriceIndex] ?? '').trim();
      const retailPrice = String(row[retailPriceIndex] ?? '').trim();
      const quantityRaw = String(row[quantityIndex] ?? '').trim();
      const gst =
        gstIndex >= 0 ? String(row[gstIndex] ?? '').trim() : '';
      const offer =
        offerIndex >= 0 ? String(row[offerIndex] ?? '').trim() : '';

      if (
        !companyCode &&
        !categorySlug &&
        !skuCode &&
        !name &&
        !flavourSkusRaw &&
        !uomName &&
        !tradePrice &&
        !retailPrice &&
        !quantityRaw
      ) {
        continue;
      }

      if (!companyCode || !categorySlug || !skuCode || !name || !flavourSkusRaw || !uomName) {
        throw new BadRequestException(`Missing required values at CSV row ${rowNumber}`);
      }
      if (!tradePrice || !retailPrice || !quantityRaw || !isActiveRaw) {
        throw new BadRequestException(`Missing required values at CSV row ${rowNumber}`);
      }

      const quantity = Number(quantityRaw);
      if (!Number.isFinite(quantity) || quantity < 1) {
        throw new BadRequestException(
          `Quantity must be a number >= 1 at CSV row ${rowNumber}`,
        );
      }

      const flavourSkus = this.parseCsvIds(flavourSkusRaw);
      if (!flavourSkus.length) {
        throw new BadRequestException(`flavourSkus is required at CSV row ${rowNumber}`);
      }

      parsedRows.push({
        row: rowNumber,
        companyCode,
        categorySlug,
        brandName: brandNameRaw || null,
        skuCode,
        name,
        description,
        hsCode,
        isActive: this.parseBooleanCell(isActiveRaw, rowNumber),
        flavourSkus,
        uomName,
        tradePrice,
        retailPrice,
        quantity,
        gst,
        offer,
      });
    }

    if (!parsedRows.length) {
      throw new BadRequestException('No product rows found in file');
    }

    return parsedRows;
  }

  private async notifyImportCompletion(
    tenantDb: DataSource,
    job: TenantJob,
    user: any,
    tenantCode: string,
    status: 'completed' | 'failed',
  ) {
    const title =
      status === 'completed' ? 'Product import completed' : 'Product import failed';
    const message =
      status === 'completed'
        ? `Import finished. Inserted: ${job.inserted}, Failed: ${job.failed}, Total: ${job.totalRows}`
        : `Import failed for ${job.fileName}. Please review import logs.`;

    await this.notificationService.createNotification(
      tenantDb,
      {
        userId: user.userId,
        title,
        message,
        type: 'product_import',
      },
      tenantCode,
      {
        job: {
          id: job.id,
          jobType: job.jobType,
          status,
          fileName: job.fileName,
          totalRows: job.totalRows,
          inserted: job.inserted,
          failed: job.failed,
          completedAt: job.completedAt,
          logs: job.logs,
        },
      },
    );
  }

  private async importSingleProductRow(
    tenantDb: DataSource,
    row: ParsedProductImportRow,
    user: any,
  ) {
    const company = await tenantDb.getRepository(Company).findOne({
      where: { code: row.companyCode, isDeleted: false },
      select: ['id', 'isActive', 'code'],
    });
    if (!company) {
      throw new NotFoundException(`Company not found for code ${row.companyCode}`);
    }
    if (!company.isActive) {
      throw new ConflictException(`Company is inactive for code ${row.companyCode}`);
    }

    const category = await this.findOrCreateImportCategory(tenantDb, row.categorySlug, user);

    let brandId: string | null = null;
    if (row.brandName) {
      const brand = await this.findOrCreateImportBrand(tenantDb, row.brandName);
      brandId = brand.id;
    }

    const flavourBySku = new Map<string, Flavour>();
    for (const flavourKey of row.flavourSkus) {
      const flavour = await this.findOrCreateImportFlavour(tenantDb, flavourKey);
      flavourBySku.set(flavourKey, flavour);
    }

    const uom = await this.findOrCreateImportUom(tenantDb, row.uomName);

    await this.ensureSkuUnique(tenantDb, row.skuCode);

    const createdProduct = await tenantDb.transaction(async (manager) => {
      const productRepo = manager.getRepository(Product);
      const productFlavourRepo = manager.getRepository(ProductFlavour);
      const productPricingRepo = manager.getRepository(ProductPricing);

      const product = productRepo.create({
        categoryId: category.id,
        companyId: company.id,
        brandId,
        skuCode: row.skuCode,
        name: row.name,
        description: row.description,
        hsCode: row.hsCode,
        image: null,
        isActive: row.isActive,
        createdBy: user.userId,
      });
      const savedProduct = await productRepo.save(product);

      const flavourRows = row.flavourSkus.map((sku) => {
        const flavour = flavourBySku.get(sku)!;
        return productFlavourRepo.create({
          productId: savedProduct.id,
          flavourId: flavour.id,
          productFlavourSku: this.resolveProductFlavourSku(row.skuCode, flavour),
        });
      });
      await productFlavourRepo.save(flavourRows);

      await productPricingRepo.save(
        productPricingRepo.create({
          productId: savedProduct.id,
          uomId: uom.id,
          tradePrice: row.tradePrice,
          retailPrice: row.retailPrice,
          quantity: row.quantity,
          gst: this.normalizeDecimal(row.gst),
          offer: this.normalizeDecimal(row.offer),
        }),
      );

      return savedProduct;
    });

    return createdProduct;
  }

  private async processImportJob(
    tenantDb: DataSource,
    jobId: string,
    rows: ParsedProductImportRow[],
    user: any,
    tenantCode: string,
  ) {
    this.tenantJobService.startJob(jobId);

    for (const row of rows) {
      try {
        const created = await this.importSingleProductRow(tenantDb, row, user);
        this.tenantJobService.appendLog(jobId, {
          row: row.row,
          name: row.skuCode,
          status: 'success',
          metadata: {
            productId: created.id,
            skuCode: created.skuCode,
            companyCode: row.companyCode,
          },
        });
      } catch (error) {
        this.tenantJobService.appendLog(jobId, {
          row: row.row,
          name: row.skuCode || row.name,
          status: 'error',
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    const completedJob = this.tenantJobService.completeJob(jobId);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'TENANT_JOB_COMPLETED',
      description: `Product import completed for ${completedJob.fileName}`,
      metadata: {
        jobId: completedJob.id,
        jobType: completedJob.jobType,
        fileName: completedJob.fileName,
        totalRows: completedJob.totalRows,
        inserted: completedJob.inserted,
        failed: completedJob.failed,
      },
    });

    await this.notifyImportCompletion(tenantDb, completedJob, user, tenantCode, 'completed');
  }

  async importProducts(
    tenantDb: DataSource,
    file: Express.Multer.File,
    user: any,
    tenantCode: string,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('File is required');
    }

    const rows = this.parseProductRowsFromFile(file);

    const job = this.tenantJobService.createJob({
      tenantCode,
      jobType: 'PRODUCT_IMPORT',
      fileName: file.originalname,
      createdBy: user.userId,
      totalRows: rows.length,
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'TENANT_JOB_STARTED',
      description: `Product import started for ${file.originalname}`,
      metadata: {
        jobId: job.id,
        jobType: job.jobType,
        fileName: file.originalname,
        totalRows: rows.length,
      },
    });

    void this.processImportJob(tenantDb, job.id, rows, user, tenantCode).catch(async (error) => {
      this.tenantJobService.failJob(job.id);
      this.tenantJobService.appendLog(job.id, {
        row: 0,
        name: '',
        status: 'error',
        error: error instanceof Error ? error.message : 'Unknown processing failure',
      });

      const failedJob = this.tenantJobService.getJobById(job.id, tenantCode, user.userId);
      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: user.userId,
        action: 'TENANT_JOB_FAILED',
        description: `Product import failed for ${file.originalname}`,
        metadata: {
          jobId: job.id,
          jobType: job.jobType,
          fileName: file.originalname,
          error: error instanceof Error ? error.message : String(error),
        },
      });

      await this.notifyImportCompletion(tenantDb, failedJob, user, tenantCode, 'failed');
    });

    return {
      message: 'Product import started',
      jobId: job.id,
      status: job.status,
      totalRows: job.totalRows,
    };
  }

  getImportJobStatus(jobId: string, user: any, tenantCode: string) {
    return this.tenantJobService.getJobById(jobId, tenantCode, user.userId);
  }

  getMyImportJobs(user: any, tenantCode: string) {
    return this.tenantJobService.listJobsByType(tenantCode, 'PRODUCT_IMPORT');
  }
}
