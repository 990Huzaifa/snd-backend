import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { ProductPricing } from 'src/tenant-db/entities/product.entity';
import { PJP, PJPRoute, PJPStatus } from 'src/tenant-db/entities/pjp.entity';
import {
  Retailer,
  RetailerCategory,
  RetailerChannel,
  RetailerLedger,
  RetailerVisit,
  Status,
} from 'src/tenant-db/entities/retailer.entity';
import { Route } from 'src/tenant-db/entities/route.entity';
import { Scheme } from 'src/tenant-db/entities/scheme.entity';
import { SaleInvoice } from 'src/tenant-db/entities/sale-invoice.entity';
import {
  OrderStatus,
  SaleOrder,
} from 'src/tenant-db/entities/saleorder.entity';
import {
  ReturnStatus,
  SaleReturn,
} from 'src/tenant-db/entities/sale-return.entity';
import {
  SaleVoucher,
  SaleVoucherStatus,
} from 'src/tenant-db/entities/sale-voucher.entity';
import { SalesmanDistributor } from 'src/tenant-db/entities/user.entity';
import { StockBalance } from 'src/tenant-db/entities/stock.entity';
import {
  TargetPlanAssigneeEntity,
  TargetPlanAssigneeStatus,
  TargetPlanStatus,
} from 'src/tenant-db/entities/target-plan.entity';
import { RetailerInventoryService } from '../retailer/retailer-inventory.service';

const SCHEME_RELATIONS = [
  'slabs',
  'retailers',
  'retailers.retailer',
  'products',
  'products.product',
  'products.productPricing',
  'products.productPricing.uom',
  'productCategories',
  'productCategories.productCategory',
  'retailerChannels',
  'retailerChannels.retailerChannel',
] as const;

const RETAILER_RELATIONS = [
  'createdByUser',
  'approvedByUser',
  'retailerCategory',
  'retailerChannel',
  'tax',
  'route',
  'route.area',
  'route.area.region',
  'route.distributor',
  'route.distributor.company',
  'route.distributor.area',
  'route.distributor.area.region',
] as const;

const ROUTE_RELATIONS = ['area', 'area.region', 'distributor'] as const;

const SALE_VOUCHER_RELATIONS = [
  'retailer',
  'retailer.route',
  'retailer.retailerCategory',
  'retailer.retailerChannel',
  'createdByUser',
  'executedByUser',
] as const;

const SALE_INVOICE_RELATIONS = [
  'distributor',
  'salesman',
  'retailer',
  'route',
  'route.area',
  'scheme',
  'schemeSlab',
  'saleOrder',
  'executedByUser',
  'items',
  'items.product',
  'items.productFlavour',
  'items.productFlavour.flavour',
  'items.productPricing',
  'items.productPricing.uom',
  'items.scheme',
  'items.slab',
] as const;

const ORDER_HISTORY_DAYS = 7;

@Injectable()
export class SalesmanSyncDownService {
  constructor(
    private readonly retailerInventoryService: RetailerInventoryService,
  ) {}

  private normalizeDistributorId(distributorId?: string): string {
    const normalized = (distributorId ?? '').trim();
    if (!normalized) {
      throw new BadRequestException('distributorId is required');
    }
    return normalized;
  }

  async listStockProducts(tenantDb: DataSource, distributorId: string) {
    const normalizedDistributorId = this.normalizeDistributorId(distributorId);

    const balances = await tenantDb
      .getRepository(StockBalance)
      .createQueryBuilder('sb')
      .innerJoinAndSelect('sb.distributor', 'distributor')
      .innerJoinAndSelect('sb.product', 'product')
      .leftJoinAndSelect('product.category', 'category')
      .leftJoinAndSelect('product.brand', 'brand')
      .leftJoinAndSelect('product.pricing', 'pricing')
      .leftJoinAndSelect('pricing.uom', 'pricingUom')
      .innerJoinAndSelect('sb.productFlavour', 'productFlavour')
      .innerJoinAndSelect('productFlavour.flavour', 'flavour')
      .innerJoinAndSelect('sb.uom', 'uom')
      .where('sb.distributorId = :distributorId', {
        distributorId: normalizedDistributorId,
      })
      .andWhere('product.isDelete = :isDelete', { isDelete: false })
      .andWhere('product.isActive = :isActive', { isActive: true })
      .orderBy('product.name', 'ASC')
      .addOrderBy('flavour.name', 'ASC')
      .addOrderBy('uom.name', 'ASC')
      .getMany();

    if (!balances.length) {
      return { result: [] };
    }

    const productIds = [...new Set(balances.map((balance) => balance.productId))];
    const pricings = await tenantDb.getRepository(ProductPricing).find({
      where: { productId: In(productIds) },
      relations: ['uom'],
    });

    const pricingMap = new Map(
      pricings.map((pricing) => [`${pricing.productId}:${pricing.uomId}`, pricing]),
    );

    const result = balances.map((balance) => ({
      ...balance,
      pricing: pricingMap.get(`${balance.productId}:${balance.uomId}`) ?? null,
    }));

    return { result };
  }

  async listSchemes(tenantDb: DataSource) {
    const schemes = await tenantDb.getRepository(Scheme).find({
      where: { isDeleted: false, isActive: true },
      relations: [...SCHEME_RELATIONS],
      order: { createdAt: 'DESC' },
    });

    return { result: schemes };
  }

  async listRoutes(tenantDb: DataSource, distributorId: string) {
    const normalizedDistributorId = this.normalizeDistributorId(distributorId);

    const routes = await tenantDb.getRepository(Route).find({
      where: { distributorId: normalizedDistributorId },
      relations: [...ROUTE_RELATIONS],
      order: { name: 'ASC' },
    });

    return { result: routes };
  }

  async listRetailers(tenantDb: DataSource) {
    const retailers = await tenantDb.getRepository(Retailer).find({
      relations: [...RETAILER_RELATIONS],
      order: { shopName: 'ASC' },
      where: { status: Status.ACTIVE },
    });

    if (!retailers.length) {
      return { result: [] };
    }

    const retailerIds = retailers.map((retailer) => retailer.id);
    const latestLedgers = await tenantDb
      .getRepository(RetailerLedger)
      .createQueryBuilder('ledger')
      .distinctOn(['ledger.retailerId'])
      .select(['ledger.retailerId', 'ledger.currentBalance'])
      .where('ledger.retailerId IN (:...retailerIds)', { retailerIds })
      .orderBy('ledger.retailerId', 'ASC')
      .addOrderBy('ledger.createdAt', 'DESC')
      .getMany();

    const balanceByRetailerId = new Map(
      latestLedgers.map((entry) => {
        const balance = Number(entry.currentBalance);
        return [entry.retailerId, Number.isFinite(balance) ? balance : 0];
      }),
    );

    const result = retailers.map((retailer) => ({
      ...retailer,
      saleTax: Boolean(retailer.saleTax),
      taxId: retailer.taxId ?? null,
      tax:
        retailer.saleTax && retailer.tax
          ? {
              id: retailer.tax.id,
              type: retailer.tax.type,
              value: retailer.tax.value,
            }
          : null,
      currentBalance: balanceByRetailerId.get(retailer.id) ?? 0,
    }));

    return { result };
  }

  async listPjps(tenantDb: DataSource, user: { userId: string }) {
    const pjps = await tenantDb.getRepository(PJP).find({
      where: { salesmanId: user.userId, status: PJPStatus.ACTIVE },
      relations: ['salesman'],
      order: { weekStartDate: 'DESC' },
    });

    if (!pjps.length) {
      return { result: [] };
    }

    const pjpRoutes = await tenantDb.getRepository(PJPRoute).find({
      where: { pjpId: In(pjps.map((pjp) => pjp.id)) },
      relations: ['route', 'route.area', 'route.distributor', 'route.distributor.company', 'route.distributor.area'],
      order: { visitDate: 'ASC' },
    });

    const routesByPjpId = new Map<string, PJPRoute[]>();
    for (const pjpRoute of pjpRoutes) {
      const existing = routesByPjpId.get(pjpRoute.pjpId) ?? [];
      existing.push(pjpRoute);
      routesByPjpId.set(pjpRoute.pjpId, existing);
    }

    const result = pjps.map((pjp) => ({
      ...pjp,
      routes: routesByPjpId.get(pjp.id) ?? [],
    }));

    return { result };
  }

  async listPaidSaleVouchers(
    tenantDb: DataSource,
    user: { userId: string },
  ) {
    const vouchers = await tenantDb.getRepository(SaleVoucher).find({
      where: {
        status: In([SaleVoucherStatus.PAID, SaleVoucherStatus.PARTIALLY_PAID]),
      },
      relations: [...SALE_VOUCHER_RELATIONS],
      order: { paymentDate: 'DESC', createdAt: 'DESC' },
    });

    return { result: vouchers };
  }

  async listApprovedSaleInvoices(
    tenantDb: DataSource,
    user: { userId: string },
  ) {
    const invoices = await tenantDb.getRepository(SaleInvoice).find({
      where: {
        salesmanId: user.userId,
      },
      relations: [...SALE_INVOICE_RELATIONS],
      order: { invoiceDate: 'DESC', createdAt: 'DESC' },
    });

    return { result: invoices };
  }

  async listOrderHistory(
    tenantDb: DataSource,
    user: { userId: string },
  ) {
    const toDate = new Date();
    const fromDate = new Date(toDate);
    fromDate.setDate(fromDate.getDate() - ORDER_HISTORY_DAYS);
    fromDate.setHours(0, 0, 0, 0);

    const orders = await tenantDb
      .getRepository(SaleOrder)
      .createQueryBuilder('order')
      .leftJoinAndSelect('order.distributor', 'distributor')
      .leftJoinAndSelect('order.salesman', 'salesman')
      .leftJoinAndSelect('order.retailer', 'retailer')
      .leftJoinAndSelect('retailer.route', 'retailerRoute')
      .leftJoinAndSelect('retailer.retailerCategory', 'retailerCategory')
      .leftJoinAndSelect('retailer.retailerChannel', 'retailerChannel')
      .leftJoinAndSelect('order.route', 'route')
      .leftJoinAndSelect('route.area', 'routeArea')
      .leftJoinAndSelect('order.scheme', 'scheme')
      .leftJoinAndSelect('order.schemeSlab', 'schemeSlab')
      .leftJoinAndSelect('order.executedByUser', 'executedByUser')
      .leftJoinAndSelect('order.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .leftJoinAndSelect('items.productPricing', 'productPricing')
      .leftJoinAndSelect('productPricing.uom', 'pricingUom')
      .leftJoinAndSelect('items.scheme', 'itemScheme')
      .leftJoinAndSelect('items.slab', 'itemSlab')
      .where('order.salesmanId = :salesmanId', { salesmanId: user.userId })
      .andWhere('order.orderStatus IN (:...statuses)', {
        statuses: [OrderStatus.PENDING, OrderStatus.APPROVED],
      })
      .andWhere('order.orderDate >= :fromDate', { fromDate })
      .andWhere('order.orderDate <= :toDate', { toDate })
      .orderBy('order.orderDate', 'DESC')
      .addOrderBy('order.createdAt', 'DESC')
      .getMany();

    return {
      result: orders,
      meta: {
        fromDate: fromDate.toISOString(),
        toDate: toDate.toISOString(),
        days: ORDER_HISTORY_DAYS,
      },
    };
  }

  async listSaleReturnHistory(
    tenantDb: DataSource,
    user: { userId: string },
  ) {
    const toDate = new Date();
    const fromDate = new Date(toDate);
    fromDate.setDate(fromDate.getDate() - ORDER_HISTORY_DAYS);
    fromDate.setHours(0, 0, 0, 0);

    const returns = await tenantDb
      .getRepository(SaleReturn)
      .createQueryBuilder('saleReturn')
      .leftJoinAndSelect('saleReturn.retailer', 'retailer')
      .leftJoinAndSelect('retailer.route', 'retailerRoute')
      .leftJoinAndSelect('retailer.retailerCategory', 'retailerCategory')
      .leftJoinAndSelect('retailer.retailerChannel', 'retailerChannel')
      .leftJoinAndSelect('saleReturn.distributor', 'distributor')
      .leftJoinAndSelect('saleReturn.salesman', 'salesman')
      .leftJoinAndSelect('saleReturn.order', 'order')
      .leftJoinAndSelect('order.distributor', 'orderDistributor')
      .leftJoinAndSelect('order.salesman', 'orderSalesman')
      .leftJoinAndSelect('saleReturn.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .leftJoinAndSelect('items.productPricing', 'productPricing')
      .leftJoinAndSelect('productPricing.uom', 'pricingUom')
      .where('saleReturn.salesmanId = :salesmanId', { salesmanId: user.userId })
      .andWhere('saleReturn.returnStatus IN (:...statuses)', {
        statuses: [ReturnStatus.PENDING, ReturnStatus.APPROVED],
      })
      .andWhere('saleReturn.returnDate >= :fromDate', { fromDate })
      .andWhere('saleReturn.returnDate <= :toDate', { toDate })
      .orderBy('saleReturn.returnDate', 'DESC')
      .addOrderBy('saleReturn.createdAt', 'DESC')
      .getMany();

    return {
      result: returns,
      meta: {
        fromDate: fromDate.toISOString(),
        toDate: toDate.toISOString(),
        days: ORDER_HISTORY_DAYS,
      },
    };
  }

  async listRetailerVisitHistory(
    tenantDb: DataSource,
    user: { userId: string },
  ) {
    const toDate = new Date();
    const fromDate = new Date(toDate);
    fromDate.setDate(fromDate.getDate() - ORDER_HISTORY_DAYS);
    fromDate.setHours(0, 0, 0, 0);

    const visits = await tenantDb
      .getRepository(RetailerVisit)
      .createQueryBuilder('visit')
      .leftJoinAndSelect('visit.retailer', 'retailer')
      .leftJoinAndSelect('retailer.route', 'retailerRoute')
      .leftJoinAndSelect('retailer.retailerCategory', 'retailerCategory')
      .leftJoinAndSelect('retailer.retailerChannel', 'retailerChannel')
      .leftJoinAndSelect('visit.route', 'route')
      .leftJoinAndSelect('route.area', 'routeArea')
      .leftJoinAndSelect('route.distributor', 'routeDistributor')
      .leftJoinAndSelect('visit.user', 'user')
      .where('visit.userId = :userId', { userId: user.userId })
      .andWhere('visit.createdAt >= :fromDate', { fromDate })
      .andWhere('visit.createdAt <= :toDate', { toDate })
      .orderBy('visit.createdAt', 'DESC')
      .getMany();

    return {
      result: visits,
      meta: {
        fromDate: fromDate.toISOString(),
        toDate: toDate.toISOString(),
        days: ORDER_HISTORY_DAYS,
      },
    };
  }

  async listAssignedDistributors(
    tenantDb: DataSource,
    user: { userId: string },
  ) {
    const assignments = await tenantDb.getRepository(SalesmanDistributor).find({
      where: { userId: user.userId },
      relations: [
        'distributor',
        'distributor.company',
        'distributor.area',
        'distributor.area.region',
      ],
      order: { createdAt: 'ASC' },
    });

    const result = assignments
      .map((assignment) => assignment.distributor)
      .filter((distributor) => distributor && !distributor.isDeleted && distributor.isActive);

    return { result };
  }

  // retailer categories
  async listRetailerCategories(tenantDb: DataSource) {
    const categories = await tenantDb.getRepository(RetailerCategory).find({
      order: { name: 'ASC' },
    });
    return { result: categories };
  }

  // retailer channels
  async listRetailerChannels(tenantDb: DataSource) {
    const channels = await tenantDb.getRepository(RetailerChannel).find({
      order: { name: 'ASC' },
    });
    return { result: channels };
  }

  async listAssignedTargetPlans(
    tenantDb: DataSource,
    user: { userId: string },
  ) {
    const assignees = await tenantDb
      .getRepository(TargetPlanAssigneeEntity)
      .createQueryBuilder('assignee')
      .innerJoinAndSelect('assignee.targetPlan', 'plan')
      .leftJoinAndSelect('plan.metrics', 'metric')
      .leftJoinAndSelect('metric.items', 'item')
      .leftJoinAndSelect('item.product', 'product')
      .leftJoinAndSelect('item.category', 'category')
      .leftJoinAndSelect('assignee.snapshots', 'snapshot')
      .leftJoinAndSelect('snapshot.targetMetric', 'snapshotMetric')
      .where('assignee.assigneeId = :userId', { userId: user.userId })
      .andWhere('assignee.status = :activeStatus', {
        activeStatus: TargetPlanAssigneeStatus.ACTIVE,
      })
      .andWhere('plan.status IN (:...statuses)', {
        statuses: [
          TargetPlanStatus.PUBLISHED,
          TargetPlanStatus.LOCKED,
          TargetPlanStatus.CLOSED,
        ],
      })
      .orderBy('plan.startDate', 'DESC')
      .addOrderBy('metric.createdAt', 'ASC')
      .getMany();

    const result = assignees.map((assignee) => ({
      ...assignee.targetPlan,
      assigneeId: assignee.id,
      snapshots: assignee.snapshots ?? [],
    }));

    return { result };
  }

  async listRetailerInventories(tenantDb: DataSource, retailerId?: string) {
    return this.retailerInventoryService.list(tenantDb, retailerId);
  }

  async listActiveProducts(tenantDb: DataSource) {
    return this.retailerInventoryService.listActiveProducts(tenantDb);
  }
}
