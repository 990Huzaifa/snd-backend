import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRetailerCreditDaysAndSaleOrderDueDate1797400000000
  implements MigrationInterface
{
  name = 'AddRetailerCreditDaysAndSaleOrderDueDate1797400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "retailers" ADD "creditDays" integer DEFAULT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_orders" ADD "dueDate" TIMESTAMP DEFAULT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sale_orders" DROP COLUMN "dueDate"`);
    await queryRunner.query(`ALTER TABLE "retailers" DROP COLUMN "creditDays"`);
  }
}
