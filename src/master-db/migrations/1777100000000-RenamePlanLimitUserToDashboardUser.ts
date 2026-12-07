import { MigrationInterface, QueryRunner } from "typeorm";

export class RenamePlanLimitUserToDashboardUser1777100000000 implements MigrationInterface {
    name = 'RenamePlanLimitUserToDashboardUser1777100000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        // 1) Enum -> varchar so old/new values can be updated safely
        await queryRunner.query(`
            ALTER TABLE "plan_limits"
            ALTER COLUMN "limitKey" TYPE character varying
            USING "limitKey"::text
        `);

        // 2) Update existing USER key to DASHBOARD_USER (plans + addons)
        await queryRunner.query(`
            UPDATE "plan_limits"
            SET "limitKey" = 'DASHBOARD_USER'
            WHERE "limitKey" = 'USER'
        `);

        await queryRunner.query(`
            UPDATE "addons"
            SET "limitKey" = 'DASHBOARD_USER'
            WHERE "limitKey" = 'USER'
        `);

        // 3) Add APP_USER for every plan that already has DASHBOARD_USER
        //    (same limitValue), so old plans keep working with both keys
        await queryRunner.query(`
            INSERT INTO "plan_limits" ("limitKey", "limitValue", "plan_id")
            SELECT
                'APP_USER' AS "limitKey",
                pl."limitValue" AS "limitValue",
                pl."plan_id" AS "plan_id"
            FROM "plan_limits" pl
            WHERE pl."limitKey" = 'DASHBOARD_USER'
              AND NOT EXISTS (
                  SELECT 1
                  FROM "plan_limits" existing
                  WHERE existing."plan_id" = pl."plan_id"
                    AND existing."limitKey" = 'APP_USER'
              )
        `);

        // 4) Recreate enum with DASHBOARD_USER + APP_USER (and keep other keys)
        await queryRunner.query(`DROP TYPE IF EXISTS "public"."plan_limits_limitkey_enum"`);
        await queryRunner.query(`
            CREATE TYPE "public"."plan_limits_limitkey_enum" AS ENUM(
                'DASHBOARD_USER',
                'APP_USER',
                'STORAGE',
                'SQL_AGENT_DAILY',
                'SQL_AGENT_MONTHLY',
                'WHATSAPP',
                'DAILY_BACKUP'
            )
        `);

        await queryRunner.query(`
            ALTER TABLE "plan_limits"
            ALTER COLUMN "limitKey" TYPE "public"."plan_limits_limitkey_enum"
            USING "limitKey"::"public"."plan_limits_limitkey_enum"
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "plan_limits"
            ALTER COLUMN "limitKey" TYPE character varying
            USING "limitKey"::text
        `);

        // Remove APP_USER rows that were auto-added
        await queryRunner.query(`
            DELETE FROM "plan_limits"
            WHERE "limitKey" = 'APP_USER'
        `);

        await queryRunner.query(`
            UPDATE "plan_limits"
            SET "limitKey" = 'USER'
            WHERE "limitKey" = 'DASHBOARD_USER'
        `);

        await queryRunner.query(`
            UPDATE "addons"
            SET "limitKey" = 'USER'
            WHERE "limitKey" = 'DASHBOARD_USER'
        `);

        await queryRunner.query(`DROP TYPE IF EXISTS "public"."plan_limits_limitkey_enum"`);
        await queryRunner.query(`
            CREATE TYPE "public"."plan_limits_limitkey_enum" AS ENUM(
                'USER',
                'STORAGE',
                'SQL_AGENT_DAILY',
                'SQL_AGENT_MONTHLY',
                'WHATSAPP',
                'DAILY_BACKUP'
            )
        `);

        await queryRunner.query(`
            ALTER TABLE "plan_limits"
            ALTER COLUMN "limitKey" TYPE "public"."plan_limits_limitkey_enum"
            USING "limitKey"::"public"."plan_limits_limitkey_enum"
        `);
    }
}
