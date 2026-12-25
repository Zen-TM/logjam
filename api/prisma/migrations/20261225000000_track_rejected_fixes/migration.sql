-- The GPS fixes a recording's filter refused, kept beside the recording for its
-- owner. EXPAND-ONLY (ADR 0003): a new table nothing else references; the
-- previous API never reads or writes it.

-- CreateTable
CREATE TABLE "track_rejected_fixes" (
    "media_id" TEXT NOT NULL,
    "batch" INTEGER NOT NULL,
    "count" INTEGER NOT NULL,
    "fixes" JSONB NOT NULL,

    CONSTRAINT "track_rejected_fixes_pkey" PRIMARY KEY ("media_id","batch")
);

-- AddForeignKey
ALTER TABLE "track_rejected_fixes" ADD CONSTRAINT "track_rejected_fixes_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "media"("id") ON DELETE CASCADE ON UPDATE CASCADE;
