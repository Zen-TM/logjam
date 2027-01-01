-- Migration UPGRADE check, part 2 of 2: runs after the head's migrations, and
-- compares against what baseline.sql captured. See baseline.sql for why and
-- for when these release-specific metrics are replaced. Fails (exit 3) listing
-- EVERY mismatch, not just the first.

\set ON_ERROR_STOP on

-- 20270101000000_clear_dropped_gauge_links: no place is lost, one that lost its
-- gauge has a newer `updated_at` (phones pull by it), and no other place
-- changed. The fixtures on a dropped gauge are unlinked.
-- Mutations, each seen red: drop `updated_at` from the UPDATE; drop its WHERE;
-- take the last id off its list.
SELECT to_regclass('upgrade_check_gauges.places') IS NOT NULL AS gauges_apply \gset
\if :gauges_apply
DO $$
DECLARE bad BIGINT;
BEGIN
  SELECT count(*) INTO bad
    FROM upgrade_check_gauges.places b LEFT JOIN places p ON p.id = b.id
   WHERE p.id IS NULL
      OR CASE WHEN b.gauge_id IS NOT NULL AND p.gauge_id IS NULL
           THEN p.updated_at <= b.updated_at
           ELSE (p.gauge_id, p.updated_at) IS DISTINCT FROM (b.gauge_id, b.updated_at)
         END;
  IF bad > 0 THEN
    RAISE EXCEPTION 'upgrade-check: % place row(s) not as expected', bad;
  END IF;

  SELECT count(*) INTO bad
    FROM places
   WHERE (id LIKE 'upgrade-fixture-dropped-%' AND gauge_id IS NOT NULL)
      OR (id = 'upgrade-fixture-kept' AND gauge_id IS NULL);
  IF bad > 0 THEN
    RAISE EXCEPTION 'upgrade-check: % fixture place(s) with the wrong gauge link', bad;
  END IF;
END $$;
DROP SCHEMA upgrade_check_gauges CASCADE;
\endif
