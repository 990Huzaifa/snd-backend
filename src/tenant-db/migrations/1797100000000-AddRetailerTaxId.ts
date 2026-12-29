import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRetailerTaxId1797100000000 implements MigrationInterface {
  name = 'AddRetailerTaxId1797100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "retailers" ADD "taxId" uuid DEFAULT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "retailers" ADD CONSTRAINT "FK_retailers_taxId" FOREIGN KEY ("taxId") REFERENCES "taxes"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "retailers" DROP CONSTRAINT "FK_retailers_taxId"`,
    );
    await queryRunner.query(`ALTER TABLE "retailers" DROP COLUMN "taxId"`);
  }
}
