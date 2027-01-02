# Releasing Logjam GPS

Logjam Web and the API deploy on every merge to `main`. Logjam GPS does not:
a build stays on a phone until its owner updates it, possibly months later
and after a trip without signal, so a release is a deliberate act. This page
is how a build gets from `main` to phones, and what is checked first.

| Lane | Trigger | What it produces | Reaches |
|---|---|---|---|
| Release | tag `mobile-vX.Y.Z` | Play bundle, EAS `production` profile, channel `production` | Play internal track as a draft; promoted by hand |
| Release candidate | tag `mobile-vX.Y.Z-rc.N` | APK, EAS `preview` profile, channel `preview` | whoever installs the APK; nothing is submitted |
| OTA hotfix | merging a PR labelled `ota-hotfix` (by hand as a fallback) | a signed JavaScript update in our own bucket, from `release/mobile-vX.Y.Z` | builds of X.Y.Z, from 0.1.1 on, that read the `preview` and `production` channels |

Both tags run `.github/workflows/deploy-mobile.yml`. It refuses a tag that
does not name `mobile/package.json`'s version, has no section in
`CHANGELOG.md`, or points at a commit on neither `main` nor a
`release/mobile-vX.Y.Z` branch, then starts the EAS build and does not wait
for it. Follow the build on expo.dev.

Only the maintainer creates `mobile-v*` tags. A build's release date, which
decides how long the API must keep supporting it
([0022](../decisions/0022-mobile-builds-supported-three-months.md)), is the
date of its release tag.

## One-time setup

Needed before the first release tag.

1. **GitHub settings:** `infra/terraform/envs/github` declares the
   `mobile-release` Environment (deployable from `mobile-v*` tags only) and
   two rulesets that let only repository admins create, move or delete
   `mobile-v*` tags and `release/mobile-v*` branches, except that the deploy
   key held in the `mobile-ota` Environment may also push those branches for
   an OTA hotfix (step 7). A tag push is a release, and the workflow accepts a
   tag on those branches, so these are the permissions that matter.
2. **`EXPO_TOKEN`**, the Environment's one secret, set by hand (Settings →
   Environments → `mobile-release`): a robot-user access token from expo.dev
   for the `logjamnsw` account, with access to the `logjam-mobile` project.
   Only builds and submissions use it: OTA updates no longer touch Expo.
3. **Play Console app** for `earth.logjam.gps`. Google accepts the first
   bundle of a new app only by hand upload, so the first release tag's
   automatic submission fails. Download that build's `.aab` from its EAS build
   page and upload it to the internal testing track yourself. Later releases
   submit on their own.
4. **Google Play service account** (Google Cloud → IAM → service account,
   JSON key; Play Console → Users and permissions → invite it with release
   permissions for this app). Upload the key to EAS, not GitHub:
   `eas credentials --platform android` → Google Service Account. EAS uses it
   for `--auto-submit`.
5. **EAS environments `preview` and `production`** carry the same variables
   (`EXPO_PUBLIC_OIDC_ISSUER`, `EXPO_PUBLIC_OIDC_CLIENT_ID`,
   `EXPO_PUBLIC_SENTRY_DSN`, `GOOGLE_SERVICES_JSON`), and should carry the
   same values: both profiles talk to the production stack
   (`mobile/eas.json`). `mobile/scripts/check-eas-env.sh` refuses a store build
   when either OIDC variable is missing. Each profile's `env` also names the
   update channel its phones read (`LOGJAM_UPDATE_CHANNEL`:
   `mobile/plugins/withUpdateChannel.js` writes it into the build, and a build
   on EAS without it fails). The
   `GOOGLE_SERVICES_JSON` file comes from a Firebase Android app registered
   for `earth.logjam.gps`: the Gradle plugin fails a build whose file has no
   client for the application id.
6. **Production access.** The Play developer account is a personal one, so
   Google allows production releases only after a closed test with at least
   12 testers opted in for 14 continuous days, followed by an application in
   Play Console. Until then a release goes no further than internal or closed
   testing. Check Play Console's current wording before starting the clock.

7. **The OTA hotfix lane** (before the first labelled PR merges). Updates go
   to our own bucket and API, not to Expo
   ([0057](../decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md)),
   so no Expo token is involved. The publisher needs these, and refuses
   without them:
   - **Repository variables** (Settings → Secrets and variables → Actions →
     Variables), which Terraform sets (`infra/terraform/envs/github`):
     `OTA_BUCKET`, `OTA_AWS_ROLE_ARN` (the role the `mobile-ota` Environment
     assumes by OIDC), `OTA_ASSET_BASE_URL` (`https://api.logjam.earth/ota/assets`,
     where phones fetch files), `EXPO_PUBLIC_OIDC_ISSUER` and
     `EXPO_PUBLIC_OIDC_CLIENT_ID` (the sign-in values the bundle bakes in).
   - **Secrets of the `mobile-ota` Environment** (Settings → Environments;
     Terraform declares it deployable from `main` only), all set by hand:
     - `OTA_PRIVATE_KEY`: the contents of `mobile/keys/private-key.pem`,
       the key whose certificate is `mobile/certs/certificate.pem`;
     - `EXPO_PUBLIC_SENTRY_DSN`: the same value as the EAS `production`
       environment's, which EAS keeps marked sensitive (a secret, not a
       variable, because variables show in this public repo's Actions logs);
     - `RELEASE_BRANCH_DEPLOY_KEY`: the private half of a new SSH key
       (`ssh-keygen -t ed25519 -N '' -C ota-hotfix -f ota-deploy-key`). Add
       the public half under Settings → Deploy keys, with write access. The
       `mobile-release-branches` ruleset lets deploy keys push
       `release/mobile-v*`, so this must stay the repository's only deploy
       key with write access. Delete the local files once both are set;
     - `SENTRY_AUTH_TOKEN`: step 9.
   - Every other `EXPO_PUBLIC_*` the bundle embeds (the API, web and topo
     URLs, the auth mode) comes from the `env` of `mobile/eas.json`'s profile,
     `production` for the hotfix lane and `preview` for `ota-preview`, so an
     update matches the build it updates. The publisher drops any other
     `EXPO_PUBLIC_*` from the runner and ignores `mobile/.env`.

   Delete any `EXPO_TOKEN` secret in `mobile-ota`: nothing there uses it.
8. **Account deletion URL:** in the Play Console Data safety form, enter
   `https://logjam.earth/delete-account.html` (`frontend/public/delete-account.html`).
9. **`SENTRY_AUTH_TOKEN`, so a crash report from a release is readable.** Every
   `preview` and `production` build uploads its JavaScript sourcemaps and
   native debug symbols to Sentry (organisation `logjam-qb`, project
   `react-native`, set in `mobile/app.json`), and an OTA hotfix uploads its
   sourcemaps. Both need one token; without it the EAS build fails and the
   hotfix stops before it is promoted. In Sentry, Settings → Developer
   Settings → Organization Tokens → create one. Its permissions aren't
   customizable and cover uploads from CI, so there is no scope to pick. Set
   it in two places:
   - EAS, in the `preview` and `production` environments, as a secret:
     `eas env:set --name SENTRY_AUTH_TOKEN --value <token> --environment preview --environment production --visibility secret`;
   - GitHub, as the `SENTRY_AUTH_TOKEN` secret of the `mobile-ota`
     Environment (listed in step 7).

   To check a release's symbols arrived, open Sentry → project `react-native`
   → Settings → Debug Files (native symbols) and → Source Maps (JavaScript):
   the build's entries are there, and its first crash shows source file names
   and line numbers, not `anonymous@1:482913`. A local build
   (`mobile/scripts/build-local-apk.sh`) and the dev builds upload nothing:
   they set `SENTRY_DISABLE_AUTO_UPLOAD=true`.

Submissions go to the internal track as a **draft**
(`submit.production.android` in `mobile/eas.json`): a draft is accepted even
while the Play app itself is still a draft, and it means nothing reaches a
tester until you roll it out.

## When to release

There is no fixed schedule.

- **Urgently,** for a serious bug an [OTA hotfix](#ota-hotfixes) can't fix.
- **Otherwise,** when what has merged since the last tag is worth it to the
  people using Logjam GPS: something new they'd want, or a handful of fixes.
- **Always before** unreleased work drifts so far that hotfixes stop applying
  cleanly to the release branch.

Prefer early in the week, so Google's review is done and problems show before
a weekend trip. Don't release while a feature is half merged or a known
data-loss bug is open.

## Versions

- A **patch** release holds fixes only.
- A **minor** release has anything new, changed or removed that users would
  notice.
- An OTA hotfix never changes the version.
- **1.0.0** is the maintainer's call. It is not tied to the first public
  release.

A release is not declared public in advance. Any release that has held up in
closed testing can be promoted to production as the same build, whatever its
number: a new number means a new, untested build.

## Changelog

Write it in the release PR, from the titles of the PRs merged since the last
tag. PRs don't edit it one by one, which would conflict.

- Say what a Logjam GPS user would notice, one plain sentence each, under
  `Added`, `Changed`, `Fixed` and `Removed`. Include what already went out by
  OTA.
- Leave out Logjam Web, the API, refactors, tests and dependencies.
- Put first anything people must do, such as updating saved areas before a
  trip.
- The Play release notes are the top three to five items, within Google's 500
  characters.

## Cutting a release

1. **Release PR** from a branch off `origin/main`:
   - `cd mobile && npm version X.Y.Z --no-git-tag-version` (updates
     `package.json` and `package-lock.json`; `package.json` is the one
     declaration of the version, guarded by `src/versionAgreement.test.ts`).
   - In `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD`
     and start a new empty `## [Unreleased]` above it. Write the new section
     as in [Changelog](#changelog).

   Pick the version as in [Versions](#versions). The required `expo-doctor`
   check runs on this PR, and only on a PR that changes the version: if Expo
   has published a patch release since the last one, run
   `cd mobile && npx expo install --fix` and commit the result here. Merge it.
2. **Qualify** the merge commit ([below](#release-qualification)).
3. **Optional release candidate:** `git tag mobile-vX.Y.Z-rc.1 <sha>` and
   `git push origin mobile-vX.Y.Z-rc.1`. The APK installs over a `preview`
   build, not over a Play build (their signing keys differ). If it shows a
   problem, fix on `main`, and the next candidate is `-rc.2` on the new
   commit.
4. **Tag the release** on the same commit:
   `git tag -a mobile-vX.Y.Z <sha> -m "Qualified: Maestro 4/4 on <emulator|phone>"`
   and `git push origin mobile-vX.Y.Z`.
5. **Roll out on internal testing:** when EAS has submitted, Play Console →
   Testing → Internal testing → the draft release → review and roll out.
6. **Smoke-test the Play build** (required): on a real Android phone, install
   it from Play, over the previous release when there is one. It launches,
   you can sign in, and the first sync finishes. This is the only check that
   runs the store binary itself; Maestro runs the dev client.
7. **Promote** in Play Console: to the closed testing track while production
   access is pending, to production at 100% after. Both go through Google's
   review. Staged rollout is not used while the user base is small: a 10%
   slice of a few users is nobody.

A binary cannot be taken back off phones. A bad release is fixed forward: the
next release, or an [OTA hotfix](#ota-hotfixes) if the fix meets its rules.

## Release qualification

A release is **qualified** when the four Maestro flows below (in `mobile/e2e/`) pass in
one session, on the dev variant's dev client built from the commit to be tagged (rebuild it
if native code changed since the installed one), on an Android emulator or a
real Android phone, against the local stack. Setup, and what each flow
needs: [`mobile/e2e/README.md`](../../mobile/e2e/README.md).

| Flow | Auth mode (`EXPO_PUBLIC_AUTH_MODE` in `mobile/.env`) | Covers |
|---|---|---|
| `browse.yaml` | `fake` | the signed-in shell: tabs, place list from the API, place detail, inbox, account |
| `map.yaml` | `fake` | map tab, layers picker, the vector basemap and its attribution, locate-me |
| `guest.yaml` | `oidc`, after `adb shell pm clear earth.logjam.gps.dev` and granting location (`mobile/e2e/README.md`) | the entry chooser, a guest's local place, account features shown disabled |
| `signin.yaml` | `oidc`, with the test Cognito user, run as `e2e/signin.sh` | real password sign-in on the landing screen to the shell |

A flow that fails is not retried until it passes: find out why. A flow broken
by an intended UI change is fixed in a PR to `main`, and the release waits
for it. Record the result in the release tag's message (step 4).

Qualification never runs in CI: Maestro needs an Android emulator, and
GitHub-hosted runners have no reliable hardware acceleration for one.

## OTA hotfixes

The exception, not a release path. A fix goes out this way only when all of
these hold, and then it normally always does, unless there is a stated reason
not to:

- it fixes something broken now in the released build: a crash, lost data,
  sign-in, sync, or a main feature that doesn't work. Never a feature, polish
  or wording;
- it can't wait for the next release;
- it is small and JavaScript only;
- it doesn't change the schema of the phone's local database: after a
  rollback, old code would open the newer database.

Everything else waits for a release. The design is recorded in
[0023](../decisions/0023-ota-runtime-is-the-native-fingerprint.md) and
[0057](../decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md).

**How an update reaches a phone.** `mobile/scripts/ota-publish.js` bundles
the JavaScript, signs a manifest with the key in `mobile-ota`, and writes it
and its files to the OTA bucket. At most once a day, about a minute after the app starts,
a phone asks `https://api.logjam.earth/ota/manifest` for its runtime version
and channel, checks the signature against `mobile/certs/certificate.pem`, and
downloads the files from `https://api.logjam.earth/ota/assets/` (the base URL
is the `OTA_ASSET_BASE_URL` repository variable). Only builds with the new `updates.url`
ask, which is every build from 0.1.1: **0.1.0 points at Expo and never gets an
update.** Until `mobile-v0.1.1` is tagged, `ota-plan` refuses a labelled PR for that reason. A build reads one channel: `preview` for a release candidate,
`production` for a Play build.

A hotfix goes to the newest release, X.Y.Z (the newest `mobile-vX.Y.Z` tag),
from `release/mobile-vX.Y.Z`: a branch cut from that tag that holds only
hotfixes. Never publish from `main`: it carries everything merged since the
release, and may need API routes or native code the build lacks. The version
stays X.Y.Z: the update must match the build.

1. **Fix on `main` by PR,** and add the `ota-hotfix` label. The PR must not
   also change `api/`, which deploys on the same merge: land an API change
   first, in its own PR.
2. **Read the `ota-plan` check and its comment.** It applies the PR's diff to
   `release/mobile-vX.Y.Z` (or the tag, before the first hotfix), refuses a
   conflict, a change to the native fingerprint or a change to the phone's
   database schema (it doesn't see a changed format of what is stored in a
   column, a preference or a file: check that yourself), and runs Logjam GPS's
   lint, typecheck, unit tests and the emulator smoke on the result
   (`.github/workflows/ota-plan.yml`, `mobile/scripts/ota-hotfix.js`). It
   runs again on each push, and each change of labels, while the label is on,
   and it is a required check: a red, running or cancelled plan stops the
   merge. Re-run a cancelled or timed-out one from its run's page. To merge
   without publishing, take the label off. The plan must finish on the head that merges, so every update
   from `main` restarts it: land a hotfix when `main` is quiet for the hour
   it takes, and wait a few seconds after adding the label before merging,
   until the new run shows on the PR. The comment says which
   version and runtime the merge would publish to, or why it can't. The smoke
   runs the release's own `mobile/scripts/emulator-smoke.sh` and
   `.github/actions/build-dev-apk` under today's `mobile-emulator.yml`: if
   those have drifted apart since the tag, the smoke fails and the hotfix goes
   by hand.
3. **Merge it yourself,** keeping the `(#N)` GitHub puts at the end of the
   squash commit's title: the workflow finds the PR by it, and without it
   publishes nothing. `.github/workflows/ota-hotfix.yml` publishes only
   when the repository owner merged (and started the run) and `ota-plan`
   passed on the PR's head. It
   cherry-picks the squash commit onto `release/mobile-vX.Y.Z`, publishes it
   to `preview`, uploads its sourcemaps to Sentry, promotes that update to
   `production` (only from that branch, descending from the tag), then pushes
   the branch.
   It comments on the PR with the update id and the runtime version, or with
   what failed: if the upload or the promotion fails, the update is on
   `preview` only. If the comment says the
   branch was not pushed, push it by hand (By hand, step 1, with the
   cherry-pick) before anything else merges with the label: the next hotfix
   is planned on the branch as it is on GitHub, so it would lack this fix and
   take it back off phones. A hotfix merged while another publishes waits;
   a third one merged meanwhile cancels the waiting one, which comments so:
   re-run it.
4. **Watch Sentry** for the next launches. To undo, run
   `gh workflow run ota-rollback.yml -f runtime=<runtime> -f to=embedded`
   (Actions → ota-rollback; the runtime is in the hotfix's comment). Phones
   then run the JavaScript embedded in their build. To go back to an earlier
   update instead, give its id as `to`: it is republished under a new id and
   time, since a phone never moves back to an update older than the one it
   runs. Promoting refuses to overwrite a production pointer that is a
   rollback made after the update, or a newer update: a rollback that ran while a
   hotfix was publishing is not undone by it, and the hotfix comment says the
   update is on `preview` only. Add `--force` (by hand only) to promote anyway,
   when you mean the older update to win, such as publishing again over a
   rollback you now want undone. Earlier updates are the `manifests/<id>.json` objects in the OTA
   bucket (`aws s3 ls s3://<bucket>/manifests/`). `-f channel=` takes
   another channel than `production`.
5. **Delete `release/mobile-vX.Y.Z`** once the next release is out. Until
   then a second hotfix for the same build starts from it.

A phone checks for an update about a minute after it starts, when the last
successful check is 24 hours old or more, on any network
(`mobile/src/dailyUpdateCheck.ts`; a guest checks too, since the request
carries no account or logbook data, and a build with no channel, such as a local one, does
not), and
downloads what it finds without applying it: the update runs from the next
cold start (`fallbackToCacheTimeout: 0`). So a fix reaches a phone within a
day of being published, and takes effect on the launch after that. The
build's own launch check is off (`updates.checkAutomatically` is
`ON_ERROR_RECOVERY` in `mobile/app.json`): a launch never waits on the
update server, and the one automatic check left is expo-updates' crash
recovery, which looks for a fix when a new update fails at launch and falls
back to the previous or the embedded bundle if none comes. A phone with no
signal, or an endpoint that is down, only skips the check, and tries again at
the next launch: it runs its last good bundle.

### Drill on `preview`

Before the first hotfix, and after any change to this lane, prove publish and
rollback end to end on a spare phone, with nothing on `production`:

1. **Install a build that reads `preview`** and has the lane's URL: a
   release candidate of a release that has it (tag `mobile-vX.Y.Z-rc.N`, the
   `preview` profile), or a local one from the commit you will publish:
   `LOGJAM_UPDATE_CHANNEL=preview mobile/scripts/build-local-apk.sh` (its
   header has the rest). Open it once, so it has run its embedded bundle.
2. **Publish a change you can see** (a changed string will do) to `preview`:
   Actions → ota-preview → Run workflow, with the ref, or
   `gh workflow run ota-preview.yml -f ref=<branch>`. The workflow is
   the owner's alone, and publishes to no other channel. The job summary
   prints the update id and the runtime version.
3. **Make the check due, then cold start the app twice.** The phone checks
   once a day and step 1 just did, so clear its storage (Settings → Apps →
   Logjam → Storage → Clear data; the app asks you to sign in again) and open
   it, wait a minute, and force-stop it. Open it again: the change shows.
4. **Roll back:** `gh workflow run ota-rollback.yml -f channel=preview -f runtime=<runtime> -f to=embedded`.
   Don't clear storage this time: that deletes the downloaded update too, so
   the original would come back even if the rollback failed. Make the check
   due by turning off automatic date and time and setting the phone a day
   ahead, then cold start twice as in step 3: the original returns. Turn
   automatic date and time back on.

The runtime version has to equal the build's, which means the same
native inputs ([Runtime versions](#runtime-versions)); a local build and a
release candidate of another commit usually differ.

### By hand

When CI can't publish (GitHub Actions is down, a secret has lapsed, or the
fix is for a release older than the newest), the same steps from the
maintainer's machine, after the fix has merged to `main`:

1. **Branch from the build's tag**, or check out `release/mobile-vX.Y.Z` if a
   hotfix already made it, and cherry-pick the fix (one commit, as PRs are
   squash-merged):

   ```sh
   git switch -c release/mobile-vX.Y.Z mobile-vX.Y.Z
   git cherry-pick -x <fix sha>
   git push origin release/mobile-vX.Y.Z
   ```

2. **Prepare the checkout:** `npm ci` in `shared/` (then `npm run build`)
   and `mobile/`. Export what the script reads, in the shell:
   `OTA_BUCKET` (the bucket's name, `terraform output s3_bucket_ota` in
   `infra/terraform/envs/prod`), `OTA_ASSET_BASE_URL`,
   `OTA_PRIVATE_KEY="$(cat keys/private-key.pem)"`
   (restore `mobile/keys/private-key.pem` from its backup), the three
   `EXPO_PUBLIC_*` values of step 7 above, and AWS credentials that can write
   the bucket (your own: the publish role trusts the `mobile-ota` Environment
   only).
3. **Check the runtime version** matches the build's:

   ```sh
   cd mobile
   npx expo-updates runtimeversion:resolve --platform android | node -p 'JSON.parse(require("fs").readFileSync(0)).runtimeVersion'
   eas build:list --platform android --limit 10 --json --non-interactive |
     node -p 'JSON.parse(require("fs").readFileSync(0)).map(b => `${b.appVersion} ${b.buildProfile} ${b.runtimeVersion}`).join("\n")'
   ```

   If they differ, stop. Either the checkout differs (another commit, or
   `node_modules` out of step with the lockfile) or the fix changed something native (a dependency,
   a plugin, `patches/`, `eas.json`, npm scripts), and it needs a release, not
   an update. Published anyway, it would reach no phone and say nothing. The
   script cannot make this check (it holds no Expo token); promoting to
   `production` does refuse a branch other than `release/mobile-vX.Y.Z` or one
   that does not descend from the tag.
4. **Publish to `preview` and check it** on a release candidate of X.Y.Z, if
   one exists and has the same runtime version:
   `node scripts/ota-publish.js publish --channel preview --profile production --message "<what it fixes>"`.
   It prints the update id. The bundle uses `mobile/eas.json`'s production
   `env` and the sign-in and Sentry values from the shell, not `mobile/.env`,
   which points at the local stack. Then upload its sourcemaps from the same
   checkout, which the publish left in `dist/`:
   `SENTRY_AUTH_TOKEN=<token> npx sentry-expo-upload-sourcemaps dist`.
5. **Promote the same update to `production`:**
   `node scripts/ota-publish.js promote --from preview --to production --update <id>`.
   There is no direct publish to `production`. It refuses a production pointer
   that is a rollback made after the update, or a newer update, unless you add
   `--force`: use that only when you want this update to win over it.
6. **Undo** with `node scripts/ota-publish.js rollback --channel production --runtime <runtime> --embedded`
   (or `--to <earlier update id>`).

## Backports

When a released build needs a fix that can't be an [OTA hotfix](#ota-hotfixes)
(such as a native or database schema change), and `main` holds work that
should not ship yet: branch `release/mobile-vX.Y.Z` from the tag as in
[OTA hotfixes, By hand](#by-hand), step 1, cherry-pick, bump to X.Y.(Z+1) and
add its `CHANGELOG.md` section on the branch (and the same section on `main`),
then tag `mobile-vX.Y.(Z+1)` on the branch and release as usual. The bump is an
admin push, not a PR, so the required `expo-doctor` check does not run on it:
the branch keeps the pins of the build it came from. Delete the branch once
the release is published. If `main` has nothing unready, release from
`main` instead: no branch.

## Runtime versions

An OTA update reaches only builds with the same runtime version, which is the
native fingerprint (`runtimeVersion.policy: "fingerprint"`, guarded by
`mobile/src/runtimeVersion.test.ts`). It changes, splitting the runtime, when
any of these change in `mobile/`:

- a dependency with native code (anything autolinked), React Native, or the
  Expo SDK;
- `app.json` or `app.config.ts`, including `version`: every release has its
  own runtime;
- a config plugin (`plugins/`, or one a dependency ships), a local module
  (`modules/*/android`), or `patches/`;
- `eas.json`, `.gitignore`, the npm `scripts` in `package.json`, the app icons.

`google-services.json` is left out of the hash (`mobile/.fingerprintignore`),
so its contents, or its absence, do not change the runtime version.

It does not change for a change to Logjam GPS's own JavaScript or TypeScript,
`shared/`, or assets the bundle imports: that is what an update can carry.
