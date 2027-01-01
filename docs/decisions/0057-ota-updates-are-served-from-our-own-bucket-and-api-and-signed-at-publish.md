# 0057. OTA updates are served from our own bucket and API and signed at publish time

- **Date:** 2026-12-20
- **Status:** Accepted
- **Supersedes:** [0046](0046-ota-hotfixes-publish-from-ci-on-a-labelled-merge.md)

## Context

[0046](0046-ota-hotfixes-publish-from-ci-on-a-labelled-merge.md) has an
`ota-hotfix` merge publish an update to EAS Update, signed with the key in
`mobile-ota`. The first such run (`ota-hotfix.yml`, run 50610343073,
2026-12-20) failed at "Publish to preview": EAS Update refuses a code-signed
update without the EAS Production plan, $200 a month.
[0009](0009-signed-ota-updates.md) and
[0023](0023-ota-runtime-is-the-native-fingerprint.md) stand on signing, and
the 0.1.0 build on Play (`mobile/certs/certificate.pem` inside it) accepts
only signed updates. So the choice was to pay, to give up signing, or to
serve updates ourselves. The expo-updates protocol is open
(<https://docs.expo.dev/technical-specs/expo-updates-1/>), and the client
checks the signature, not the server.

0.1.0 points at `u.expo.dev` and never gets an update this way; the first
build that can is the next `mobile-v*` tag.

Everything 0046 decided about who may publish, and when, still holds and is
restated below. What changes is where an update is published to, how phones
fetch it, and that the signing key is used by our own publish step rather than
by `eas update`.

## Decision

1. **Phones fetch updates from Logjam, not from Expo.** The build's
   `updates.url` is `https://api.logjam.earth/ota/manifest`. That API route is
   unauthenticated and serves no user data. It reads the request headers
   `expo-protocol-version` (1), `expo-platform`, `expo-runtime-version` and
   `expo-channel-name`, refuses a value outside an allow-list of characters
   before building a key, and reads
   `channels/<channel>/<runtimeVersion>/<platform>.json` from the OTA bucket.
   No such object is a `204` (protocol 1's "no update"); otherwise it answers
   `multipart/mixed` with the stored bytes verbatim and the stored signature.
   **The server never signs and never holds a key.** The assets (the JS bundle
   and everything it loads) are fetched from
   `https://api.logjam.earth/ota/assets/<sha256><ext>`. Guards: in
   `api/src/__tests__/ota.test.ts`, "answers 204 with the protocol header when
   no pointer exists", "serves the stored body byte for byte with its
   signature", "names the part a directive when the pointer is one", "refuses
   %s with a 400" and "accepts %s (no pointer, so 204)"; in
   `api/src/routes/ota.unit.test.ts`, "answers 204 for a missing key only",
   "answers 502 for %s without the key in the response or the log" and "never
   logs the stored text of a pointer %s"; and `api/src/routes/routeAuth.unit.test.ts`
   for the route being open by a listed reason.
2. **One private S3 bucket holds all of it** (`infra/terraform/envs/prod/ota.tf`), in three
   prefixes: `ota/assets/<sha256><ext>` (content-addressed, immutable), `manifests/<updateId>.json`
   (every published update, for promotion and rollback) and `channels/...`
   (the pointer the route serves). The bucket is versioned, blocks public
   access, and never expires a current object, so a channel pointer cannot
   lapse and take an update off every phone. Three grants, each the least
   that works: an ordered `/ota/assets/*` behaviour on the `api`
   distribution reads `ota/assets/*` only, so the public sees nothing but the
   immutable assets (every other path still goes to the brain, and the
   default behaviour is untouched); the `mobile-ota` Environment's role
   (`logjam-ota-publish`, trusting that Environment's `sub` alone) reads and
   writes `ota/assets/*`, `manifests/*` and `channels/*` and deletes nothing;
   the brain's instance role reads `channels/*` only. **The assets ride the
   `api` distribution, not `web`,** because each CloudFront flat-rate plan's
   allowance is per distribution (the Free plan's is 1 M requests and 100 GB
   a month, about 100 KB a request): the API is many tiny responses and OTA
   files are few large ones, so they share one plan without either using it
   up, and a release's downloads cannot spend what Logjam Web and the
   basemap tiles share. Guards:
   `ota_bucket_is_versioned_private_and_never_expires_current_objects`,
   `ota_is_private_and_cloudfront_reads_only_ota`,
   `ota_role_trusts_only_mobile_ota_and_writes_only_ota_keys` and
   `brain_role_has_only_its_grants` in
   `infra/terraform/envs/prod/tests/guards.tftest.hcl`;
   `ota_variables_name_the_prod_bucket_and_role` in
   `infra/terraform/envs/github/tests/guards.tftest.hcl`, which also holds the
   asset base URL equal to the api distribution's alias and OTA path and the
   sign-in values a bundle embeds equal to the ones prod's API checks.
3. **OTA updates are code-signed, every one when it is published, and the
   private key is never in this repo.** The publish step signs the exact
   manifest (or rollback directive) JSON with RSA-SHA256 and stores the
   signature beside it. `mobile/certs/certificate.pem` is committed and
   embedded in every build ([0009](0009-signed-ota-updates.md) chose signing
   and 0.1.0 refuses an unsigned update). The key is `OTA_PRIVATE_KEY` in the
   `mobile-ota` GitHub Environment, which admits workflows on `main` only,
   and a backup kept with the keystore. An attacker therefore needs both
   write access to the bucket and the signing key to put code on a phone; a
   stolen Expo account or token is no longer a route, since Expo leaves the
   update path and no `EXPO_TOKEN` is needed to publish. Guard for where the
   key can be read: the `ota_updates_are_signed_on_main_only` run in
   `infra/terraform/envs/github/tests/guards.tftest.hcl`. Guards for the signing
   itself: in `mobile/src/otaPublish.test.ts`, "signs the exact body,
   verifiable with the public key", "uploads nothing when the key does not
   match the certificate", "checks against the committed certificate" and the
   directive and rollback tests; in `mobile/src/otaHotfix.test.ts`, "gives the
   signing key to the publishing step alone"; and in
   `mobile/src/otaPublishCli.test.ts`, "gives no child process the signing
   key, and only `aws` the AWS session" (the key leaves `process.env` at the
   top of the script's `main`, so the checked-out tree's own code, which
   `expo export`, `expo config` and the fingerprint run, does not inherit it;
   that tree is trusted as a merge to `main` is, as rule 5 says).
4. **A hotfix is a PR to `main` labelled `ota-hotfix`.** The label is the
   decision that the fix is worth one.
   - **`ota-plan.yml` holds no secrets.** It applies the PR's diff to
     `release/mobile-vX.Y.Z` of the newest release tag (the tag itself when
     the branch doesn't exist yet) and refuses, in
     `mobile/scripts/ota-hotfix.js`, when there is no release tag, the PR also
     changes `api/` (which deploys on the same merge), it changes nothing
     under `mobile/` or `shared/`, it conflicts or is already there, or the
     native fingerprint ([0023](0023-ota-runtime-is-the-native-fingerprint.md))
     moves. It then runs Logjam GPS's lint, typecheck, unit tests and the
     emulator smoke on the patched tree.
   - **`ota-plan` is a required check.** A labelled PR whose plan is red,
     cancelled or still running cannot merge, so a PR cannot reach `main`
     under the label with nothing published; taking the label off turns the
     check to skipped, which passes. Two things make that true: the plan runs
     on every event while the label is on, a change of labels included, so a
     skipped run means only that the label is off; and the `ota-plan` job
     starts with its run and waits for the result, since a job that waits
     through `needs` has no check until the others finish and the ruleset
     would read an older run's meanwhile.
   - **The merge publishes, from `main`.** `ota-hotfix.yml` acts only when
     the repository owner both merged the PR and started the run (a re-run by
     anyone else is refused), and the `ota-plan` run GitHub Actions started
     last on the PR's head, skipped runs aside, finished and passed: one still
     running refuses. It re-runs the plan's refusals on the release branch as
     it is then, cherry-picks the squash commit, publishes it to `preview`,
     uploads the update's sourcemaps to Sentry
     ([0004](0004-mobile-sentry-and-scrubber.md): a crash in an OTA update is
     unreadable without its map; a failed upload stops the run with the update
     still on `preview`, so none reaches `production` without its maps),
     promotes it to `production` and pushes the branch. The publish step
     writes the assets, `manifests/<id>.json` and the `preview` channel
     pointer to the OTA bucket; promoting copies a stored manifest to the
     `production` pointer, after the production check of 0023
     (`mobile/scripts/check-production-update.js`: only
     `release/mobile-v<version>`, descended from its tag; the runtime version
     is not compared with a store build, see 0023's update) (updated
     2026-12-21); `ota-rollback.yml` undoes an update, for the owner alone,
     by writing a signed `rollBackToEmbedded` directive or by republishing an
     earlier stored update under a new id and time (a phone never moves back
     to an older one) (updated 2026-12-21).
   - Guards: the gate tests in `mobile/src/otaHotfix.test.ts`, which also
     check both workflows call `ota-hotfix.js gate` first;
     `mobile/src/productionUpdate.test.ts` for the production check, and
     `mobile/src/otaPublishCli.test.ts` ("promote to production") for its
     wiring into `promote`;
     `mobile/src/sentryUpload.test.ts`, which holds the upload's place
     between the two steps; the `main_admits_only_green_squashed_prs` run in
     `infra/terraform/envs/github/tests/guards.tftest.hcl` and
     `infra/scripts/check-required-checks.py` (the check reports on every
     pull request) for the required check. What the publish, promote and
     rollback steps write: `mobile/src/otaPublish.test.ts`, "uploads the
     assets, then the manifest, then the pointer", "stores assets as immutable
     with their type, and manifests and pointers uncached", "calls only
     head-object, put-object and a cp read, and needs the asset base" (the
     role's grants) and the rollback and key tests; the bundle's environment:
     "refuses to bundle without the sign-in and Sentry values", "gives the
     export only the profile's and the Environment's EXPO_PUBLIC values" and
     "takes the API and web URLs from eas.json's preview profile"; and, in
     `otaHotfix.test.ts`, "gives each publishing step the asset URL, and the
     hotfix the production profile". Asset URLs: "describes each asset as
     expo-updates protocol 1 expects", "joins the asset base and key with
     exactly one slash" and "refuses an asset base that is missing or not the
     https ota/assets path".
5. **The `preview` channel has a manual lane:** an owner-only
   `workflow_dispatch` publishes a given ref to `preview` and nowhere else,
   which is how the rollback drill (`docs/operations/mobile-release.md`) runs
   before a hotfix is ever needed. `production` is reached only through
   rule 4. That is a promise of the workflow's file, not of what it runs: the
   job runs the named ref's own `scripts/ota-publish.js` with the signing key
   and the bucket role, which can write any channel. It holds because only the
   owner can start it, and the `mobile-ota` Environment admits `main` only:
   the owner's trust is the same as publishing by hand. Guard:
   `mobile/src/otaHotfix.test.ts`, "runs the gate before every publish and
   rollback", which also checks the workflow publishes `--channel preview` and
   names neither `production` nor `promote`.
6. **Only admins and the deploy key in `mobile-ota` may push
   `release/mobile-v*`.** Guard: the `releases_stay_the_maintainers` run in
   `infra/terraform/envs/github/tests/guards.tftest.hcl`.

- **Update 2026-12-21: a phone looks for an update once a day, not at
  launch.** `updates.checkAutomatically` is `ON_ERROR_RECOVERY` in
  `mobile/app.json`, so a launch never waits on the update server, and
  `mobile/src/dailyUpdateCheck.ts` asks about a minute after the app starts
  when the last completed check is 24 hours old or more, downloads what it
  finds (an update, or a rollback to the embedded bundle) and never reloads:
  it applies on the next cold start. `ON_ERROR_RECOVERY` and not `NEVER`
  because expo-updates' crash recovery then still fetches a replacement when a
  new update fails at launch, where `NEVER` falls straight back to the
  embedded or previous bundle. A guest checks too, and a build with no channel
  does not. Guards: `mobile/src/dailyUpdateCheck.test.ts` and
  `mobile/src/updateChannel.test.ts` ("puts the %s channel in the build's
  manifest, and the endpoint's URL"). Everything else above stands.
- **Update 2026-12-21: two more refusals in the hotfix lane.** `ota-plan`
  also refuses when the newest release's tree has no
  `mobile/scripts/ota-publish.js` (0.1.0: hotfixes start from 0.1.1), and
  `promote` refuses, unless `--force`, when the pointer it would overwrite is
  a rollback no older than the update or a manifest created after it, so a
  rollback that ran beside a hotfix is not undone by it. Rule 4 stands
  otherwise. Guards: `mobile/src/otaHotfix.test.ts`, "refuses while the
  newest release has no publisher (0.1.0)", and `mobile/src/otaPublish.test.ts`,
  "refuses to overwrite a newer update or a rollback, unless forced".
- **Update 2027-01-01: the hotfix lane refuses a database schema change.**
  After a rollback, old code would open the newer database. `ota-plan`, and
  the publish that re-runs it, compare the release tree with and without the
  fix: any change to `mobile/src/sync/mirrorSchema.ts` or
  `mobile/src/offline/schema.ts`, or to a schema statement or schema version
  line elsewhere in `mobile/`. It does not see a changed format of what is stored. Guards:
  `mobile/src/otaHotfix.test.ts`, "refuses a change to the phone's database
  schema" and "sees the schema each database declares". Everything else above
  stands.

## Consequences

- **Positive:** hotfixes ship with signing, for the cost of an S3 bucket.
  Expo's servers and tokens leave the update path. The hotfix runs the same
  steps every time on a clean runner, and the human decision (the label) and
  check (review of the PR, and `ota-plan`) happen before the merge. The
  signature, not the server, is what a phone trusts, so a compromised API or
  CloudFront alone cannot run code on a phone.
- **Negative:** we now run an update server: every build that has
  `updates.url` set asks the API route about once a day (and expo-updates'
  crash recovery asks it when a new update fails at launch), and a bug or
  outage there skips that day's check (the phone runs its embedded or last
  good bundle) (updated 2026-12-21). Code that runs in `mobile-ota` can sign
  JavaScript every phone of a release runs, and holds the Sentry upload token
  and write access to the bucket, so the role's `sub` must stay main-only.
  That is the trust a merge to `main` already has for prod, but a leaked
  GitHub secret reaches phones, not only servers. A bucket write alone cannot
  run code, but it can withdraw an update or point a channel at an older
  signed one. The one `production` pointer per runtime version can serve an
  old signed update for as long as its key lives. The key has two copies to
  replace on rotation, and rotating needs a new build and reinstall, since the
  certificate is embedded at build time; losing both copies means no OTA at
  all until a build ships a new certificate. EAS Update's rollout, analytics
  and dashboard are gone. The publisher reimplements the manifest the
  expo-updates client expects, so an SDK upgrade must re-check it. The
  automated lane promotes to `production` straight after `preview`, without
  the manual lane's check of the update on a release candidate; the emulator
  smoke runs the dev client against a local stack, not the store build. Every
  push to a labelled PR, and every change to its labels, runs the emulator, up
  to an hour, with a second runner waiting on it, and with branches required
  to be up to date the plan must finish before `main` moves again for the PR
  to merge. The `ota-plan` result is advisory against a PR that edits
  `ota-plan.yml`, since the check runs the PR's own workflow: its lint, tests
  and smoke can be made to pass, though the refusals that matter (the
  fingerprint, `api/`, a conflict) run again at publish from `main`. If the
  push fails after a publish, nothing stops the next hotfix from being
  planned on the branch without the first fix and taking it back off phones;
  the PR comment says to push by hand first.
- **Negative, continued:** the `api` distribution's Free plan now also
  carries OTA downloads. Its allowance is not a hard limit: past it there is
  no overage charge, but delivery may be adjusted, so a sustained OTA overage
  would slow the API's delivery too. The fix then is the Pro plan on `api`
  ($15 a month). The API's per-IP rate rule (300 requests in 5 minutes,
  `infra/terraform/envs/prod/waf.tf`) now also applies to asset downloads, and a plan refuses
  a rule scoped by path, so it cannot be lifted for them: many phones behind
  one carrier address updating at once could be refused for a few minutes,
  and retry. Published asset URLs name `api.logjam.earth`, so moving them
  later means publishing again.
- **Neutral:** 0.1.0 stays on `u.expo.dev` and never receives an update.
  `deploy-mobile.yml` still builds and submits through EAS and keeps its own
  `EXPO_TOKEN` in `mobile-release`. Assets are never deleted, so the bucket
  grows by the changed assets of each update (about a bundle's size).
  GitHub's deploy-key bypass covers every deploy key of the repository, so no
  other deploy key may have write access. The manual lane stays as the
  fallback only in that the publish script can be run by hand with the key.
  Before first use, the rollback drill on `preview`, and 0023's question of
  whether `preview` and `production` builds of one commit share a fingerprint,
  both wait for the first `mobile-v*` tag that carries the new `updates.url`.

## Alternatives considered

- **The EAS Production plan:** $200 a month for signed EAS Updates. It was the
  least work and keeps EAS's dashboard, but the maintainer will not pay it
  for a few hotfixes a year.
- **Unsigned EAS Update:** works on the free plan, but 0.1.0 refuses unsigned
  updates, and any Expo account or token compromise would run code on every
  phone. 0009 chose signing for exactly that.
- **A CloudFront function over static S3 objects, with no API route:** the
  channel pointer is a file, so no code of ours runs per request. But a
  static origin cannot answer `204`, so every release would have to publish a
  signed "no update" object for every runtime version it does not update, or
  phones would see an error on every launch; the API route does it by
  absence.
- **A route on a new Lambda or a second service:** another thing to deploy and
  watch for a read of one small object. The API already runs on the brain, and
  a phone asks it once a day (updated 2026-12-21).
- **A `/ota/*` behaviour on the website's distribution (`web`), or a
  distribution of its own:** the first design was a behaviour on `web`, the
  second a new distribution for `ota.logjam.earth` with its own Free plan, web
  ACL and certificate. `web` is rejected because its allowance would be shared
  by Logjam Web, the basemap tiles and every phone downloading an update; a
  release could degrade the website, or the website an update. A new
  distribution is rejected because the account holds three Free plans, and
  the third is kept for map data; the `api` plan has the room.
- **Serving the assets through the API too:** every launch would pull the
  bundle through the brain, a `t4g` instance; CloudFront with immutable
  content-addressed keys costs the brain nothing.
- **Publish on every merge to `main` that touches `mobile/` or `shared/`:**
  every JavaScript-only merge would reach phones without qualification, the
  fingerprint can't see JavaScript that needs an API route the build's era
  lacks, and `x-logjam-client` would stop telling
  [0022](0022-mobile-builds-supported-three-months.md)'s support window which
  code a phone runs.
- **Publish `main` to the `preview` channel only:** release candidates of
  X.Y.Z share the release's fingerprint, so they would be updated past the
  tagged commit they exist to test, and it would replace hotfixes published to
  `preview` for checking.
- **Leave `ota-plan` advisory,** read only by the publish gate: a labelled PR
  merged with a red or running plan reached `main` and published nothing, and
  the fix then went out by hand.
- **Publish from a run on the release branch,** dispatched by the merge job,
  so the Environment could admit `release/mobile-v*` alone: a dispatched run
  uses the workflow file as it was at the tag, so a fix to the workflow never
  reaches older branches. With only the owner's merges publishing, admitting
  `main` costs nothing.
- **A required-reviewer approval for each publish:** a second human step
  after PR review, which is already the check.
- **GitHub Actions as the bypass actor on `release/mobile-v*`,** with the
  workflow's own token: any collaborator's pull-request workflow can ask for a
  write token, and could then push the branch the next hotfix is built on
  and signed from.
- **The key in `certs/` behind a file-level gitignore exception** (0009): a
  file-level exception in a committed directory is one typo away from
  publishing the key in a public repo.
- **Keep publishing by hand from a laptop** (0009): the manual steps are the
  ones that go wrong under pressure (a `node_modules` out of step with the
  lockfile changes the fingerprint; a dirty tree is bundled). It stays as the
  fallback only in that the publish script can be run by hand with the key.
