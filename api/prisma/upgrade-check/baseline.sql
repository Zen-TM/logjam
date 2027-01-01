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

-- 20270101000000_clear_dropped_gauge_links: a place linked to a gauge that left
-- the list is unlinked, and no other place changes. Off once the base has it.
SELECT NOT EXISTS (
  SELECT 1 FROM _prisma_migrations
   WHERE migration_name = '20270101000000_clear_dropped_gauge_links'
) AS gauges_apply \gset
\if :gauges_apply
\if :{?fixtures}
-- Places on the first and last dropped gauge, on a kept one, and on none.
INSERT INTO users (id, subject, username, email) VALUES
  ('upgrade-fixture-owner', 'upgrade-fixture-owner-sub', 'upgrade_owner', 'owner@upgrade.invalid');
INSERT INTO places (id, owner_id, place_type_id, name, latitude, longitude, gauge_id, updated_at) VALUES
  ('upgrade-fixture-dropped-a', 'upgrade-fixture-owner', 'b0000000-0000-4000-8000-000000000001', 'Fixture canyon', -33.0, 150.0, '201012', '2026-01-01'),
  ('upgrade-fixture-dropped-b', 'upgrade-fixture-owner', 'b0000000-0000-4000-8000-000000000001', 'Fixture canyon', -33.0, 150.0, '215019', '2026-01-01'),
  ('upgrade-fixture-kept', 'upgrade-fixture-owner', 'b0000000-0000-4000-8000-000000000001', 'Fixture canyon', -33.0, 150.0, '212260', '2026-01-01'),
  ('upgrade-fixture-none', 'upgrade-fixture-owner', 'b0000000-0000-4000-8000-000000000001', 'Fixture canyon', -33.0, 150.0, NULL, '2026-01-01');
\endif
CREATE SCHEMA IF NOT EXISTS upgrade_check_gauges;
CREATE TABLE upgrade_check_gauges.places AS
  SELECT id, gauge_id, updated_at FROM places;
\endif
