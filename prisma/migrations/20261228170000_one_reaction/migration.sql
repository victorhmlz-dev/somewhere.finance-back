-- One reaction per user and post or launch. Where someone has several, the
-- latest one stays, and the notifications of the others go with them.
DELETE FROM "reactions" r
USING "reactions" newer
WHERE r."user_id" = newer."user_id"
  AND (
    (r."post_id" IS NOT NULL AND r."post_id" = newer."post_id")
    OR (r."launch_id" IS NOT NULL AND r."launch_id" = newer."launch_id")
  )
  AND (newer."created_at", newer."id") > (r."created_at", r."id");

DELETE FROM "notifications" n
WHERE n."type" = 'reaction'
  AND NOT EXISTS (
    SELECT 1 FROM "reactions" r
    WHERE r."user_id" = n."actor_id"
      AND r."kind" = n."reaction"
      AND r."post_id" IS NOT DISTINCT FROM n."post_id"
      AND r."launch_id" IS NOT DISTINCT FROM n."launch_id"
  );

-- DropIndex
DROP INDEX "reactions_user_id_launch_id_kind_key";

-- DropIndex
DROP INDEX "reactions_user_id_post_id_kind_key";

-- CreateIndex
CREATE UNIQUE INDEX "reactions_user_id_post_id_key" ON "reactions"("user_id", "post_id");

-- CreateIndex
CREATE UNIQUE INDEX "reactions_user_id_launch_id_key" ON "reactions"("user_id", "launch_id");
