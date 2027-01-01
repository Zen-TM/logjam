# Mobile — Logjam GPS

Expo with a dev client and EAS Build, not Expo Go: it has native modules.

## Dev loop

- **`npm run dev:android`** reverses the ports the app dials (8081 Metro, 8080
  API, 4566 MiniStack), installs the dev client if absent and launches it.
  Prefer a real phone: GPS, cameras and the biometric prompt only behave there.
- **`127.0.0.1` in `.env` means the phone:** a missing `adb reverse` looks like
  an app bug, not an error. A new pipeline that presigns S3 URLs needs 4566.
  Point a dev client at `127.0.0.1:8081`, never `10.0.2.2` (emulator too).
- **Never hand-edit `/android` or `/ios`:** add native capability with a config
  plugin and `npx expo install`. After a native change,
  `npx expo prebuild -p android` then `./gradlew :app:assembleDebug` in `android/`,
  or `gh workflow run dev-apk.yml --ref <branch>` for the dev variant's APK.
  A release APK for a device is only `./scripts/build-local-apk.sh`, prod-pointed
  ones too: it bakes in `.env` unless the shell overrides it (header has the
  recipe).
- A second identity: `EXPO_PUBLIC_FAKE_SUB=fake-bob-sub` (dev only, baked into
  the bundle).
- **A phone that holds a real Logjam GPS gets the dev variant:**
  `LOGJAM_APP_VARIANT=dev` at prebuild, for Metro and for `dev:android` builds
  `earth.logjam.gps.dev` ("Logjam Dev", scheme `logjamdev`), which installs
  beside it. A dev build under the real id replaces that app, and signing in
  as another user wipes its local data. Guard: `src/appVariant.test.ts`.

## Rules

- **Before UI work, read `shared/DESIGN.md` then `DESIGN.md` here**: a screen,
  sheet, kit component, icon, colour or user-facing string.
- **Map code follows the MLRN 11 rules:** read [0015](../docs/decisions/0015-mlrn-11-map-interaction-rules.md)
  before changing a layer, a press handler or a camera write.
- **A guest syncs nothing yet:** gate a new server call through
  `auth/capabilities.ts` so a guest makes none, and never add a guest-only
  write path. A public route that says nothing of the user is listed as
  `public` in the guard instead (`imports/canyonList.ts`). Guard:
  `src/guestGate.test.ts`. [0007](../docs/decisions/0007-guest-mode-is-dont-sync-yet.md)

## Privacy and battery

Going offline puts places on the phone, and a flat phone in a canyon is a
navigation failure. [0006](../docs/decisions/0006-on-device-data-privacy.md)

- **What leaves the device carries ids, not place data:** push payloads and
  crash reports (through `src/sentry/scrubEvent.ts`) never carry a place's
  name, coordinates or fields, and a region-of-interest bbox never reaches
  our API: offline clips are cut on the phone (`offline/regionDownloads.ts`,
  guard `offline/regionDownloads.test.ts`). [0004](../docs/decisions/0004-mobile-sentry-and-scrubber.md), [0036](../docs/decisions/0036-the-phone-cuts-its-own-offline-clips.md)
- **A new dependency can add Android permissions:** block each with
  `tools:node="remove"`. Guards: `src/androidPermissions.test.ts` for the
  config, and `mobile-emulator.yml` diffs the built APK's permissions against
  `android-permissions.expected`, so a permission you mean to keep is added
  there.
- **Nothing automatic wakes the radio or the CPU behind a dark screen:** a
  retry, poll or timer arms only in the foreground, and a sensor runs only
  while the screen that shows it is focused. The backgrounded recorder only
  appends points and a map download the user started keeps running; any other
  background work needs the maintainer's sign-off. Guard:
  `src/batteryRules.test.ts`, where a new timer or sensor is declared with why
  it is safe. [0013](../docs/decisions/0013-background-work-battery-rules.md), [0010](../docs/decisions/0010-map-sensors-only-while-focused.md)

## Builds and verify

- **`mobile-emulator.yml` launches the dev build on an emulator** over a live
  local stack, runs `maestro/smoke.yaml` through `scripts/emulator-smoke.sh`
  and checks the added place reached Postgres. It selects by visible text, so
  rewording "Add a place" or a field label means updating the flow; it never
  asserts the map's pixels (a software GPU). The dev APK is cached on the
  native inputs listed in `.github/actions/build-dev-apk/action.yml`: add a
  new native directory to that key.

- `npm run typecheck`, `lint` (no warnings allowed) and `test` gate every change. Nothing in CI
  bundles: run `npx expo export --platform android` before a Gradle build.
- **Lint's `react-hooks/preserve-manual-memoization`** (React Compiler rules)
  fails a `useMemo` or `useCallback` that reads a value computed inline
  from props or state: memoise that value as well, keyed on primitives.
- **Metro does not rebuild `shared/`** (typecheck and test do): `make shared` first.
- **A fresh worktree needs real installs** (`npm ci` in `shared/` and `mobile/`):
  symlinked `node_modules` pass typecheck and vitest, then Metro fails. It also
  lacks the gitignored `.env`, `google-services.json` and `keys/`.
- **OTA is `node scripts/ota-publish.js` (publish, promote, rollback),**
  run by `ota-hotfix.yml`, `ota-rollback.yml` and `ota-preview.yml`: our own
  bucket and API serve updates, so never `eas update`. A production update
  comes only from promoting a `preview` one on a `release/mobile-vX.Y.Z`
  branch, never from `main`; anything native needs a release.
  [0057](../docs/decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md), [0023](../docs/decisions/0023-ota-runtime-is-the-native-fingerprint.md);
  procedure: `docs/operations/mobile-release.md`. Guards: `src/otaPublish.test.ts`,
  `src/productionUpdate.test.ts`, `src/otaPublishCli.test.ts`, `src/otaHotfix.test.ts`, `src/updateChannel.test.ts`,
  `src/dailyUpdateCheck.test.ts` (the once-a-day check).
- **A build's update channel is its `eas.json` profile's
  `LOGJAM_UPDATE_CHANNEL`,** written by `plugins/withUpdateChannel.js`, never
  an `updates.requestHeaders` in the config: the config is part of the
  fingerprint, which is the runtime version. Guard: `src/updateChannel.test.ts`.
