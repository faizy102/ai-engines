-- Segments answered from the translation cache (counted within "segments").
ALTER TABLE "usage_records" ADD COLUMN "cached_segments" INTEGER NOT NULL DEFAULT 0;
