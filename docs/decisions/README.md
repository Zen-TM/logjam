# Architecture decision records

An ADR keeps the reasoning for a choice someone could later undo without
knowing why. One file per decision, `NNNN-kebab-title.md`, in the order they
were made. Whether a change earns one: root `AGENTS.md` → Decisions.

This page is how to write one, supersede one and keep one current. The
[index](#index) is at the end.

## Writing an ADR

Start from [`0000-template.md`](0000-template.md). An ADR ships in the same PR
as the change it explains, so a reviewer reads the reasoning beside the diff.
Merging that PR accepts it.

### Number, title, status

- **Number:** the highest in this directory plus one. Never reuse or fill a
  number. If another branch takes the same number first, renumber yours when
  you rebase, and fix every link to it.
- **Title and filename:** the title states the decision, so the index reads
  as a list of rules: "A PlaceLink grants no visibility", not "Place links".
  The filename is `NNNN-` plus a short kebab-case form of the title.
- **Date:** the day the decision was made.
- **Status:** `Accepted`. Merging the PR accepts it, so `Draft` is not used.

### The sections

Whoever finds this ADR later is changing code and searches this directory for
the paths and symbols involved. Name them in the ADR, or it is never found.

- **Context:** what forced the choice: the constraint or the failure, with
  the paths, symbols, dates and incident that pin it down. Leave out how the
  bug was found and anything that belongs under Alternatives. Keep history
  only when it stops someone repeating it.
- **Decision:** a rule that a later change could break and a reviewer could
  check. A description of the feature or an account of the fix is not a
  decision. Name the guard test that enforces it. If there is none, say so.
- **Consequences:** always name the cost. A choice between real alternatives
  gives something up, usually what the rejected option had going for it. Also
  name the work it leaves for later: 0009's key must be backed up, and
  rotating it needs a new build.
- **Alternatives considered:** each option that was really rejected and why.
  The first to list is the obvious one the next contributor would reach for.
  If you know an option was built and then removed, say so, so it is not
  built again.

Never write "Not recorded" in a new ADR, and never invent an alternative or a
consequence to fill a section. If you cannot name a real rejected option, the
change probably fails the first Decisions criterion in root `AGENTS.md`: stop
and say so rather than write the ADR. The template's "Not recorded" is only
for backfilling a decision made long ago, whose date comes from `git log`.

### Index and links

- Add a row to the [index](#index): number, title as in the H1, date, status.
- If most sessions in a directory must follow the rule, it also gets one line
  in that directory's `AGENTS.md`, linking the ADR. If a guard test fails
  loudly on the mistake, put the pointer in its assertion message instead.
  Before adding either, read
  [`.agents/skills/authoring-skills/references/agents-md.md`](../../.agents/skills/authoring-skills/references/agents-md.md).

## When a decision changes: supersede it

An accepted ADR's decision is never edited to say something else.

1. Write a new ADR that states the whole current decision, so a reader never
   has to merge two files. Set its `Supersedes` to the old one, and say in
   Context what changed.
2. In the old ADR, change only the status line, to `Superseded by [NNNN](…)`.
   Update its index row to match.
3. Search for every citation of the old number or file
   (`git grep -n -e 'decisions/NNNN' -e '\[NNNN\]'`), in `AGENTS.md` lines,
   comments and guard-test messages, and point each one at the new ADR.

## While a decision stands: keep it current

An accepted ADR changes in three ways only:

- **A moved path or renamed symbol** is corrected in place, unmarked, in the
  change that moved it: this directory is found by searching for the paths a
  change touches. Guard: `shared/src/adrReferences.test.ts`, which also fails
  on a path the change deletes; the ADR then describes what it held in words.
- **A stale fact or figure** is corrected in place and marked
  "(updated YYYY-MM-DD)".
- **A narrow exception, an addition to a rule, or a reason that no longer
  holds,** is a bullet under
  Decision, `**Update YYYY-MM-DD: <what changes>.**`, that says what still
  holds the decision up and ends "Everything else above stands". For an
  exception, list the option you rejected under Alternatives. When no reason
  is left holding the decision up, supersede it. An addition is anything a
  Decision rule gains: a stage in its workflow, a member of its list, a case
  it now covers. It leaves the rule's own text in force, which is why it is a
  bullet and not a new ADR. It is a bullet even when another ADR carries the
  reason; the bullet then links that ADR. An addition already marked in place
  stays as it is. Whatever the bullet is for, each earlier line it makes
  false also takes the stale-fact mark, so a reader who lands there first is
  not misled.

Leave the title, status and index row alone. If the change would alter what
the decision chooses, or a reader would need both texts to know the rule,
supersede instead.

## Index

| # | Decision | Date | Status |
|---|---|---|---|
| [0001](0001-rds-tls-via-bundled-ca.md) | The API image connects to RDS over verified TLS using a bundled CA | 2026-06-11 | Superseded by [0048](0048-database-connections-verify-the-brains-certificate-and-never-fall-back-to-plain.md) |
| [0002](0002-place-share-visibility.md) | Place share visibility | 2026-07-04 | Accepted |
| [0003](0003-pre-deploy-migrations-expand-contract.md) | Prod migrations run in a gated pre-deploy task; migrations are expand/contract | 2026-07-17 | Accepted |
| [0004](0004-mobile-sentry-and-scrubber.md) | Mobile crash reporting: Sentry behind a scrubber and a consent gate | 2026-07-23 | Accepted |
| [0005](0005-offline-region-downloads.md) | Offline region downloads: one queue, the file is the checkpoint | 2026-07-30 | Accepted |
| [0006](0006-on-device-data-privacy.md) | On-device data privacy: app lock off by default, declared stores, one wipe path | 2026-08-04 | Accepted |
| [0007](0007-guest-mode-is-dont-sync-yet.md) | Guest mode is "don't sync yet", not a separate storage path | 2026-08-05 | Accepted |
| [0008](0008-geopdf-import-by-file-uri.md) | GeoPDF import takes a file URI, never bytes | 2026-08-10 | Accepted |
| [0009](0009-signed-ota-updates.md) | OTA updates are code-signed, with the private key outside the repo | 2026-08-16 | Superseded by [0046](0046-ota-hotfixes-publish-from-ci-on-a-labelled-merge.md) |
| [0010](0010-map-sensors-only-while-focused.md) | Map sensors run only while the map is focused and foregrounded; the heading lives outside React state | 2026-08-17 | Accepted |
| [0011](0011-compass-heading-pipeline.md) | Compass heading: gyro-fused source, one camera writer, a rate-tracking display | 2026-08-17 | Accepted |
| [0012](0012-declination-and-compass-fault-warnings.md) | Declination is learned from the platform; compass faults are warned about, not corrected | 2026-08-17 | Accepted |
| [0013](0013-background-work-battery-rules.md) | Nothing automatic runs or wakes the radio behind a dark screen | 2026-08-17 | Accepted |
| [0014](0014-track-recording-fix-rate-and-map-boost.md) | Track recording: fix-rate presets, and a boost to `finest` while the map is looked at | 2026-08-17 | Accepted |
| [0015](0015-mlrn-11-map-interaction-rules.md) | MLRN 11 (Fabric): the map interaction rules that follow from it | 2026-08-18 | Accepted |
| [0016](0016-share-versus-send-a-copy.md) | Share and Send a copy are two verbs, answered in one panel and the inbox | 2026-08-22 | Accepted |
| [0017](0017-inbox-edits-are-outbox-ops.md) | Inbox read state and deletion are outbox ops; a refetch replays the queue | 2026-08-30 | Accepted |
| [0018](0018-foreign-fields.md) | foreignFields for values whose definition the recipient lacks | 2026-09-06 | Accepted |
| [0019](0019-place-links-grant-no-visibility.md) | A PlaceLink grants no visibility | 2026-09-06 | Superseded by [0059](0059-a-place-carries-its-own-points-shared-with-it.md) |
| [0020](0020-share-the-decision-not-the-drawing.md) | Share the decision, not the drawing: shared declarations + parity tests, no generated cross-platform UI | 2026-09-25 | Accepted |
| [0021](0021-agpl-and-dco.md) | AGPL-3.0 only; DCO sign-off, not a CLA | 2026-09-25 | Accepted |
| [0022](0022-mobile-builds-supported-three-months.md) | A Logjam GPS build is supported until three months after its successor's release; SYNC_PROTOCOL keeps N−1 until then | 2026-09-28 | Accepted |
| [0023](0023-ota-runtime-is-the-native-fingerprint.md) | An OTA update's runtime version is the native fingerprint, and a production update ships only from its release's branch | 2026-09-28 | Accepted |
| [0024](0024-prod-terraform-applies-on-merge-by-plan-fingerprint.md) | Prod Terraform applies on merge, and only the plan the PR showed | 2026-09-28 | Superseded by [0026](0026-plan-fingerprint-covers-planned-values.md) |
| [0025](0025-github-settings-in-terraform.md) | The repository's GitHub settings are Terraform, applied on merge like prod | 2026-09-29 | Accepted |
| [0026](0026-plan-fingerprint-covers-planned-values.md) | The apply compares an HMAC of each changed resource's planned values, reporting first and refusing once trusted | 2026-10-02 | Accepted |
| [0027](0027-pr-plans-run-after-the-maintainer-approves.md) | Pull-request plans run only after the maintainer approves them | 2026-10-03 | Superseded by [0035](0035-pr-plans-run-unattended-and-a-main-only-job-signs-them.md) |
| [0028](0028-a-height-comes-from-the-finest-dem-source-that-has-it.md) | A height comes from the finest DEM source that has it, and a seam is measured in one source | 2026-10-10 | Accepted |
| [0029](0029-vector-map-with-every-signed-in-region.md) | A signed-in region save always includes the vector map; a guest's never does | 2026-10-10 | Superseded by [0036](0036-the-phone-cuts-its-own-offline-clips.md) |
| [0030](0030-dem-tiles-are-terrarium-png-in-pmtiles.md) | A DEM Logjam builds is terrarium PNG tiles, rounded to a quarter metre, in one PMTiles archive | 2026-10-10 | Accepted |
| [0031](0031-nsw-heights-come-from-the-spatial-services-5m-dem.md) | Heights in NSW come from the Spatial Services 5 m DEM, built once into our own archive | 2026-10-10 | Accepted |
| [0032](0032-contributor-aws-access-is-read-only-behind-the-ci-deny.md) | A contributor's AWS access is read-only, behind the CI privacy Deny and MFA | 2026-10-08 | Accepted |
| [0033](0033-the-api-writes-the-sentence-a-user-reads.md) | The API writes the sentence a user reads when it refuses a request | 2026-10-13 | Accepted |
| [0034](0034-location-search-reads-a-public-osm-place-registry.md) | Location search reads a public place registry built from OpenStreetMap | 2026-10-17 | Accepted |
| [0035](0035-pr-plans-run-unattended-and-a-main-only-job-signs-them.md) | Pull-request plans run unattended, and a main-only job signs their comments | 2026-10-18 | Accepted |
| [0036](0036-the-phone-cuts-its-own-offline-clips.md) | Logjam GPS cuts every offline clip itself, from the public archives, for guests too | 2026-10-18 | Accepted |
| [0037](0037-undo-restores-what-an-import-changed-for-a-day.md) | Undoing an import puts back what it changed, field by field, for a day | 2026-10-18 | Accepted |
| [0038](0038-a-forecast-request-sends-the-cell-not-the-spot.md) | A forecast request sends the 0.1° cell and the height, never the spot, straight from the client to Open-Meteo | 2026-10-18 | Accepted |
| [0039](0039-the-statewide-slope-archive-is-rounded-to-1-degree.md) | The statewide slope archive is terrarium PMTiles rounded to 1°: Horn over the height tiles, a max pyramid | 2026-10-18 | Accepted |
| [0040](0040-a-sharpened-area-is-a-private-dem-source.md) | A sharpened area is a private DEM source, and each map tile comes from one archive | 2026-10-23 | Accepted |
| [0041](0041-a-session-lasts-ten-years-and-sign-out-everywhere-ends-it.md) | A Cognito session lasts ten years, and Sign out everywhere is how one ends | 2026-10-24 | Accepted |
| [0042](0042-logjam-web-needs-the-popover-api.md) | Logjam Web needs the Popover API: Safari 17, Chrome 114, Firefox 125, and a static page below that | 2026-10-29 | Accepted |
| [0043](0043-geopdfs-render-in-the-browser.md) | GeoPDFs render in the browser, and nothing about one reaches the server | 2026-10-29 | Accepted |
| [0044](0044-river-gauges-are-public-files-from-waternsw-and-bom.md) | River gauges are public files, with readings from WaterNSW and history from the Bureau of Meteorology | 2026-10-30 | Accepted |
| [0045](0045-clients-speak-oidc-draw-their-own-forms-under-cognito.md) | Clients speak OIDC, draw their own forms under Cognito, and a deployment has one issuer | 2026-11-02 | Accepted |
| [0046](0046-ota-hotfixes-publish-from-ci-on-a-labelled-merge.md) | OTA hotfixes publish from CI when a labelled PR merges, signed by a key only main's workflows can read | 2026-11-07 | Superseded by [0057](0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md) |
| [0047](0047-prod-runs-on-one-self-managed-instance-with-object-lock-backups.md) | Prod's API and Postgres run on one self-managed instance, backed up to an Object Lock bucket, with no control plane | 2026-11-10 | Accepted |
| [0048](0048-database-connections-verify-the-brains-certificate-and-never-fall-back-to-plain.md) | Database connections verify the brain's certificate and never fall back to plain | 2026-11-11 | Accepted |
| [0049](0049-the-weather-overlay-is-public-files-cut-from-open-meteos-grids-by-a-job.md) | The Weather overlay is public files cut from Open-Meteo's grids by a scheduled job, which alone runs Open-Meteo's GPL reader | 2026-11-07 | Accepted |
| [0050](0050-measured-rain-is-a-public-file-from-waternsw-gauges.md) | Measured rain is a public file of WaterNSW's gauges, drawn within 15 km and filled from the model only where a gauge has not reported | 2026-11-07 | Accepted |
| [0051](0051-what-a-map-offers-follows-the-ground-it-shows-and-an-accounts-chosen-regions-only-set-defaults.md) | What a map offers follows the ground it shows; an account's chosen regions only set defaults | 2026-11-14 | Accepted |
| [0052](0052-user-facing-text-goes-through-one-catalogue-function.md) | User-facing text goes through one catalogue function, keyed by its English | 2026-11-14 | Accepted |
| [0053](0053-a-lettered-grade-is-stored-as-its-rank.md) | A lettered grade is stored as its rank | 2026-11-14 | Accepted |
| [0054](0054-a-new-regions-heights-are-a-mapterhorn-extract-transcoded-to-adr-0030-tiles.md) | A new region's heights are a Mapterhorn extract, transcoded to ADR 0030 tiles and hosted by Logjam | 2026-11-14 | Accepted |
| [0055](0055-a-regions-terrain-archives-are-filled-with-the-worlds-heights-out-to-whole-world-tiles.md) | A region's terrain archives are filled with the world's heights out to whole world tiles, and what is the region's follows its borders | 2026-11-30 | Accepted |
| [0056](0056-a-split-import-writes-each-ways-own-file-and-matches-places-of-its-own-type.md) | A split import writes each Way its own file, and an import matches only Places of its own type | 2026-12-17 | Accepted |
| [0057](0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md) | OTA updates are served from our own bucket and API and signed at publish time | 2026-12-20 | Accepted |
| [0058](0058-a-trip-is-one-car-to-car-outing-by-default.md) | A trip is one car-to-car outing, by default and never enforced | 2026-12-27 | Accepted |
| [0059](0059-a-place-carries-its-own-points-shared-with-it.md) | A place carries its own points, shared with it | 2026-12-28 | Accepted |
| [0060](0060-one-stored-file-per-account-however-many-places-hold-it.md) | An account stores a photo or video once, however many places hold it | 2027-01-01 | Accepted |
