-- Linked places are removed, and no running image reads the table (ADR 0003):
-- the release before this one stopped. The links are not kept.
DROP TABLE "place_links";
