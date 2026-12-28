import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTradeOfferToSaleLineItems1796700000000 implements MigrationInterface {
  name = 'AddTradeOfferToSaleLineItems1796700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "sale_order_items" ADD "tradeOffer" numeric(10,2) NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_invoice_items" ADD "tradeOffer" numeric(10,2) NOT NULL DEFAULT '0'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sale_invoice_items" DROP COLUMN "tradeOffer"`);
    await queryRunner.query(`ALTER TABLE "sale_order_items" DROP COLUMN "tradeOffer"`);
  }
}
