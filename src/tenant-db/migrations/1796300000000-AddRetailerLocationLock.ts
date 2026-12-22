import { MigrationInterface, QueryRunner } from "typeorm";

export class AddRetailerLocationLock1796300000000 implements MigrationInterface {
    name = 'AddRetailerLocationLock1796300000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "retailers" ADD "locationLock" boolean NOT NULL DEFAULT true`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "retailers" DROP COLUMN "locationLock"`);
    }

}
