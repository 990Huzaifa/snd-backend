import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRouteCode1796800000000 implements MigrationInterface {
  name = 'AddRouteCode1796800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "routes" ADD "code" character varying`);

    await queryRunner.query(`
      WITH numbered AS (
        SELECT
          id,
          ROW_NUMBER() OVER (ORDER BY "createdAt" ASC, id ASC) AS rn
        FROM "routes"
      )
      UPDATE "routes" AS route
      SET "code" = 'R' || LPAD(numbered.rn::text, 4, '0')
      FROM numbered
      WHERE route.id = numbered.id
    `);

    await queryRunner.query(`CREATE SEQUENCE IF NOT EXISTS "route_code_seq"`);

    await queryRunner.query(`
      SELECT setval(
        'route_code_seq',
        COALESCE(
          (
            SELECT MAX(CAST(SUBSTRING(code FROM 2) AS INTEGER))
            FROM "routes"
            WHERE code ~ '^R[0-9]+$'
          ),
          0
        ) + 1,
        false
      )
    `);

    await queryRunner.query(`ALTER TABLE "routes" ALTER COLUMN "code" SET NOT NULL`);
    await queryRunner.query(
      `ALTER TABLE "routes" ADD CONSTRAINT "UQ_routes_code" UNIQUE ("code")`,
    );
    await queryRunner.query(`
      ALTER TABLE "routes"
      ALTER COLUMN "code"
      SET DEFAULT ('R' || LPAD(nextval('route_code_seq')::text, 4, '0'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "routes" ALTER COLUMN "code" DROP DEFAULT`);
    await queryRunner.query(`ALTER TABLE "routes" DROP CONSTRAINT "UQ_routes_code"`);
    await queryRunner.query(`ALTER TABLE "routes" DROP COLUMN "code"`);
    await queryRunner.query(`DROP SEQUENCE IF EXISTS "route_code_seq"`);
  }
}
