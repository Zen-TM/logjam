-- Migration UPGRADE check, part 2 of 2: runs after the head's migrations, and
-- compares against what baseline.sql captured. See baseline.sql for why and
-- for when these release-specific metrics are replaced. Fails (exit 3) listing
-- EVERY mismatch, not just the first.

\set ON_ERROR_STOP on

-- 20261230000000_no_track_file_left_on_a_place: no track file is left on a place, each
-- one that was is a file of the same owner or plan with its key and size, every
-- sharee of its place has a tombstone for it, and no other row changed.
-- Mutations, each seen red: drop the tombstone INSERT; drop `updated_at` from
-- the UPDATE; drop `origin` from it; drop the `media_type` test (the photo
-- comes off too).
SELECT to_regclass('upgrade_check_routes.media') IS NOT NULL AS routes_apply \gset
\if :routes_apply
DO $$
DECLARE bad BIGINT;
BEGIN
  WITH was AS (
    SELECT b.*, (b.linked_type = 'place' AND b.media_type IN
      ('application/gpx+xml', 'application/vnd.google-earth.kml+xml', 'application/geo+json')) AS moved
      FROM upgrade_check_routes.media b
  )
  SELECT count(*) INTO bad
    FROM was b LEFT JOIN media m ON m.id = b.id
   WHERE m.id IS NULL
      OR (m.s3_key_display, m.file_size_bytes, m.owner_id, m.plan_id)
         IS DISTINCT FROM (b.s3_key_display, b.file_size_bytes, b.owner_id, b.plan_id)
      OR CASE WHEN b.moved
           THEN m.linked_type <> 'none' OR m.linked_id IS NOT NULL
             OR m.origin IS DISTINCT FROM COALESCE(b.origin, 'import')
             OR m.updated_at <= b.updated_at
           ELSE (m.linked_type, m.linked_id, m.origin, m.updated_at)
                IS DISTINCT FROM (b.linked_type, b.linked_id, b.origin, b.updated_at)
         END;
  IF bad > 0 THEN
    RAISE EXCEPTION 'upgrade-check: % media row(s) not as expected', bad;
  END IF;

  SELECT count(*) INTO bad
    FROM upgrade_check_routes.media b
    JOIN upgrade_check_routes.shares s ON s.place_id = b.linked_id
    LEFT JOIN sync_tombstones t
      ON t.user_id = s.shared_with_id AND t.entity_type = 'media' AND t.entity_id = b.id
   WHERE b.linked_type = 'place' AND b.media_type IN
     ('application/gpx+xml', 'application/vnd.google-earth.kml+xml', 'application/geo+json')
     AND t.id IS NULL;
  IF bad > 0 THEN
    RAISE EXCEPTION 'upgrade-check: % sharee tombstone(s) missing', bad;
  END IF;
END $$;
DROP SCHEMA upgrade_check_routes CASCADE;
\endif
