-- Migration UPGRADE check, part 1 of 2: runs against the database at the BASE
-- schema (what prod runs today, `origin/main`), after its seed, BEFORE the
-- head's migrations. Captures what the data looks like so verify.sql can
-- assert the migrations did what they say. Driven by
-- scripts/migration-upgrade-test.sh; the same pair runs against a restored
-- prod snapshot for a release rehearsal (without fixtures).
--
-- Why this exists: the `migrations` CI job applies every migration to an EMPTY
-- database, so a migration that mishandles an existing row passes CI and fails,
-- or silently drops data, on prod.
--
-- RELEASE-SPECIFIC. The metrics below describe one release's data-moving
-- migrations and switch themselves off once the base has them; the next
-- release that moves data replaces them. Once the base has the migration
-- named below, this file and verify.sql check nothing;
-- api/src/lib/upgradeCheck.unit.test.ts turns red when a newer migration moves
-- data and neither file names it. The generic half (migrations apply over
-- real rows; the result matches schema.prisma) lives in the script and
-- never goes stale.
--
-- `-v fixtures=1` first inserts made-up rows, so the check has something to
-- see change whatever the base seed holds. CI only, never against a prod
-- copy.

\set ON_ERROR_STOP on

-- 20261230000000_no_track_file_left_on_a_place: every track file on a place
-- comes off it (a file with no origin becomes an import) and the place's sharees
-- get a tombstone for it. Photos stay. Off once the base has it.
SELECT NOT EXISTS (
  SELECT 1 FROM _prisma_migrations
   WHERE migration_name = '20261230000000_no_track_file_left_on_a_place'
) AS routes_apply \gset
\if :routes_apply
\if :{?fixtures}
-- An owner's shared place holding an uploaded track, a linked recording and a
-- photo, and a plan's place holding a copied track.
INSERT INTO users (id, subject, username, email) VALUES
  ('upgrade-fixture-owner', 'upgrade-fixture-owner-sub', 'upgrade_owner', 'owner@upgrade.invalid'),
  ('upgrade-fixture-sharee', 'upgrade-fixture-sharee-sub', 'upgrade_sharee', 'sharee@upgrade.invalid');
INSERT INTO trip_plans (id, name, created_by_id, updated_at) VALUES
  ('upgrade-fixture-plan', 'Fixture plan', 'upgrade-fixture-owner', CURRENT_TIMESTAMP);
INSERT INTO places (id, owner_id, plan_id, place_type_id, name, latitude, longitude, updated_at) VALUES
  ('upgrade-fixture-place', 'upgrade-fixture-owner', NULL, 'b0000000-0000-4000-8000-000000000001', 'Fixture canyon', -33.0, 150.0, CURRENT_TIMESTAMP),
  ('upgrade-fixture-plan-place', NULL, 'upgrade-fixture-plan', 'b0000000-0000-4000-8000-000000000001', 'Fixture canyon', -33.0, 150.0, CURRENT_TIMESTAMP);
INSERT INTO place_shares (id, place_id, shared_by_id, shared_with_id) VALUES
  ('upgrade-fixture-share', 'upgrade-fixture-place', 'upgrade-fixture-owner', 'upgrade-fixture-sharee');
INSERT INTO media (id, owner_id, plan_id, linked_type, linked_id, s3_key_display, media_type, filename, file_size_bytes, origin, updated_at) VALUES
  ('upgrade-fixture-upload', 'upgrade-fixture-owner', NULL, 'place', 'upgrade-fixture-place', 'media/fixture/upload/display', 'application/gpx+xml', 'a.gpx', 10, NULL, '2026-01-01'),
  ('upgrade-fixture-recording', 'upgrade-fixture-owner', NULL, 'place', 'upgrade-fixture-place', 'media/fixture/recording/display', 'application/geo+json', 'b.geojson', 10, 'track', '2026-01-01'),
  ('upgrade-fixture-photo', 'upgrade-fixture-owner', NULL, 'place', 'upgrade-fixture-place', 'media/fixture/photo/display', 'image/jpeg', 'c.jpg', 10, NULL, '2026-01-01'),
  ('upgrade-fixture-plan-track', NULL, 'upgrade-fixture-plan', 'place', 'upgrade-fixture-plan-place', 'media/fixture/plan/display', 'application/vnd.google-earth.kml+xml', 'd.kml', 10, NULL, '2026-01-01');
\endif
CREATE SCHEMA IF NOT EXISTS upgrade_check_routes;
CREATE TABLE upgrade_check_routes.media AS
  SELECT id, linked_type, linked_id, origin, media_type, s3_key_display,
         file_size_bytes, owner_id, plan_id, updated_at FROM media;
CREATE TABLE upgrade_check_routes.shares AS
  SELECT place_id, shared_with_id FROM place_shares;
\endif
