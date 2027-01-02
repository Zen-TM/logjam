# Changelog

Releases of **Logjam GPS**, the Android app in `mobile/`. Logjam Web and the
API deploy on every merge to `main` and are not versioned here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions are numbered `X.Y.Z`. Each release is a `mobile-vX.Y.Z` tag
whose version matches `mobile/package.json`; the release workflow refuses a
tag without its section here. How a release is cut: [docs/operations/mobile-release.md](docs/operations/mobile-release.md).

## [Unreleased]

## [0.2.1] - 2027-01-02

### Fixed

- The keyboard no longer covers the field you're typing in when you create an
  account, enter a code or reset a password.
- The button that shows a password is inside the password box.
- Signing out tries again if something can't be removed from the phone, and says
  what it was if it still can't.

## [0.2.0] - 2027-01-01

**Before your next trip, update your saved areas on Wi-Fi.** In Saved, open
**Offline maps** and press **Update** on each area. It fetches more detailed
heights where Logjam has them, which can make an area several times bigger. SIX
Maps Base Map is gone and its saved copies are deleted. If it was the only map
you picked for an area, **Update** saves NSW Base Map in its place. To have NSW
Base Map beside another map, save the area again with it picked.

### Added

- NSW Base Map, online and in saved areas.
- Heights, slope and contours from public 1 m and 2 m LiDAR in key areas of
  interest, online and in saved areas. A point on the map says how detailed its
  height is.
- A place can hold its own points, such as a car park or an abseil, drawn on
  the map.
- A place can have several routes.
- A trip can have an end date.
- Plans you're in download by themselves. Their photos, videos and documents
  follow on Wi-Fi from 14 days before the trip.
- Plans hold photos and PDFs, and their places show sources.
- Several people, forms or map items in a plan can be selected at once, and
  someone can be blocked from a plan or its invite.
- A file can be shared to Logjam GPS from another app, or imported from Places.
- The RopeWiki canyon list can be imported without an account. Signing in
  combines it with the canyons the account already has.
- Route files download after each sync, so they draw with no signal.
- A Trip routes layer draws the routes on your trips.
- **Navigate here** in a place's options.
- A trip's page can show the weather on its date.
- A recording made on another device has its colour, stats and export.
- **Report a bug** opens a form when you're signed in, so no GitHub account is
  needed.
- A typed password can be shown.

### Changed

- Saved maps are used first on saved ground, even with signal, so the map stays
  sharp when reception is weak.
- A new install opens on OSM Vector with hillshade.
- The compass, speed and elevation are on unless you turn them off.
- The colour theme is kept on each device, and a new install opens in Ghost Gum.
- The last place you picked is ringed on the map, and its points stand out from
  other places'.
- A point picked beside your location lands on it.
- A stretch of a recording with no positions is drawn dotted.
- A place holds routes, not recordings or files. Adding one makes a route from
  it, and those already on a place were taken off it and are in Saved.
- A photo or video added to both a trip and a place counts once towards your
  storage.
- The position and other details a camera writes into a photo are removed before
  it uploads.
- The positions a recording left out as unreliable are backed up to your account
  with it.
- The map says where Logjam has no map data, and an area with no map to save
  can't be saved.
- River gauges are now the 300 most useful in NSW. A place linked to one that
  was dropped has lost the link.
- The default plan forms have a shorter gear list and no Trip rules.

### Fixed

- Updating Logjam GPS no longer loses a guest's places and trips, or changes
  that haven't synced.
- A weak signal no longer marks SIX Maps as unavailable, or keeps you out of
  your account when the terms change.
- Heights no longer stay on "Checking…" for minutes on slower phones.
- Climb is no longer too high on tracks beside cliffs.
- Slow, steady travel such as wading and scrambling counts as moving time.
- Files open from any app, including Gmail and Drive.
- An imported point keeps its notes.
- Renaming a place, plan or recording reaches every screen and your account.
- Large imports, and deleting many trips or places at once, no longer slow
  Logjam GPS down.
- Swiping a list's header no longer freezes Logjam GPS.
- **Sync now** no longer downloads route files on mobile data when that is off.
- Sharing more than 200 items at once is refused before anything is sent.
- The tap after a double-tap zoom is no longer ignored.
- Deleting a point while drawing or measuring no longer adds one under the
  button.

### Removed

- SIX Maps Base Map, replaced by NSW Base Map.
- Links between places. Existing links are deleted.

## [0.1.1] - 2026-12-21

### Changed

- The sign-in screen no longer says Logjam GPS is only for canyoning.
- Logjam GPS now checks for JavaScript updates at Logjam's own servers, not
  Expo's, and looks once a day, a minute after it starts, not at every launch. An update
  it finds is downloaded and runs from the next time Logjam GPS is opened.

### Fixed

- The map is no longer left blank after something covers it, such as the
  lock screen or another app, and then goes away.

## [0.1.0] - 2026-12-20

The first release.
