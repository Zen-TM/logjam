# 0056. A split import writes each Way its own file, and an import matches only Places of its own type

- **Date:** 2026-12-17
- **Status:** Accepted
- **Supersedes:** —

## Context

A picked GPX, KML or GeoJSON file used to become exactly one Way: a media row
with `origin` `"import"` whose stored blob is the file as picked
(`frontend/src/components/sidebar/panels/wayImport.ts`,
`mobile/src/imports/vectorImports.ts`). Files often hold more than that: several
tracks, and waypoints that are really Places. The import preview now lets the
user keep one Way, make one Way per track, or import no Ways, and send the
waypoints to Places, keep them on the Way, or leave them out. The rules for what
it offers and what it saves are `importOptions`, `chooseImport` and `planImport`
in `shared/src/importSplit.ts`.

Splitting a file means more than one Way comes from one picked file, and a Way
*is* its stored file: Download, Send a copy (`api/src/routes/fileSends.ts`),
attaching it to a Place that is shared, copying it into a plan, storage quota
and delete all read or move the blob under the media row.

Waypoints sent to Places go through the Places import's matcher
(`matchPlace` in `shared/src/placeMatch.ts`), which compared each name with
every Place the user has, of any type. It auto-merges an exact name within
`EXACT_NAME_AUTO_DIST_M` (2 km) without showing it, and ignores "exit" and
"entry" in names, so a waypoint called "Claustral Exit" would fold, unseen, into
the user's Claustral canyon. A waypoint file is often a new kind of thing that
should match nothing the user has.

## Decision

- **Each Way an import makes has its own stored file.** The picked file is kept
  as it is only when one Way holds all of it (`PlannedWay.features` is `null`).
  Any other Way's file is written by `writeImportFile` from the parsed features.
- **That file is in the format of the picked file:** GPX from a GPX, KML from a
  KML or KMZ, GeoJSON from a GeoJSON. It holds what the parser reads of a line
  (geometry, name, per-vertex times; updated 2026-12-24), and
  `parseVectorImport` reads back the same features.
  Guard: the corpus round trip in `shared/src/importSplit.test.ts`.
- **A track is the file's own unit, not a line:** a GPX `<trk>` or `<rte>`, a
  KML Placemark, a GeoJSON Feature (`ImportedFeature.properties.track`). A track
  paused into several `<trkseg>`s is one Way.
- **An import matches only Places of the type it lands in**, for waypoints and
  for the CSV Places import alike: `matchCandidatesOfType`, guard
  `shared/src/placeMatch.test.ts`. Importing into a type with no Places yet
  shows no match review.
- **Update 2026-12-24: the parser also keeps what a waypoint says about its
  Place.** `parseVectorImport` reads a point's notes (GPX `<desc>` and `<cmt>`,
  KML `<description>`, GeoJSON `notes`, `description` or `desc`) and, from
  GeoJSON, its other names, sources and attribute values, so Logjam's own
  export comes back whole. A waypoint that matches a Place adds what that
  Place lacks and never replaces what it holds, unless the user's Logjam Web
  merge settings say so (`mergeAdditions` in `shared/src/mergePlace.ts`). A
  line still keeps only geometry, name and times. Everything else above
  stands. Guards: `shared/src/vectorImport.test.ts` (what the parser reads),
  `shared/src/placeExport.test.ts` (the export comes back),
  `shared/src/importSplit.test.ts` and `mobile/src/imports/saveImport.test.ts`
  (what a match adds).

## Consequences

- **Positive:** a split Way is an ordinary import row: sharing, sending,
  downloading, plans, quota and delete need no change and cannot leak another
  track of the same file. A split Way downloads in the format the user gave.
  No schema change.
- **Negative:** when a file is split, or some of it is left out, the picked
  file is not kept anywhere. What the parser does not read is gone from the
  stored Ways: GPX extensions (heart rate, cadence), KML styles and
  ExtendedData, GeoJSON properties other than `name` and `coordTimes`. Choosing
  one Way with the waypoints on it keeps the file whole.
- **Negative:** the same place imported under two types is two Places; the
  user deletes the duplicate. Before, it might have merged.
- **Neutral:** a KML group with a timed line writes all its lines as
  `gx:Track`, so they read back in order.

## Alternatives considered

- **Store the picked file once and have each Way name the features it shows.**
  Tidier storage, and the original survives. Rejected because every path that
  hands a Way to someone hands over its blob: sending, sharing through a Place,
  a plan, a download would all give away the other tracks and waypoints unless
  each one filtered the file on the server. Quota and delete would also need
  reference counting.
- **Keep the picked file as a hidden extra row beside the split Ways.** Keeps
  the original, but it counts against quota twice, is invisible to the user,
  and needs its own delete rule.
- **Write every split Way as GPX** (or every one as GeoJSON). GPX is what most
  devices load, but it cannot hold a KML or GeoJSON area, and a KML user would
  download a different format than they gave. Writing the source format needs
  three small writers, which already existed for GPX and KML lines
  (`shared/src/trackExport.ts`, `shared/src/routeExport.ts`).
- **Match waypoints against every Place, as the CSV import did.** Rejected for
  the silent auto-merge above; a merge is the destructive direction.
