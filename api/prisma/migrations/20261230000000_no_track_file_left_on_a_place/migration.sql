-- 20261229000000_place_holds_routes_only took every track file off every place,
-- but the image it replaced could still link one while that release deployed.
-- Its two statements again, so none is left. Data only (ADR 0003). Checked by
-- prisma/upgrade-check/.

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
