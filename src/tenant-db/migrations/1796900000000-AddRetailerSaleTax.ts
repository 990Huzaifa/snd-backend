import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRetailerSaleTax1796900000000 implements MigrationInterface {
  name = 'AddRetailerSaleTax1796900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "retailers" ADD "saleTax" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "retailers" DROP COLUMN "saleTax"`);
  }
}
