-- Identity status of each account, moderators, rug reports and Somewhere Points. Only adds.
-- CreateEnum
CREATE TYPE "IdentityStatus" AS ENUM ('unverified', 'pending', 'verified', 'rejected', 'restricted');

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('user', 'moderator');

-- CreateEnum
CREATE TYPE "RugReason" AS ENUM ('liquidity_pulled', 'creator_dumped', 'cannot_sell', 'rules_changed', 'other');

-- CreateEnum
CREATE TYPE "RugReportStatus" AS ENUM ('pending', 'confirmed', 'dismissed', 'false_report');

-- CreateEnum
CREATE TYPE "PointsAction" AS ENUM ('profile_completed', 'daily_visit', 'rug_report_confirmed', 'false_rug_report');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "identity_session_id" VARCHAR(64),
ADD COLUMN     "identity_status" "IdentityStatus" NOT NULL DEFAULT 'unverified',
ADD COLUMN     "role" "UserRole" NOT NULL DEFAULT 'user';

-- CreateTable
CREATE TABLE "rug_reports" (
    "id" UUID NOT NULL,
    "reporter_id" UUID NOT NULL,
    "chain" VARCHAR(16) NOT NULL,
    "token_address" VARCHAR(64) NOT NULL,
    "reason" "RugReason" NOT NULL,
    "details" VARCHAR(500) NOT NULL DEFAULT '',
    "status" "RugReportStatus" NOT NULL DEFAULT 'pending',
    "reviewer_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rug_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "points_entries" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "action" "PointsAction" NOT NULL,
    "points" INTEGER NOT NULL,
    "season" INTEGER NOT NULL,
    "source_key" VARCHAR(120) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "points_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "rug_reports_chain_token_address_status_idx" ON "rug_reports"("chain", "token_address", "status");

-- CreateIndex
CREATE INDEX "rug_reports_status_idx" ON "rug_reports"("status");

-- CreateIndex
CREATE UNIQUE INDEX "rug_reports_reporter_id_chain_token_address_key" ON "rug_reports"("reporter_id", "chain", "token_address");

-- CreateIndex
CREATE INDEX "points_entries_season_user_id_idx" ON "points_entries"("season", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "points_entries_user_id_source_key_key" ON "points_entries"("user_id", "source_key");

-- CreateIndex
CREATE UNIQUE INDEX "users_identity_session_id_key" ON "users"("identity_session_id");

-- AddForeignKey
ALTER TABLE "rug_reports" ADD CONSTRAINT "rug_reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rug_reports" ADD CONSTRAINT "rug_reports_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "points_entries" ADD CONSTRAINT "points_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

