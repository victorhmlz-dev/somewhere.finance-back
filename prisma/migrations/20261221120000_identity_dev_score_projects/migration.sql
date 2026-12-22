-- AlterTable
ALTER TABLE "wallets" ADD COLUMN     "is_public" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "token_launches" (
    "id" UUID NOT NULL,
    "chain" VARCHAR(16) NOT NULL,
    "token_address" VARCHAR(64) NOT NULL,
    "creator_address" VARCHAR(64) NOT NULL,
    "name" VARCHAR(60),
    "symbol" VARCHAR(20),
    "launchpad" VARCHAR(60),
    "launched_at" TIMESTAMPTZ(3) NOT NULL,
    "observed_from_launch" BOOLEAN NOT NULL,
    "peak_liquidity_usd" DOUBLE PRECISION,
    "peak_price_usd" DOUBLE PRECISION,
    "liquidity_usd" DOUBLE PRECISION,
    "price_usd" DOUBLE PRECISION,
    "market_cap_usd" DOUBLE PRECISION,
    "graduated" BOOLEAN NOT NULL DEFAULT false,
    "liquidity_pulled_at" TIMESTAMPTZ(3),
    "collapsed_at" TIMESTAMPTZ(3),
    "survived_7d" BOOLEAN,
    "survived_30d" BOOLEAN,
    "checked_at" TIMESTAMPTZ(3),
    "next_check_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "token_launches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "chain" VARCHAR(16) NOT NULL,
    "token_address" VARCHAR(64) NOT NULL,
    "creator_address" VARCHAR(64) NOT NULL,
    "name" VARCHAR(60),
    "symbol" VARCHAR(20),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "token_launches_creator_address_idx" ON "token_launches"("creator_address");

-- CreateIndex
CREATE INDEX "token_launches_next_check_at_idx" ON "token_launches"("next_check_at");

-- CreateIndex
CREATE UNIQUE INDEX "token_launches_chain_token_address_key" ON "token_launches"("chain", "token_address");

-- CreateIndex
CREATE INDEX "projects_owner_id_idx" ON "projects"("owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_chain_token_address_key" ON "projects"("chain", "token_address");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

