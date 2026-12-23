import { MigrationInterface, QueryRunner } from "typeorm";

export class AddAutoApproveRetailerSetting1796400000000 implements MigrationInterface {
    name = 'AddAutoApproveRetailerSetting1796400000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "system_settings" ADD "autoApproveRetailer" boolean NOT NULL DEFAULT false`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "system_settings" DROP COLUMN "autoApproveRetailer"`);
    }

}
