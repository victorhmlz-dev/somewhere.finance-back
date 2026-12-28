-- A challenge signed by the main wallet to hand its place to another wallet
ALTER TABLE "auth_challenges" ADD COLUMN     "new_primary_wallet_id" UUID;

-- Only the main wallet signs in, so every account needs one: an account
-- without it gets its oldest wallet as main
UPDATE "wallets" SET "is_primary" = true
WHERE "id" IN (
  SELECT DISTINCT ON ("user_id") "id"
  FROM "wallets"
  WHERE "user_id" NOT IN (SELECT "user_id" FROM "wallets" WHERE "is_primary")
  ORDER BY "user_id", "created_at", "id"
);
