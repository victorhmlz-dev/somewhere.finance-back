-- CreateTable
CREATE TABLE "wallet_history_scans" (
    "id" UUID NOT NULL,
    "chain" VARCHAR(16) NOT NULL,
    "address" VARCHAR(64) NOT NULL,
    "found" INTEGER NOT NULL DEFAULT 0,
    "scanned_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "wallet_history_scans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_history_scans_chain_address_key" ON "wallet_history_scans"("chain", "address");

