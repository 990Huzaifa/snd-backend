import { MigrationInterface, QueryRunner } from "typeorm";

export class AddDeleteUserRequests1796200000000 implements MigrationInterface {
    name = 'AddDeleteUserRequests1796200000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TYPE "public"."delete_user_requests_status_enum" AS ENUM('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')`);
        await queryRunner.query(`CREATE TABLE "delete_user_requests" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "reason" text, "status" "public"."delete_user_requests_status_enum" NOT NULL DEFAULT 'PENDING', "processedById" uuid, "processedAt" TIMESTAMP, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_delete_user_requests_id" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "delete_user_requests" ADD CONSTRAINT "FK_delete_user_requests_userId" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "delete_user_requests" ADD CONSTRAINT "FK_delete_user_requests_processedById" FOREIGN KEY ("processedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "delete_user_requests" DROP CONSTRAINT "FK_delete_user_requests_processedById"`);
        await queryRunner.query(`ALTER TABLE "delete_user_requests" DROP CONSTRAINT "FK_delete_user_requests_userId"`);
        await queryRunner.query(`DROP TABLE "delete_user_requests"`);
        await queryRunner.query(`DROP TYPE "public"."delete_user_requests_status_enum"`);
    }

}
