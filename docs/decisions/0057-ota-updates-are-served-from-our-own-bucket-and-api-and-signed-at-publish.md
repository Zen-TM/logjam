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
   `https://logjam.earth/ota/assets/<sha256><ext>`.
2. **One private S3 bucket holds all of it** (`infra/terraform/envs/prod/ota.tf`), in three
   prefixes: `ota/assets/<sha256><ext>` (content-addressed, immutable), `manifests/<updateId>.json`
   (every published update, for promotion and rollback) and `channels/...`
   (the pointer the route serves). Three grants, each the least that works:
   CloudFront's `/ota/*` behaviour on the `web` distribution reads `ota/*`
   only; the `mobile-ota` Environment's role (`logjam-ota-publish`, trusting
   that Environment's `sub` alone) reads and writes the three prefixes and
   deletes nothing; the brain's instance role reads `channels/*` only. Guards:
   `ota_is_private_and_cloudfront_reads_only_ota`,
   `ota_role_trusts_only_mobile_ota_and_writes_only_ota_keys` and
   `brain_role_has_only_its_grants` in
   `infra/terraform/envs/prod/tests/guards.tftest.hcl`;
   `ota_environment_names_the_prod_bucket_and_role` in
   `infra/terraform/envs/github/tests/guards.tftest.hcl`.
3. **Every update is signed when it is published, and the private key is
   never in this repo.** The publish step signs the exact manifest (or
   rollback directive) JSON with RSA-SHA256 and stores the signature beside
   it. `mobile/certs/certificate.pem` is committed and embedded in every
   build. The key is `OTA_PRIVATE_KEY` in the `mobile-ota` GitHub
   Environment, which admits workflows on `main` only, and a backup kept with
   the keystore. An attacker therefore needs both write access to the bucket
   and the signing key to put code on a phone; a stolen Expo account or token
   is no longer a route, since Expo leaves the update path and no `EXPO_TOKEN`
   is needed to publish. Guard: the `ota_updates_are_signed_on_main_only` run
   in `infra/terraform/envs/github/tests/guards.tftest.hcl`.
4. **A hotfix is a PR to `main` labelled `ota-hotfix`,** and the rules of
   0046 for it stand unchanged: `ota-plan.yml` holds no secrets, applies the
   diff to `release/mobile-vX.Y.Z` of the newest release tag and refuses a
   missing release tag, a PR that also changes `api/`, a change outside
   `mobile/` and `shared/`, a conflict, or a moved native fingerprint; it is
   a required check; `ota-hotfix.yml` acts only when the repository owner both
   merged the PR and started the run, re-runs the refusals on the release
   branch, cherry-picks the squash commit, publishes to `preview`, uploads
   Sentry sourcemaps (0004), then promotes to `production` and pushes the
   branch; `ota-rollback.yml` undoes an update, for the owner alone. What
   changes is only what "publishes" and "promotes" do: the publish step
   writes assets, `manifests/<id>.json` and the `preview` channel pointer to
   the OTA bucket, promoting copies a stored manifest to the `production`
   pointer, and a rollback writes a signed `rollBackToEmbedded` directive or
   re-points to an earlier stored update. Guard: the gate tests in
   `mobile/src/otaHotfix.test.ts`.
5. **The `preview` channel has a manual lane:** an owner-only
   `workflow_dispatch` publishes a given ref to `preview` and nowhere else,
   which is how the rollback drill (`docs/operations/mobile-release.md`) runs
   before a hotfix is ever needed. `production` is reached only through
   rule 4.
6. **Only admins and the deploy key in `mobile-ota` may push
   `release/mobile-v*`.** Guard: the `releases_stay_the_maintainers` run in
   `infra/terraform/envs/github/tests/guards.tftest.hcl`.

## Consequences

- **Positive:** hotfixes ship with signing, for the cost of an S3 bucket.
  Expo's servers and tokens leave the update path. The signature, not the
  server, is what a phone trusts, so a compromised API or CloudFront alone
  cannot run code on a phone.
- **Negative:** we now run an update server: the API route is on the launch
  path of every build that has `updates.url` set, and a bug or outage there
  is a failed update check on every cold start (the phone then runs its
  embedded or last good bundle). Code that runs in `mobile-ota` can sign
  JavaScript every phone of a release runs (as in 0046), and now also holds
  write access to the bucket, so the role's `sub` must stay main-only. A
  bucket write alone cannot run code, but it can withdraw an update or point
  a channel at an older signed one. The one `production` pointer per runtime
  version can serve an old signed update for as long as its key lives;
  rotating the key still needs a new build and reinstall. EAS Update's
  rollout, analytics and dashboard are gone. The publisher reimplements the
  manifest the expo-updates client expects, so an SDK upgrade must re-check
  it. The cost of 0046's other consequences stands: the automated lane
  promotes to `production` straight after `preview`, and the emulator smoke
  runs the dev client, not the store build.
- **Neutral:** 0.1.0 stays on `u.expo.dev` and never receives an update.
  `deploy-mobile.yml` still builds and submits through EAS and keeps its own
  `EXPO_TOKEN` in `mobile-release`. Assets are never deleted, so the bucket
  grows by the changed assets of each update (about a bundle's size).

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
  watch for a read of one small object. The API already runs on the brain, on
  the launch path of every build.
- **Serving the assets through the API too:** every launch would pull the
  bundle through the brain, a `t4g` instance; CloudFront with immutable
  content-addressed keys costs the brain nothing.
- **Publish on every merge to `main` that touches `mobile/` or `shared/`,
  publish `main` to `preview` only, an approval click for each publish, and
  GitHub Actions as the bypass actor on `release/mobile-v*`:** rejected by
  0046 and 0023 for reasons that this change does not touch (every
  JavaScript-only merge would reach phones unqualified; release candidates
  share a fingerprint; a pull-request workflow can ask for a write token).
- **Keep publishing by hand from a laptop** (0009): the manual steps are the
  ones that go wrong under pressure (0046). It stays as the fallback only in
  that the script can be run by hand with the key.
