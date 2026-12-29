import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddBusinessSettingNtn1797200000000 implements MigrationInterface {
  name = 'AddBusinessSettingNtn1797200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "business_settings" ADD "ntn" character varying DEFAULT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "business_settings" DROP COLUMN "ntn"`);
  }
}
