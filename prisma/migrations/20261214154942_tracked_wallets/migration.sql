-- CreateTable
CREATE TABLE "tracked_wallets" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "family" "WalletFamily" NOT NULL,
    "address" VARCHAR(64) NOT NULL,
    "label" VARCHAR(40) NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tracked_wallets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tracked_wallets_user_id_family_address_key" ON "tracked_wallets"("user_id", "family", "address");

-- AddForeignKey
ALTER TABLE "tracked_wallets" ADD CONSTRAINT "tracked_wallets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
