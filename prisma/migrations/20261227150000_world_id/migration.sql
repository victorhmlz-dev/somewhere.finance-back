-- AlterTable
ALTER TABLE "users" ADD COLUMN     "human_verified_at" TIMESTAMP(3),
ADD COLUMN     "world_id_nullifier" VARCHAR(80);

-- CreateIndex
CREATE UNIQUE INDEX "users_world_id_nullifier_key" ON "users"("world_id_nullifier");

