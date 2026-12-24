import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddBusinessSettings1796500000000 implements MigrationInterface {
  name = 'AddBusinessSettings1796500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "business_settings" (
        "id" SERIAL NOT NULL,
        "businessName" character varying,
        "logo" character varying,
        "contactPhone" character varying,
        "customerSupportNumber" character varying,
        "address" text,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_business_settings_id" PRIMARY KEY ("id")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "business_settings"`);
  }
}
