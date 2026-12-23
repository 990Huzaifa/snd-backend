import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Distributor } from 'src/tenant-db/entities/distributor.entity';
import {
  Product,
  ProductFlavour,
  ProductPricing,
  Uom,
} from 'src/tenant-db/entities/product.entity';
import {
  ReferenceType,
  StockMovement,
  StockMovementType,
} from 'src/tenant-db/entities/stock.entity';
import {
  StockReportDto,
  StockReportView,
} from '../../dto/report/stock-report.dto';
import { ActivityLogService } from '../activity-log.service';

type StockMetric = {
  qty: number;
  uomQty: number;
  value: number;
};

type MetricKey =
  | 'opening'
  | 'purchase'
  | 'marketReturn'
  | 'transferReceived'
  | 'available'
  | 'stockTransfer'
  | 'sales'
  | 'closing';

type StockReportRow = {
  id: string;
  productId: string;
  productName: string;
  flavourId: string;
  flavourName: string;
  cityId: string;
  cityName: string;
  distributorId: string;
  distributorName: string;
  opening: StockMetric;
  purchase: StockMetric;
  marketReturn: StockMetric;
  transferReceived: StockMetric;
  available: StockMetric;
  stockTransfer: StockMetric;
  sales: StockMetric;
  closing: StockMetric;
};

type MutableRow = Omit<StockReportRow, MetricKey> & Record<MetricKey, StockMetric>;

type PricingMaps = {
  uomsById: Map<string, Uom>;
  baseUom: Uom | null;
  pricingByProductUom: Map<string, ProductPricing>;
};

const ZERO: StockMetric = { qty: 0, uomQty: 0, value: 0 };

@Injectable()
export class StockReportService {
  constructor(private readonly activityLogService: ActivityLogService) {}

  private toNumber(value: string | number | null | undefined): number {
    const n = Number(value ?? 0);
    return Number.isFinite(n) ? n : 0;
  }

  private roundQty(value: number): number {
    return Math.round(value * 1000) / 1000;
  }

  private roundMoney(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private roundUomQty(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private emptyMetric(): StockMetric {
    return { ...ZERO };
  }

  private addMetric(a: StockMetric, b: StockMetric): StockMetric {
    return {
      qty: this.roundQty(a.qty + b.qty),
      uomQty: this.roundUomQty(a.uomQty + b.uomQty),
      value: this.roundMoney(a.value + b.value),
    };
  }

  private dayStart(dateValue: string): Date {
    return new Date(`${dateValue}T00:00:00.000Z`);
  }

  private dayEnd(dateValue: string): Date {
    return new Date(`${dateValue}T23:59:59.999Z`);
  }

  private pricingKey(productId: string, uomId: string): string {
    return `${productId}:${uomId}`;
  }

  private getConversionFactor(
    productId: string,
    uomId: string,
    maps: PricingMaps,
  ): number {
    const selected = maps.uomsById.get(uomId);
    if (!selected || selected.isBase) return 1;

    let factor = 1;
    let current: Uom | undefined = selected;
    const seen = new Set<string>();

    while (current && !current.isBase) {
      if (seen.has(current.id)) break;
      seen.add(current.id);

      const pricing = maps.pricingByProductUom.get(
        this.pricingKey(productId, current.id),
      );
      const quantity = this.toNumber(pricing?.quantity);
      if (quantity <= 0) return 1;

      factor *= quantity;
      current = current.childUomId
        ? maps.uomsById.get(current.childUomId)
        : undefined;
    }

    return factor > 0 ? factor : 1;
  }

  private toBaseQty(
    productId: string,
    uomId: string,
    quantity: number,
    maps: PricingMaps,
  ): number {
    return this.roundQty(quantity * this.getConversionFactor(productId, uomId, maps));
  }

  private unitPrice(productId: string, uomId: string, maps: PricingMaps): number {
    const pricing = maps.pricingByProductUom.get(this.pricingKey(productId, uomId));
    if (pricing) return this.toNumber(pricing.tradePrice);

    const baseUomId = maps.baseUom?.id;
    if (!baseUomId || baseUomId === uomId) return 0;

    const basePricing = maps.pricingByProductUom.get(
      this.pricingKey(productId, baseUomId),
    );
    const basePrice = this.toNumber(basePricing?.tradePrice);
    if (basePrice <= 0) return 0;

    return this.roundMoney(
      basePrice * this.getConversionFactor(productId, uomId, maps),
    );
  }

  private toMetric(
    productId: string,
    baseQty: number,
    value: number,
    selectedUomId: string,
    maps: PricingMaps,
  ): StockMetric {
    const factor = this.getConversionFactor(productId, selectedUomId, maps);
    return {
      qty: this.roundQty(baseQty),
      uomQty: this.roundUomQty(baseQty / factor),
      value: this.roundMoney(value),
    };
  }

  private emptyRow(input: {
    productId: string;
    productName: string;
    flavourId: string;
    flavourName: string;
    productFlavourId: string;
    cityId: string;
    cityName: string;
    distributorId: string;
    distributorName: string;
  }): MutableRow {
    return {
      id: `${input.productId}-${input.productFlavourId}`,
      productId: input.productId,
      productName: input.productName,
      flavourId: input.flavourId,
      flavourName: input.flavourName,
      cityId: input.cityId,
      cityName: input.cityName,
      distributorId: input.distributorId,
      distributorName: input.distributorName,
      opening: this.emptyMetric(),
      purchase: this.emptyMetric(),
      marketReturn: this.emptyMetric(),
      transferReceived: this.emptyMetric(),
      available: this.emptyMetric(),
      stockTransfer: this.emptyMetric(),
      sales: this.emptyMetric(),
      closing: this.emptyMetric(),
    };
  }

  private hasActivity(row: MutableRow): boolean {
    return (
      row.opening.qty !== 0 ||
      row.purchase.qty !== 0 ||
      row.marketReturn.qty !== 0 ||
      row.transferReceived.qty !== 0 ||
      row.stockTransfer.qty !== 0 ||
      row.sales.qty !== 0
    );
  }

  private finalizeRow(
    row: MutableRow,
    selectedUomId: string,
    maps: PricingMaps,
  ): StockReportRow {
    const opening = this.toMetric(
      row.productId,
      row.opening.qty,
      row.opening.value,
      selectedUomId,
      maps,
    );
    const purchase = this.toMetric(
      row.productId,
      row.purchase.qty,
      row.purchase.value,
      selectedUomId,
      maps,
    );
    const marketReturn = this.toMetric(
      row.productId,
      row.marketReturn.qty,
      row.marketReturn.value,
      selectedUomId,
      maps,
    );
    const transferReceived = this.toMetric(
      row.productId,
      row.transferReceived.qty,
      row.transferReceived.value,
      selectedUomId,
      maps,
    );
    const stockTransfer = this.toMetric(
      row.productId,
      row.stockTransfer.qty,
      row.stockTransfer.value,
      selectedUomId,
      maps,
    );
    const sales = this.toMetric(
      row.productId,
      row.sales.qty,
      row.sales.value,
      selectedUomId,
      maps,
    );

    const available = this.toMetric(
      row.productId,
      opening.qty + purchase.qty + marketReturn.qty + transferReceived.qty,
      opening.value + purchase.value + marketReturn.value + transferReceived.value,
      selectedUomId,
      maps,
    );
    const closing = this.toMetric(
      row.productId,
      available.qty - stockTransfer.qty - sales.qty,
      available.value - stockTransfer.value - sales.value,
      selectedUomId,
      maps,
    );

    return {
      ...row,
      opening,
      purchase,
      marketReturn,
      transferReceived,
      available,
      stockTransfer,
      sales,
      closing,
    };
  }

  private summarizeRows(rows: StockReportRow[]): StockReportRow[] {
    const grouped = new Map<string, StockReportRow>();

    for (const item of rows) {
      const existing = grouped.get(item.productId);
      if (!existing) {
        grouped.set(item.productId, {
          ...item,
          id: `summary-${item.productId}`,
          flavourId: '',
          flavourName: 'All',
        });
        continue;
      }

      grouped.set(item.productId, {
        ...existing,
        opening: this.addMetric(existing.opening, item.opening),
        purchase: this.addMetric(existing.purchase, item.purchase),
        marketReturn: this.addMetric(existing.marketReturn, item.marketReturn),
        transferReceived: this.addMetric(
          existing.transferReceived,
          item.transferReceived,
        ),
        available: this.addMetric(existing.available, item.available),
        stockTransfer: this.addMetric(existing.stockTransfer, item.stockTransfer),
        sales: this.addMetric(existing.sales, item.sales),
        closing: this.addMetric(existing.closing, item.closing),
      });
    }

    return Array.from(grouped.values());
  }

  private totalRows(rows: StockReportRow[]) {
    return rows.reduce(
      (totals, row) => ({
        opening: this.addMetric(totals.opening, row.opening),
        purchase: this.addMetric(totals.purchase, row.purchase),
        marketReturn: this.addMetric(totals.marketReturn, row.marketReturn),
        transferReceived: this.addMetric(
          totals.transferReceived,
          row.transferReceived,
        ),
        available: this.addMetric(totals.available, row.available),
        stockTransfer: this.addMetric(totals.stockTransfer, row.stockTransfer),
        sales: this.addMetric(totals.sales, row.sales),
        closing: this.addMetric(totals.closing, row.closing),
      }),
      {
        opening: this.emptyMetric(),
        purchase: this.emptyMetric(),
        marketReturn: this.emptyMetric(),
        transferReceived: this.emptyMetric(),
        available: this.emptyMetric(),
        stockTransfer: this.emptyMetric(),
        sales: this.emptyMetric(),
        closing: this.emptyMetric(),
      },
    );
  }

  private applyMovement(
    row: MutableRow,
    movement: StockMovement,
    fromStart: Date,
    maps: PricingMaps,
  ) {
    const signed = movement.type === StockMovementType.IN ? 1 : -1;
    const baseQty = this.toBaseQty(
      movement.productId,
      movement.uomId,
      this.toNumber(movement.quantity),
      maps,
    );
    const value = this.roundMoney(
      this.toNumber(movement.quantity) *
        this.unitPrice(movement.productId, movement.uomId, maps),
    );
    const inPeriod = movement.createdAt >= fromStart;

    if (!inPeriod) {
      row.opening.qty = this.roundQty(row.opening.qty + signed * baseQty);
      row.opening.value = this.roundMoney(row.opening.value + signed * value);
      return;
    }

    if (movement.referenceType === ReferenceType.OPENING && movement.type === StockMovementType.IN) {
      row.opening.qty = this.roundQty(row.opening.qty + baseQty);
      row.opening.value = this.roundMoney(row.opening.value + value);
      return;
    }

    if (
      movement.referenceType === ReferenceType.PURCHASE &&
      movement.type === StockMovementType.IN
    ) {
      row.purchase.qty = this.roundQty(row.purchase.qty + baseQty);
      row.purchase.value = this.roundMoney(row.purchase.value + value);
      return;
    }

    if (
      movement.referenceType === ReferenceType.RETURN &&
      movement.type === StockMovementType.IN
    ) {
      row.marketReturn.qty = this.roundQty(row.marketReturn.qty + baseQty);
      row.marketReturn.value = this.roundMoney(row.marketReturn.value + value);
      return;
    }

    if (movement.referenceType === ReferenceType.TRANSFER) {
      if (movement.type === StockMovementType.IN) {
        row.transferReceived.qty = this.roundQty(row.transferReceived.qty + baseQty);
        row.transferReceived.value = this.roundMoney(
          row.transferReceived.value + value,
        );
      } else {
        row.stockTransfer.qty = this.roundQty(row.stockTransfer.qty + baseQty);
        row.stockTransfer.value = this.roundMoney(row.stockTransfer.value + value);
      }
      return;
    }

    if (
      movement.referenceType === ReferenceType.SALE &&
      movement.type === StockMovementType.OUT
    ) {
      row.sales.qty = this.roundQty(row.sales.qty + baseQty);
      row.sales.value = this.roundMoney(row.sales.value + value);
      return;
    }

    if (movement.type === StockMovementType.IN) {
      row.purchase.qty = this.roundQty(row.purchase.qty + baseQty);
      row.purchase.value = this.roundMoney(row.purchase.value + value);
      return;
    }

    row.sales.qty = this.roundQty(row.sales.qty + baseQty);
    row.sales.value = this.roundMoney(row.sales.value + value);
  }

  async getOverview(
    tenantDb: DataSource,
    dto: StockReportDto,
    user: { userId: string },
  ) {
    const fromDate = dto.fromDate.trim();
    const tillDate = dto.tillDate.trim();
    const distributorId = dto.distributorId.trim();
    const cityId = (dto.cityId ?? '').trim() || null;
    const productId = (dto.productId ?? '').trim() || null;
    const flavourId = (dto.flavourId ?? '').trim() || null;
    const requestedUomId = (dto.uomId ?? '').trim() || null;
    const view = dto.view ?? StockReportView.DETAIL;

    if (fromDate > tillDate) {
      throw new BadRequestException('fromDate must be before or equal to tillDate');
    }

    const distributor = await tenantDb.getRepository(Distributor).findOne({
      where: { id: distributorId },
    });
    if (!distributor) {
      throw new NotFoundException('Distributor not found');
    }

    if (cityId && distributor.cityId && String(distributor.cityId) !== cityId) {
      throw new BadRequestException('Distributor does not belong to the selected city');
    }

    if (productId) {
      const productExists = await tenantDb.getRepository(Product).exist({
        where: { id: productId, isDelete: false },
      });
      if (!productExists) {
        throw new NotFoundException('Product not found');
      }
    }

    const uoms = await tenantDb.getRepository(Uom).find({
      relations: ['childUom'],
      order: { name: 'ASC' },
    });
    const uomsById = new Map(uoms.map((uom) => [uom.id, uom]));
    const baseUom = uoms.find((uom) => uom.isBase) ?? null;
    const selectedUom =
      (requestedUomId ? uomsById.get(requestedUomId) : null) ??
      uoms.find((uom) => !uom.isBase) ??
      baseUom;

    if (requestedUomId && !uomsById.get(requestedUomId)) {
      throw new NotFoundException('UOM not found');
    }

    const selectedUomId = selectedUom?.id ?? '';

    const products = await tenantDb.getRepository(Product).find({
      where: {
        isDelete: false,
        ...(productId ? { id: productId } : {}),
      },
      relations: ['flavours', 'flavours.flavour', 'pricing', 'pricing.uom'],
      order: { name: 'ASC' },
    });

    const pricingByProductUom = new Map<string, ProductPricing>();
    const productById = new Map<string, Product>();
    const flavourByProductFlavourId = new Map<string, ProductFlavour>();

    for (const product of products) {
      productById.set(product.id, product);
      for (const pricing of product.pricing ?? []) {
        pricingByProductUom.set(this.pricingKey(product.id, pricing.uomId), pricing);
      }
      for (const productFlavour of product.flavours ?? []) {
        flavourByProductFlavourId.set(productFlavour.id, productFlavour);
      }
    }

    const maps: PricingMaps = {
      uomsById,
      baseUom,
      pricingByProductUom,
    };

    const movementQb = tenantDb
      .getRepository(StockMovement)
      .createQueryBuilder('sm')
      .innerJoin('sm.productFlavour', 'productFlavour')
      .where('sm.distributorId = :distributorId', { distributorId })
      .andWhere('sm.createdAt <= :tillEnd', { tillEnd: this.dayEnd(tillDate) })
      .orderBy('sm.createdAt', 'ASC');

    if (productId) {
      movementQb.andWhere('sm.productId = :productId', { productId });
    }
    if (flavourId) {
      movementQb.andWhere('productFlavour.flavourId = :flavourId', { flavourId });
    }

    const movements = await movementQb.getMany();
    const fromStart = this.dayStart(fromDate);
    const rowsByKey = new Map<string, MutableRow>();

    for (const movement of movements) {
      const product = productById.get(movement.productId);
      if (!product) continue;

      const productFlavour =
        flavourByProductFlavourId.get(movement.productFlavourId) ??
        product.flavours?.find((item) => item.id === movement.productFlavourId);
      if (flavourId && productFlavour?.flavourId !== flavourId) continue;

      const key = `${movement.productId}:${movement.productFlavourId}`;
      let row = rowsByKey.get(key);
      if (!row) {
        row = this.emptyRow({
          productId: product.id,
          productName: product.name,
          flavourId: productFlavour?.flavourId ?? '',
          flavourName: productFlavour?.flavour?.name ?? '—',
          productFlavourId: movement.productFlavourId,
          cityId: distributor.cityId ?? '',
          cityName: '',
          distributorId: distributor.id,
          distributorName: distributor.name,
        });
        rowsByKey.set(key, row);
      }

      this.applyMovement(row, movement, fromStart, maps);
    }

    const detailRows = Array.from(rowsByKey.values())
      .filter((row) => this.hasActivity(row))
      .map((row) => this.finalizeRow(row, selectedUomId, maps))
      .sort((a, b) => {
        const productCompare = a.productName.localeCompare(b.productName);
        if (productCompare !== 0) return productCompare;
        return a.flavourName.localeCompare(b.flavourName);
      });

    const rows =
      view === StockReportView.SUMMARY
        ? this.summarizeRows(detailRows)
        : detailRows;
    const totals = this.totalRows(rows);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'STOCK_REPORT_VIEWED',
      description: 'Stock report viewed',
      metadata: {
        fromDate,
        tillDate,
        distributorId,
        productId,
        flavourId,
        uomId: selectedUomId || null,
        view,
        rowCount: rows.length,
      },
    });

    return {
      filters: {
        fromDate,
        tillDate,
        cityId,
        distributorId,
        productId,
        flavourId,
        uomId: selectedUomId || null,
        view,
      },
      distributor: {
        id: distributor.id,
        name: distributor.name,
        cityId: distributor.cityId ?? null,
      },
      uom: selectedUom
        ? {
            id: selectedUom.id,
            name: selectedUom.name,
            isBase: selectedUom.isBase,
          }
        : null,
      baseUom: baseUom
        ? {
            id: baseUom.id,
            name: baseUom.name,
          }
        : null,
      summary: {
        ...totals,
        netChange: this.roundMoney(totals.closing.value - totals.opening.value),
        sellThrough:
          totals.available.qty > 0
            ? this.roundMoney((totals.sales.qty / totals.available.qty) * 100)
            : null,
      },
      rows,
    };
  }
}
