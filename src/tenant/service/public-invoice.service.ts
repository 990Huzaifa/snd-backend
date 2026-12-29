import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Tenant, TenantStatus } from 'src/master-db/entities/tenant.entity';
import { TenantConnectionManager } from 'src/tenant-db/services/tenant-connection-manager.service';
import { SaleOrder, OrderStatus } from 'src/tenant-db/entities/saleorder.entity';
import { BusinessSetting } from 'src/tenant-db/entities/business-setting.entity';
import { RefType, RetailerLedger } from 'src/tenant-db/entities/retailer.entity';
import { AssetService } from './asset.service';
import { MasterTenantDataService } from './master-tenant-data.service';
import { buildPublicInvoicePdf } from '../utils/public-invoice-pdf';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class PublicInvoiceService {
  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    private readonly tenantConnectionManager: TenantConnectionManager,
    private readonly assetService: AssetService,
    private readonly masterTenantDataService: MasterTenantDataService,
  ) {}

  async getInvoice(tenantCode: string, orderId: string) {
    const code = tenantCode?.trim();
    const id = orderId?.trim();

    if (!code || !id || !UUID_RE.test(id)) {
      throw new NotFoundException('Invoice not found');
    }

    const tenant = await this.tenantRepo.findOne({
      where: { code },
      select: ['id', 'code', 'name', 'isActive', 'status'],
    });

    if (!tenant || !tenant.isActive || tenant.status !== TenantStatus.PROVISIONED) {
      throw new NotFoundException('Invoice not found');
    }

    const tenantDb = await this.tenantConnectionManager.getConnection(tenant.id);
    const order = await tenantDb.getRepository(SaleOrder).findOne({
      where: { id },
      relations: [
        'distributor',
        'salesman',
        'retailer',
        'route',
        'scheme',
        'schemeSlab',
        'items',
        'items.product',
        'items.productFlavour',
        'items.productFlavour.flavour',
        'items.productPricing',
        'items.productPricing.uom',
        'items.scheme',
        'items.slab',
      ],
    });

    if (!order) {
      throw new NotFoundException('Invoice not found');
    }

    const [business, balances, settings] = await Promise.all([
      this.getBusiness(tenantDb),
      this.getBalances(tenantDb, order),
      this.masterTenantDataService.getTenantSettingsByTenantId(tenant.id),
    ]);

    return {
      tenantCode: tenant.code,
      tenantName: tenant.name,
      currency: settings?.currency || 'PKR',
      timezone: settings?.timezone || 'UTC',
      business,
      balances,
      order: this.sanitizeOrder(order),
    };
  }

  async getInvoicePdf(tenantCode: string, orderId: string) {
    const invoice = await this.getInvoice(tenantCode, orderId);
    const domain = (process.env.DOMAIN || 'salesvince.com').replace(/^https?:\/\//, '');
    const origin =
      process.env.PUBLIC_APP_URL?.replace(/\/$/, '') ||
      (invoice.tenantName ? `https://${invoice.tenantName}.${domain}` : '');
    const publicUrl = origin
      ? `${origin}/invoice/view/${encodeURIComponent(invoice.tenantCode)}/${encodeURIComponent(invoice.order.id)}`
      : '';
    const buffer = await buildPublicInvoicePdf({
      ...invoice,
      publicUrl,
    });
    const fileName = `${invoice.order.orderNumber || 'invoice'}.pdf`;
    return { buffer, fileName };
  }

  private async getBusiness(tenantDb: DataSource) {
    const settings = await tenantDb.getRepository(BusinessSetting).find({
      order: { id: 'ASC' },
      take: 1,
    });
    const row = settings[0];
    const logo = row?.logo?.trim() || '';

    return {
      businessName: row?.businessName?.trim() || '',
      address: row?.address?.trim() || '',
      contactPhone: row?.contactPhone?.trim() || '',
      customerSupportNumber: row?.customerSupportNumber?.trim() || '',
      ntn: row?.ntn?.trim() || '',
      logo,
      logoUrl: await this.resolveLogoUrl(tenantDb, logo),
    };
  }

  private async resolveLogoUrl(tenantDb: DataSource, logo: string) {
    if (!logo) return '';
    if (/^https?:\/\//i.test(logo) || logo.startsWith('data:')) return logo;
    if (!UUID_RE.test(logo)) return '';

    try {
      const view = await this.assetService.getViewUrl(tenantDb, logo);
      return view.url || '';
    } catch {
      return '';
    }
  }

  private async getBalances(tenantDb: DataSource, order: SaleOrder) {
    const thisBill = this.asAmount(order.totalAmount);
    const fallback = {
      previousBalance: 0,
      thisBill,
      currentBalance: thisBill,
    };

    if (!order.retailerId) return fallback;

    const entries = await tenantDb.getRepository(RetailerLedger).find({
      where: { retailerId: order.retailerId },
    });
    entries.sort(
      (left, right) =>
        new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime(),
    );

    const latestBalance = this.asAmount(entries[entries.length - 1]?.currentBalance);
    const posted =
      Boolean(order.executedDate) ||
      order.orderStatus === OrderStatus.APPROVED ||
      order.orderStatus === OrderStatus.DELIVERED;
    const invoiceTime = new Date(
      order.executedDate || order.deliveredDate || order.orderDate,
    ).getTime();
    const saleEntries = posted
      ? entries.filter(
          (entry) =>
            entry.refType === RefType.SALE &&
            Math.abs(this.asAmount(entry.debit) - thisBill) < 0.015,
        )
      : [];
    const matched = saleEntries.length
      ? saleEntries.reduce((closest, entry) => {
          const closestDiff = Math.abs(
            new Date(closest.createdAt).getTime() - invoiceTime,
          );
          const entryDiff = Math.abs(
            new Date(entry.createdAt).getTime() - invoiceTime,
          );
          return entryDiff < closestDiff ? entry : closest;
        })
      : null;

    if (matched) {
      const currentBalance = this.asAmount(matched.currentBalance);
      const billAmount = this.asAmount(matched.debit) || thisBill;
      return {
        previousBalance: currentBalance - billAmount,
        thisBill: billAmount,
        currentBalance,
      };
    }

    if (posted) {
      return {
        previousBalance: latestBalance - thisBill,
        thisBill,
        currentBalance: latestBalance,
      };
    }

    return {
      previousBalance: latestBalance,
      thisBill,
      currentBalance: latestBalance + thisBill,
    };
  }

  private sanitizeOrder(order: SaleOrder) {
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      orderStatus: order.orderStatus,
      orderDate: order.orderDate,
      executedDate: order.executedDate,
      deliveredDate: order.deliveredDate,
      dueDate: order.dueDate,
      orderTotal: order.orderTotal,
      discountAmount: order.discountAmount,
      totalAmount: order.totalAmount,
      taxPercentage: order.taxPercentage,
      taxAmount: order.taxAmount,
      schemeId: order.schemeId,
      schemeSlabId: order.schemeSlabId,
      retailerId: order.retailerId,
      distributorId: order.distributorId,
      salesmanId: order.salesmanId,
      retailer: order.retailer
        ? {
            id: order.retailer.id,
            shopName: order.retailer.shopName,
            phone: order.retailer.phone,
            address: order.retailer.address,
          }
        : null,
      distributor: order.distributor
        ? {
            id: order.distributor.id,
            name: order.distributor.name,
            phone: order.distributor.phone,
            address: order.distributor.address,
          }
        : null,
      salesman: order.salesman
        ? {
            id: order.salesman.id,
            name: order.salesman.name,
          }
        : null,
      route: order.route
        ? {
            id: order.route.id,
            name: order.route.name,
            code: order.route.code,
          }
        : null,
      scheme: order.scheme
        ? {
            id: order.scheme.id,
            name: order.scheme.name,
            schemeType: order.scheme.schemeType,
            benefitType: order.scheme.benefitType,
            startDate: order.scheme.startDate,
            endDate: order.scheme.endDate,
            isActive: order.scheme.isActive,
          }
        : null,
      schemeSlab: order.schemeSlab
        ? {
            id: order.schemeSlab.id,
            minQuantity: order.schemeSlab.minQuantity,
            maxQuantity: order.schemeSlab.maxQuantity,
            benefitValue: order.schemeSlab.benefitValue,
          }
        : null,
      items: (order.items ?? []).map((item) => ({
        id: item.id,
        productId: item.productId,
        productFlavourId: item.productFlavourId,
        productPricingId: item.productPricingId,
        quantity: item.quantity,
        discountPercentage: item.discountPercentage,
        discountAmount: item.discountAmount,
        totalAmount: item.totalAmount,
        tradeOffer: item.tradeOffer,
        schemeId: item.schemeId,
        slabId: item.slabId,
        product: item.product
          ? {
              id: item.product.id,
              name: item.product.name,
              skuCode: item.product.skuCode,
            }
          : null,
        productFlavour: item.productFlavour
          ? {
              id: item.productFlavour.id,
              flavour: item.productFlavour.flavour
                ? {
                    id: item.productFlavour.flavour.id,
                    name: item.productFlavour.flavour.name,
                  }
                : null,
            }
          : null,
        productPricing: item.productPricing
          ? {
              id: item.productPricing.id,
              tradePrice: item.productPricing.tradePrice,
              retailPrice: item.productPricing.retailPrice,
              offer: item.productPricing.offer,
              uom: item.productPricing.uom
                ? {
                    id: item.productPricing.uom.id,
                    name: item.productPricing.uom.name,
                  }
                : null,
            }
          : null,
        scheme: item.scheme
          ? {
              id: item.scheme.id,
              name: item.scheme.name,
              benefitType: item.scheme.benefitType,
            }
          : null,
        slab: item.slab
          ? {
              id: item.slab.id,
              benefitValue: item.slab.benefitValue,
            }
          : null,
      })),
    };
  }

  private asAmount(value: unknown) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
}
