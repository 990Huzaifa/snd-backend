import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTaxes1797000000000 implements MigrationInterface {
  name = 'AddTaxes1797000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "public"."taxes_type_enum" AS ENUM(
        'SALES_TAX',
        'FURTHER_TAX',
        'EXTRA_TAX',
        'WITHHOLDING_TAX',
        'ADVANCE_TAX',
        'GST',
        'OTHER'
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "taxes" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "type" "public"."taxes_type_enum" NOT NULL,
        "value" numeric(5,2) NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_taxes_id" PRIMARY KEY ("id")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "taxes"`);
    await queryRunner.query(`DROP TYPE "public"."taxes_type_enum"`);
  }
}
