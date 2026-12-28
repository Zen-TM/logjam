-- Additive: the image still running never reads or writes it, and its inserts
-- take the default.
ALTER TABLE "places" ADD COLUMN "points" JSONB NOT NULL DEFAULT '[]';
