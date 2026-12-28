-- A place may hold several routes. Expand-safe: the previous image only reads
-- and writes rows this index change leaves valid.
DROP INDEX "routes_place_id_key";
CREATE INDEX "routes_place_id_idx" ON "routes"("place_id");
