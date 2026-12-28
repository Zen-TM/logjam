-- A place holds routes and never a track file, whose times told a sharee when
-- its owner was there. Every track file on a place comes off it and stays as a
-- file of its owner's (a plan's, where a plan holds the place): nothing is
-- deleted, so no S3 object or storage charge moves. One uploaded straight onto
-- a place had no origin, which a file on nothing needs to be listed at all.
-- Data only, so the image still serving reads the rows as it always has (ADR
-- 0003). Checked by prisma/upgrade-check/.

-- The place's sharees are told by delta to forget it, before the link they are
-- found through is gone. Its owner gets the changed row instead.
INSERT INTO sync_tombstones (user_id, entity_type, entity_id)
SELECT s.shared_with_id, 'media', m.id
  FROM media m
  JOIN place_shares s ON s.place_id = m.linked_id
 WHERE m.linked_type = 'place'
   AND m.media_type IN ('application/gpx+xml', 'application/vnd.google-earth.kml+xml', 'application/geo+json');

UPDATE media
   SET linked_type = 'none',
       linked_id = NULL,
       origin = COALESCE(origin, 'import'),
       updated_at = CURRENT_TIMESTAMP
 WHERE linked_type = 'place'
   AND media_type IN ('application/gpx+xml', 'application/vnd.google-earth.kml+xml', 'application/geo+json');
