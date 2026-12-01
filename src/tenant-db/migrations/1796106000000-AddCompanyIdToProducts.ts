import { MigrationInterface, QueryRunner } from "typeorm";

export class AddCompanyIdToProducts1796106000000 implements MigrationInterface {
    name = 'AddCompanyIdToProducts1796106000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "products" ADD "companyId" uuid`);
        await queryRunner.query(`ALTER TABLE "products" ADD CONSTRAINT "FK_products_companyId" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "products" DROP CONSTRAINT "FK_products_companyId"`);
        await queryRunner.query(`ALTER TABLE "products" DROP COLUMN "companyId"`);
    }

}
