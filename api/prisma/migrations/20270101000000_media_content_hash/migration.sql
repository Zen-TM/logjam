-- AlterTable
ALTER TABLE "media" ADD COLUMN     "content_hash" TEXT;

-- CreateIndex
CREATE INDEX "media_owner_id_content_hash_idx" ON "media"("owner_id", "content_hash");
