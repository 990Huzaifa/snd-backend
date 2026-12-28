import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAllowRetailerCheckin1796600000000 implements MigrationInterface {
  name = 'AddAllowRetailerCheckin1796600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD "allowRetailerCheckin" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "allowRetailerCheckin"`);
  }
}
