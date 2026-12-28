# API

## Routes and access

- **A router is mounted through `routes/mounts.ts`, never `app.use` in
  `index.ts`:** `queryPlans.test.ts` reads every GET from that list and fails on
  one it neither EXPLAINs nor leaves out for a reason. Guard for the `index.ts`
  half: `src/routes/mounts.unit.test.ts`.
- **Every route but `/health`, `/ready`, `/meta`, `/ota/manifest`,
  `/places/search`, `/ropewiki/canyons` and `/users/username-available`** runs
  `requireAuth`, then `resolveUser(req.user!.sub)` (`lib/resolveUser.ts`) for
  the internal user; never look a user up by `subject` inline. `/ready`, like
  `/health`, is the platform's own probe: no user data, no auth. `/meta` is
  unauthenticated on purpose — a build too old to authenticate must still be
  told it is stale, and the body carries server constants only (`meta.ts`);
  `/places/search` needs auth but no user row, because nothing it touches is
  stored (`placeSearch.ts`). `/ota/manifest` is the update check a phone makes
  before it signs in: a signed update description from the OTA bucket, no user
  data, relayed unsigned (`ota.ts`, [0057](../docs/decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md)).
  `/ropewiki/canyons` is RopeWiki's public canyon list for a guest on Logjam
  GPS: no user data, and it has its own limiter
  (`src/routes/ropewikiCanyons.unit.test.ts`).
  `/users/username-available` answers yes or no for
  the sign-up form: usernames are public to anyone with an account, which anyone
  can make (`GET /friends/search`), and it has its own limiter. `/meta`,
  `/ota/manifest`, `/elevation` and `/places/search` stay
  behind the global rate limiter; `/health` and `/ready` sit before it. A
  further exception needs the same kind of reason, written into the guard's
  list: `src/routes/routeAuth.unit.test.ts` (every route runs `requireAuth`),
  `src/staticRules.unit.test.ts` (no inline `subject` lookup).
- **Every read or write of a user-owned row checks ownership** (`ownerId: user.id`
  or a join through `shares`); never trust an id from the body alone.
- **A place reaches anyone but its owner only through `lib/placeAccess.ts`**
  and `serializeSharedPlace`, on REST and delta alike: no access is 404,
  not 403. Guards (the exact keys a sharee receives):
  `src/__tests__/shareBoundary.test.ts`, `src/__tests__/syncBoundary.test.ts`. [0002](../docs/decisions/0002-place-share-visibility.md)
- **A response about another user carries their id and username and nothing
  else about them,** never their email (`src/__tests__/friends.test.ts`,
  `src/__tests__/syncBoundary.test.ts`).
- **The friends leaderboard is the one count of trip data another user sees,**
  and only between friends who both opted in (`uiPreferences.leaderboardOptIn`):
  a username and a number per person, never which places. Guard:
  `src/routes/leaderboard.unit.test.ts`, `src/__tests__/leaderboard.test.ts`.
  [0002](../docs/decisions/0002-place-share-visibility.md)
- **A block cuts every way one user sees another's data.** A new way for two
  users to see each other's data (a share kind, a shared space, a count) is
  revoked in `lib/severPair.ts` or `lib/blockPlans.ts` and refused to a
  blocked pair at its gate through `lib/blocks.ts`, and gets a path in
  `src/__tests__/blocks.test.ts`'s `sees()`, which fails if the block misses it.
- **Errors are ``AppError(status, say`…`)``** from `middleware/errorHandler`,
  never `res.status(500)` or a bare `Error`: an upstream that refused is 502, a
  dependency we own that is missing is 503. Guard: `src/staticRules.unit.test.ts`.
- **Any text a client may show is user copy, written here once with
  `` say`…` ``:** what is wrong and what to do, with no field key, id or
  client's name, and worded the same for a thing that is hidden as for one
  that is missing. A request only a broken client can send is
  `malformed(detail)`; the detail is logged, so it holds no name, coordinate,
  tag, field value or label. Guard: `src/userCopy.unit.test.ts`.
  [0033](../docs/decisions/0033-the-api-writes-the-sentence-a-user-reads.md)
- **An array in a request body is capped at both ends:** empty is 400 (unless empty is meaningful), over
  its limit 413; the body-size cap is no substitute (`src/__tests__/placesBulk.test.ts`).

## Logging and config

- **Log through `logger` (`lib/logger.ts`), never `console.*`,** and never a raw
  thrown error: pass it through `safeErrorForLog`. Prisma renders place names
  and coordinates into its messages, which `redact.paths` cannot reach. Guards:
  `no-console` in `eslint.config.mjs`, `src/lib/logger.unit.test.ts`.
- **Env is read through `getEnv()` (`lib/env.ts`),** never `process.env`
  (`src/staticRules.unit.test.ts`). A new variable goes in its
  schema; one with no default also goes in
  `infra/terraform/templates/env.local.tftpl`, which renders `.env.local`
  (`lib/env.unit.test.ts`). What prod runs with is `infra/brain/api.env`,
  released as a pointer: a variable prod needs goes there too, and
  `src/brainEnvironment.unit.test.ts` holds its keys to the schema.
- **A background sweep runs inside `startTopoJobReaper`'s tick, never on its
  own timer:** the tick runs only in the process holding the database's
  advisory lock (`lib/sweepLeader.ts`), so two API processes never sweep
  twice. Guards: `lib/topoJobReaper.leader.unit.test.ts` (a tick goes through
  the leader), `lib/noOwnTimer.unit.test.ts` (no other `setInterval`),
  `src/__tests__/sweepLeader.test.ts`.
- **AWS clients are the singletons in `services/awsClients.ts`:** they honour
  `AWS_ENDPOINT_URL`, so local dev stays on MiniStack
  (`src/staticRules.unit.test.ts`).

## Data

- **New storage for user data (a table or an S3 prefix) joins the
  account-delete purge** in `routes/users.ts`: S3 keys in its `Promise.all`,
  the table in its explicit `deleteMany` list, even under a cascade, which
  never deletes S3 objects. `src/routes/accountPurge.unit.test.ts` guards the
  tables (each is deleted there or named as cascade-only) and the S3 prefixes
  (`USER_DATA_S3_HEADS`).
- **A hard delete of a synced entity calls `writeTombstones`**
  (`lib/syncTombstones.ts`) in the same transaction, for every user who could
  see the row, or phones keep it forever. Guards:
  `src/syncTombstoneSites.unit.test.ts` (a Prisma delete with no tombstone
  beside it), and a delta assertion per delete site (`src/__tests__/_tombstones.ts`),
  which is the only guard for a raw-SQL delete.
- **A sync push op and its REST twin accept the same fields,** bounds
  included; a change to one is tested on both (`src/__tests__/syncPush.test.ts`).
- **Never remove or narrow a `/sync/*` field, op or protocol that a
  supported build still uses (until three months after its successor ships):**
  it stays on phones, often offline, until its owner updates. No guard test.
  [0022](../docs/decisions/0022-mobile-builds-supported-three-months.md)

## Migrations

- `npx prisma migrate dev --name <desc>`, commit the folder, never edit a
  committed migration.
- **Expand/contract:** prod migrates in a pre-deploy task while the old image
  still runs, so never drop, rename or narrow what it uses in the same
  migration. [0003](../docs/decisions/0003-pre-deploy-migrations-expand-contract.md)
- A migration that moves data replaces the checks in `prisma/upgrade-check/`,
  which CI's `migration-upgrade` job runs against a seeded `origin/main`
  (`src/lib/upgradeCheck.unit.test.ts`).

## Testing

| Suite       | Command                                           | Needs                                                             |
| ----------- | ------------------------------------------------- | ----------------------------------------------------------------- |
| unit        | `npm run test:unit` (`*.unit.test.ts`, colocated) | nothing; a unit test that needs the API or a database is misfiled |
| integration | `npm test` (`src/__tests__/*.test.ts`)            | a running local API (`make dev`); it starts none                  |

- Unit tests mock Prisma (`vi.mock("../services/prisma")`) and the `@aws-sdk/*`
  modules. Don't unit-test a thin Prisma/AWS pass-through; integration covers
  it, so extract any pure logic and test that.
- **Multi-user tests** use `src/__tests__/_actors.ts`: `as(BOB_SUB)` /
  `as(CAROL_SUB)` sets the fake-auth `x-fake-sub` header; none is alice. A
  seeded row's id comes from `prisma/seedIds.ts` and its on-screen name from
  `prisma/seedNames.ts`, never a literal in a test or spec.
- **Rate limits:** actors share the per-IP budget and `_rateLimitGate.ts` waits
  it out, but not the per-user `userPatchLimiter`: a write-heavy file uses the
  `write()` retry from `src/__tests__/placeTypes.test.ts` and a timeout over 61 s.
- **Fixtures** are a published source's real output, never a user's, in
  `__fixtures__/` beside the test.
