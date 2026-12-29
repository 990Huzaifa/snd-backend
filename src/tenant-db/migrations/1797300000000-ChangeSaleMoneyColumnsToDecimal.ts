import { MigrationInterface, QueryRunner } from 'typeorm';

type MoneyColumn = {
  name: string;
  precision: number;
  scale: number;
};

const SALE_ORDER_COLUMNS: MoneyColumn[] = [
  { name: 'orderTotal', precision: 12, scale: 2 },
  { name: 'taxPercentage', precision: 5, scale: 2 },
  { name: 'taxAmount', precision: 12, scale: 2 },
  { name: 'discountPercentage', precision: 5, scale: 2 },
  { name: 'discountAmount', precision: 12, scale: 2 },
  { name: 'totalAmount', precision: 12, scale: 2 },
];

const SALE_ORDER_ITEM_COLUMNS: MoneyColumn[] = [
  { name: 'discountPercentage', precision: 5, scale: 2 },
  { name: 'discountAmount', precision: 12, scale: 2 },
  { name: 'totalAmount', precision: 12, scale: 2 },
];

const SALE_INVOICE_COLUMNS: MoneyColumn[] = [
  { name: 'invoiceTotal', precision: 12, scale: 2 },
  { name: 'taxPercentage', precision: 5, scale: 2 },
  { name: 'taxAmount', precision: 12, scale: 2 },
  { name: 'discountPercentage', precision: 5, scale: 2 },
  { name: 'discountAmount', precision: 12, scale: 2 },
  { name: 'totalDiscountAmount', precision: 12, scale: 2 },
  { name: 'totalTaxAmount', precision: 12, scale: 2 },
  { name: 'subTotalAmount', precision: 12, scale: 2 },
  { name: 'totalAmount', precision: 12, scale: 2 },
];

const SALE_INVOICE_ITEM_COLUMNS: MoneyColumn[] = [
  { name: 'discountPercentage', precision: 5, scale: 2 },
  { name: 'discountAmount', precision: 12, scale: 2 },
  { name: 'taxPercentage', precision: 5, scale: 2 },
  { name: 'taxAmount', precision: 12, scale: 2 },
  { name: 'subTotalAmount', precision: 12, scale: 2 },
  { name: 'totalAmount', precision: 12, scale: 2 },
];

export class ChangeSaleMoneyColumnsToDecimal1797300000000 implements MigrationInterface {
  name = 'ChangeSaleMoneyColumnsToDecimal1797300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.alterToDecimal(queryRunner, 'sale_orders', SALE_ORDER_COLUMNS);
    await this.alterToDecimal(queryRunner, 'sale_order_items', SALE_ORDER_ITEM_COLUMNS);
    await this.alterToDecimal(queryRunner, 'sale_invoices', SALE_INVOICE_COLUMNS);
    await this.alterToDecimal(queryRunner, 'sale_invoice_items', SALE_INVOICE_ITEM_COLUMNS);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await this.alterToInteger(queryRunner, 'sale_invoice_items', SALE_INVOICE_ITEM_COLUMNS);
    await this.alterToInteger(queryRunner, 'sale_invoices', SALE_INVOICE_COLUMNS);
    await this.alterToInteger(queryRunner, 'sale_order_items', SALE_ORDER_ITEM_COLUMNS);
    await this.alterToInteger(queryRunner, 'sale_orders', SALE_ORDER_COLUMNS);
  }

  private async alterToDecimal(
    queryRunner: QueryRunner,
    table: string,
    columns: MoneyColumn[],
  ): Promise<void> {
    for (const column of columns) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ALTER COLUMN "${column.name}" TYPE numeric(${column.precision},${column.scale}) USING "${column.name}"::numeric(${column.precision},${column.scale})`,
      );
    }
  }

  private async alterToInteger(
    queryRunner: QueryRunner,
    table: string,
    columns: MoneyColumn[],
  ): Promise<void> {
    for (const column of columns) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ALTER COLUMN "${column.name}" TYPE integer USING ROUND("${column.name}")::integer`,
      );
    }
  }
}
