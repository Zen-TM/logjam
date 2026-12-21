# Changelog

Releases of **Logjam GPS**, the Android app in `mobile/`. Logjam Web and the
API deploy on every merge to `main` and are not versioned here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/). Each release
is a `mobile-vX.Y.Z` tag whose version matches `mobile/package.json`; the
release workflow refuses a tag without its section here. How a release is
cut: [docs/operations/mobile-release.md](docs/operations/mobile-release.md).

## [Unreleased]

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
