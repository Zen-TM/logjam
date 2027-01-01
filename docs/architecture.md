# Architecture

How Logjam runs in production, and how its main flows work. Read it once to
learn what talks to what. The rules for changing each package are in its
`AGENTS.md` (listed [at the end](#where-the-rules-live)); the reasons behind
the rules are the ADRs in [`decisions/`](decisions/README.md).

All of production is one AWS account in `ap-southeast-2` (Sydney). The only
exceptions are CloudFront, its WAF web ACLs and TLS certificates, which AWS
keeps in `us-east-1`. Terraform in
[`infra/terraform/envs/prod`](../infra/terraform/envs/prod) manages all of
it except the VPC, its subnets and the `logjam.earth` DNS zone, which predate
it and which it only references. This page gives no ids: where you need one, it
gives the `terraform output` that prints it ([list](#looking-up-ids)). Only the public
product URLs appear literally: `logjam.earth` (Logjam Web) and
`api.logjam.earth` (the API).

## The pieces

A request from either client takes this path:

```mermaid
flowchart LR
  web["Logjam Web<br/>(browser)"]
  gps["Logjam GPS<br/>(Android)"]
  cognito["Cognito<br/>user pool"]

  subgraph edge["CloudFront + WAF"]
    cfweb["web distribution<br/>logjam.earth"]
    cfapi["api distribution<br/>api.logjam.earth"]
    cftiles["tiles distribution<br/>tiles.logjam.earth"]
  end

  subgraph vpc[VPC]
    brain["The brain<br/>(one EC2 instance:<br/>the API and Postgres)"]
  end

  frontend[("frontend<br/>bucket")]
  data[("media and<br/>topo-jobs buckets")]
  ota[("ota<br/>bucket")]

  web -- "sign in" --> cognito
  gps -- "sign in" --> cognito
  web --> cfweb
  web --> cftiles
  gps --> cftiles
  cfweb -- "the SPA" --> frontend
  cfweb -- "/master/* basemap tiles" --> data
  cftiles -- "/master/* basemap tiles" --> data
  web -- "JWT" --> cfapi
  gps -- "JWT" --> cfapi
  cfapi -- "/ota/assets/* OTA update assets" --> ota
  cfapi --> brain
  brain -- "verify JWT" --> cognito
  brain -- "mint presigned URLs" --> data
  web -. "presigned GET/PUT" .-> data
  gps -. "presigned GET/PUT" .-> data
```

Work that outlives a request runs outside it:

```mermaid
flowchart LR
  brain["The brain<br/>(the API)"]
  workers["Workers<br/>(ECS Fargate, one task per job)"]
  pg[("Postgres<br/>(on the brain)")]
  data[("topo-jobs<br/>bucket")]
  cognito["Cognito"]
  lambda["Custom email<br/>sender Lambda"]
  resend["Resend<br/>(email)"]
  expo["Expo<br/>(push)"]

  brain -- "RunTask / StopTask" --> workers
  workers -- "claim job, write result" --> pg
  workers -- "read input, write output" --> data
  workers -- "job done or failed" --> resend
  workers --> expo
  brain -- "sweep results" --> resend
  brain --> expo
  cognito -- "verification codes" --> lambda --> resend
```

**Clients.** Logjam Web is a React SPA in `frontend/`; Logjam GPS is an
Expo/React Native app in `mobile/`. Both sign in through OIDC (Cognito in prod) and send its
JWT to the API. They share logic through `shared/`, not through generated
UI ([0020](decisions/0020-share-the-decision-not-the-drawing.md)).

**Edge.** Three CloudFront distributions, each behind a WAF web ACL:

- *web* serves `logjam.earth` (and `www.`). The default behaviour serves the
  SPA from the frontend bucket; `/master/*` serves the shared map data from the
  topo-jobs bucket, only for the Logjam GPS builds that still ask
  `logjam.earth` for it.
- *tiles* serves `tiles.logjam.earth`: the same `/master/*` files and nothing
  else, so that map traffic, which grows with use, has a plan allowance of its
  own. Logjam Web, Logjam GPS and the API read map data here
  (`terraform output topo_cdn_base_url`). *web* keeps its copy of the path
  while a build that asks it is supported
  ([0022](decisions/0022-mobile-builds-supported-three-months.md)).
- *api* serves `api.logjam.earth` and forwards everything, uncached, to the
  brain, except `/ota/assets/*`: Logjam GPS's OTA update assets, served from
  the OTA bucket and cached for as long as each file's Cache-Control says (a year)
  ([0057](decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md)).
  They ride this distribution, and not the website's, because a pricing plan's
  allowance is per distribution and the API is many tiny responses where OTA
  files are few large ones.

The API accepts only traffic that came through the *api* distribution. Two
guards enforce this: the brain's security group admits port 80 only from
CloudFront's address ranges (`envs/prod/brain_network.tf`), and CloudFront adds a secret
`X-Origin-Verify` header that the API checks (`envs/prod/origin_verify.tf`,
`api/src/index.ts`).

**The brain.** One EC2 instance (`envs/prod/brain_instance.tf`) running Docker
Compose (`infra/brain/`): the API and Postgres, with the database on its own
encrypted disk. It has no load balancer, no autoscaling and no SSH; the
maintainer reaches it only through Session Manager
([0047](decisions/0047-prod-runs-on-one-self-managed-instance-with-object-lock-backups.md),
[`operations/brain.md`](operations/brain.md)). A timer on the host makes the
running API match a release pointer in a bucket.

**API.** Node/Express in `api/`, one Docker container on the brain. The
container also runs the periodic sweeps (`api/src/lib/topoJobReaper.ts`), in
one process per database: it fails stuck jobs, expires old exports, removes
orphaned media uploads and expired "Send a copy" files, and meters egress. A
release recreates the container, a few seconds' gap. That is why deploys
smoke-test and roll back on their own ([below](#how-a-change-reaches-prod)).

**Workers.** On-demand ECS Fargate tasks, one per job, with no long-running
service. The API launches them with `RunTask` through
`api/src/lib/ecsRunTask.ts`, passing the job's id in an environment variable.
The job's row in Postgres is the only queue: there is no SQS. The task
definitions are in `envs/prod/ecs.tf`:

| Task family | Image | Runs | Launched by |
|---|---|---|---|
| `logjam-topo-worker` | topo worker (`topo/`) | `topo/worker.py`: LiDAR ZIP → tiles | `POST /topo-jobs/:id/start` (`JOB_ID`) |
| `logjam-topo-export-worker` | topo worker | `topo/export_worker.py`: the terrain of the box's region over it → download file | `POST /topo-exports` (`EXPORT_JOB_ID`) |
| `logjam-place-registry` | topo worker | `topo/build_place_registry.py`: a region's OpenStreetMap extract (NSW's, as scheduled) → the public place registry under `master/places/` | an EventBridge schedule, monthly |
| `logjam-gauges` | topo worker | `topo/build_gauges.py`: WaterNSW latest readings (every 2 hours), BoM history (daily) and BoM rain gauge totals (every 2 hours) → the public river and rain gauge files under `master/gauges/` | an EventBridge schedule, every 2 hours |
| `logjam-fire-history` | topo worker | `topo/build_fire_history.py`: NPWS's fire history map service → the most-recent-fire-year raster the vegetation layer reads, under `fire/`, and the public Fire history overlay archive under `master/fire/` | an EventBridge schedule, monthly |
| `logjam-coverage` | topo worker | `topo/build_coverage.py`: the ACCC's mobile coverage maps on data.gov.au → the public Coverage overlay archive under `master/coverage/` | an EventBridge schedule, monthly |
| `logjam-weather` | topo worker | `topo/build_weather.py`: Open-Meteo's ECMWF IFS grids → the public Weather overlay files under `master/weather/` ([0049](decisions/0049-the-weather-overlay-is-public-files-cut-from-open-meteos-grids-by-a-job.md)) | an EventBridge schedule, hourly; builds only when a new run has landed |
| `logjam-api-script` | API | a one-off maintainer script (`api/src/scripts/`); formerly the GeoPDF worker, [0043](decisions/0043-geopdfs-render-in-the-browser.md) | the maintainer, by hand ([announcements](operations/announcements.md#in-prod)) |
| `logjam-api-migrate` | API | `prisma migrate deploy` | the API deploy workflow, before each release |

The job workers write their results straight to Postgres and S3, then
notify the user in Logjam Web and Logjam GPS, by push and by email.
[`infra/scripts/pin-release.sh`](../infra/scripts/pin-release.sh) declares
which family runs which image.

**Data.** Postgres runs on the brain and takes connections only from the
workers' security group (and the API beside it). The API, the workers and the
migrate task connect as a least-privilege role over TLS, verifying the brain's
own certificate by name (bundled into the images). pgBackRest ships WAL every
minute and a full backup every night to a bucket nobody can empty for 7 days,
and a scheduled task restores the newest backup daily to prove it works.

Logjam's S3 buckets are private. Clients read and write them only through short-lived presigned URLs,
and CloudFront reads them through origin access control:

| Bucket | Holds | `terraform output` |
|---|---|---|
| media | photos and other trip media; "Send a copy" files (expire after 8 days); versioned, so a deleted file can be brought back for about 10 days ([how](operations/brain.md#bringing-back-deleted-media)) | `s3_bucket_media` |
| topo-jobs | LiDAR ZIP uploads, job outputs, exports, the `/master/*` basemap | `s3_bucket_topo` |
| frontend | the Logjam Web build | `s3_bucket_frontend` |
| ota | Logjam GPS's OTA updates: public assets under `ota/assets/` through the api distribution, signed manifests and channel pointers the API serves ([0057](decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md)) | `s3_bucket_ota` |
| access logs | S3 access logs for media and topo-jobs, read by the egress meter | `s3_bucket_access_logs` |
| audit | CloudTrail and Postgres audit (pgaudit) records, object-locked (`envs/prod/audit.tf`) | `audit_bucket` |
| brain backups | the database's WAL and full backups, object-locked for 7 days (`envs/prod/brain_s3.tf`) | none: `logjam-brain-backups-` plus the account id |
| brain signals | the release pointer, the brain's status and the restore drill's verdict; no user data | none: `logjam-brain-signals-` plus the account id |

**Auth.** One Cognito user pool, with a hosted-pages domain and Logjam's
branding (Managed Login, `envs/prod/cognito.tf`), which is the fallback when
either client's own forms (ADR 0045) cannot finish a sign-in. Account deletion has the API call `AdminDeleteUser` on that pool (its
IAM grant is `AdminGetUser` and `AdminDeleteUser`, `envs/prod/iam.tf`). The API verifies each request's JWT against
the pool's public keys (`api/src/middleware/auth.ts`). Cognito does not send
its own email: it hands each verification code, encrypted with a KMS key, to
a custom email sender Lambda (`infra/lambda/cognito-email-sender`), which
sends it through Resend (`envs/prod/lambda_cognito_email.tf`).

**Email and push.** Job emails go over SMTP (`api/src/services/email.ts`,
`topo/email_send.py`), to Resend's relay in prod and to Mailpit in local dev, so
the provider is config; pushes go through Expo's push service
(`api/src/services/push.ts`, `topo/push_send.py`). Both are best-effort. The
in-app notification row is the record. A report to the maintainer is the
exception: `POST /reports` answers 503 if the email is not accepted, and
nothing is stored (`api/src/routes/reports.ts`). A bug report
(`POST /bug-reports`) becomes an issue in a private GitHub repository, or an
email when GitHub does not take it
([operations/bug-reports.md](operations/bug-reports.md)).

**Monitoring.** CloudWatch alarms in `envs/prod/monitoring.tf` all publish to
one SNS topic, which emails the maintainer. The brain also has an outside
check, a Lambda every 5 minutes (`infra/lambda/brain-watchdog`).
[`operations/alarms.md`](operations/alarms.md) lists each alarm and what to do
first. A budget alarm (`envs/prod/budgets.tf`) and a nightly drift check
(`terraform-drift.yml`, which plans `envs/prod` and `envs/github` and opens an
issue for each that differs) cover cost and hand-made changes.

## Sync

Logjam GPS keeps a local SQLite mirror so it works with no signal, and syncs
it with two endpoints in `api/src/routes/sync.ts`. Logjam Web does not sync:
it calls the REST routes directly. The wire types and constants
(`SYNC_PROTOCOL`, batch and page limits) are declared once in
`shared/src/sync.ts`.

Local edits are queued as ops in an outbox. A sync cycle pushes the outbox,
then pulls the changes made since the stored cursor. (The first cycle after a
guest signs in pulls first too, to combine RopeWiki canyons the account already
has: [0007](decisions/0007-guest-mode-is-dont-sync-yet.md).)

```mermaid
sequenceDiagram
  autonumber
  participant T as Trigger
  participant E as Sync engine<br/>(mobile/src/sync)
  participant DB as SQLite<br/>(mirror + outbox)
  participant API as API /sync

  T->>E: foreground, reconnect, edit (debounced),<br/>pull-to-refresh or backoff retry
  Note over E: one cycle at a time,<br/>triggers during a cycle queue one more

  rect rgba(128,128,128,0.1)
  Note over E,API: 1. Push (flush.ts)
  loop batches of up to 50 queued ops
    E->>DB: mark batch inflight
    E->>API: POST /sync/push {protocol, ops}
    API-->>E: one result per op
    alt applied / alreadyApplied
      E->>DB: drop op, write the confirmed row
    else appliedWithConflict
      E->>DB: drop op, write the row,<br/>shelve the losing fields (Sync issues)
    else rejected
      E->>DB: op → retrying, blocked,<br/>or deadRemote (row deleted)
    else dependencyFailed
      E->>DB: op back to queued
    end
  end
  end

  rect rgba(128,128,128,0.1)
  Note over E,API: 2. Pull (deltaPull.ts), runs even if the push failed
  loop until hasMore is false
    E->>API: GET /sync/delta?cursor=…
    alt resetRequired
      API-->>E: resetRequired
      E->>DB: wipe the mirror (never the outbox),<br/>restart from an empty cursor
    else a page
      API-->>E: changes, tombstones, next cursor
      E->>DB: one transaction: upserts,<br/>tombstones, new cursor
    end
  end
  end

  alt network or server error
    Note over E,DB: status "Couldn't sync", retry with<br/>backoff from 1 s to 5 min
  else a page this build cannot apply
    Note over E,DB: no retry, listed in Sync issues
  end
```

What makes this safe to retry:

- Every op is idempotent, so a whole batch can be re-sent after a 5xx or a
  lost connection. A page and its cursor commit together, so a crash
  mid-page replays that page.
- The server asks for a reset when the cursor is from another protocol
  version or epoch, is malformed, or is older than the tombstone horizon.
  A reset rebuilds the mirror and keeps unsent edits.
- The delta endpoint takes no entity ids, only the caller's cursor. Everything
  it returns comes from what the caller may see. So it cannot confirm that an
  id exists, and an unshare looks exactly like a delete to the sharee.
  Guard: `api/src/__tests__/syncBoundary.test.ts`.
- Only the triggers above start a cycle. There is no background timer
  ([0013](decisions/0013-background-work-battery-rules.md)).

Decisions that shape sync: [0007](decisions/0007-guest-mode-is-dont-sync-yet.md)
(guest mode queues without syncing),
[0017](decisions/0017-inbox-edits-are-outbox-ops.md) (inbox edits are ops),
[0018](decisions/0018-foreign-fields.md) (values without a local definition),
[0022](decisions/0022-mobile-builds-supported-three-months.md) (which
`SYNC_PROTOCOL` versions the server keeps).

## Jobs

Every job type follows the same pattern. The API writes a row and launches a
task. The worker claims the row by a guarded status change (`… WHERE status =
<expected>`) and writes the outcome the same way. So a job that was cancelled
or reaped while its task was starting is claimed by nobody, and the worker
exits without doing anything. Apart from the worker, only the sweep and the
owner deleting a job move it out of an in-progress state. The sweep's
timeouts are the `TOPO_REAPER_*` variables in
`api/src/lib/env.ts`. When the sweep fails a job, it stops the job's task by
the task ARN saved on the row.

### Topo jobs

A user uploads a LiDAR survey's ZIP (from ELVIS, in New South Wales; the
region's `sharpen.portal` names where elsewhere) straight to S3, then starts the job
(`api/src/routes/topoJobs.ts`, `topo/worker.py`). The ZIP goes as an S3
multipart upload: the API signs URLs for its parts (`/parts`), Logjam Web
sends them a few at a time, and the API joins them (`/complete`). After a
failure, Logjam Web sends only the missing parts, to the same job.

```mermaid
stateDiagram-v2
  [*] --> uploading: POST /topo-jobs<br/>(opens the multipart upload)
  uploading --> pending: POST /topo-jobs/{id}/start<br/>(credits, quota, capacity checked)
  pending --> processing: worker claims the job
  pending --> failed: RunTask failed, or the sweep's<br/>pending timeout, or the owner deleted it
  processing --> complete: worker finished
  processing --> failed: worker error, progress stalled<br/>or past the ceiling, or the owner deleted it
  complete --> [*]
  failed --> [*]
```

While processing, the worker records progress, and the sweep fails the job
only when that progress stops or the job passes an absolute ceiling. A slow
job that is still advancing is left alone. The sweep deletes a job left in
`uploading` for a day, with its ZIP and its parts; the topo bucket's lifecycle
rule aborts any parts left behind two days after the upload began. Deleting a job that is still running fails
it, stops its task and then removes the row. Deleting also fails the exports
queued from the job, and is refused while one of its exports is running.

### Exports

Exports (`api/src/lib/topoExportLauncher.ts`, `topo/export_worker.py`) follow
one state machine. A GeoPDF is not a job: Logjam Web renders it in the browser
and nothing about it reaches the API
([0043](decisions/0043-geopdfs-render-in-the-browser.md)).

```mermaid
stateDiagram-v2
  [*] --> queued: POST /topo-exports
  queued --> running: worker claims the job
  queued --> failed: RunTask failed, or the sweep's queued timeout,<br/>or its source topo job was deleted
  running --> completed: file uploaded to the topo-jobs bucket
  running --> failed: worker error, or the sweep's running timeout
  completed --> [*]: the sweep deletes the file and the row<br/>after TOPO_EXPORT_TTL_MS
  failed --> [*]
```

A user can delete a `completed` or `failed` job, not a `queued` or `running`
one. The topo-jobs bucket also expires `exports/` after 7 days as a backstop.

A finished or failed export comes to the owner's Inbox (`topo_export_complete`,
with its format and size) and, if they opted in, their email. Both link to
`/?export=<id>`, which mints a fresh download URL and checks egress when it is
opened: a presigned URL would be dead within hours. Logjam Web has no list of
exports. An export is not charged to storage, because the owner can't see or
delete it and it is gone in 7 days; its download is charged to egress. One user holds at most
`MAX_LIVE_PER_USER` exports at a time (`topoExportLauncher.ts`).

## How a change reaches prod

Nothing is deployed from a laptop. Merging to `main` deploys; tagging
releases Logjam GPS.

| What changed | Workflow | What happens |
|---|---|---|
| `api/` | `deploy-api.yml`, after CI passes on `main` | Build and push the API image. Pin the API-image task definitions to it. Run the migrate task and stop if it fails. Write the release pointer, which the brain's timer follows. Smoke-test it, and roll back automatically if the smoke test fails. |
| `frontend/` | `deploy-frontend.yml`, after CI passes on `main` | Build, upload to the frontend bucket, switch `index.html`, invalidate the CloudFront cache. Smoke-test, and roll back automatically if it fails. |
| `topo/` | `deploy-topo-worker.yml`, after CI passes on `main` | Build and push the worker image, then pin the topo task definitions to it. The next job runs it. |
| `infra/terraform/envs/prod/` (and `modules/`), `infra/lambda/` | `terraform-plan.yml` (`plan-prod`) on the PR, `terraform-apply.yml` (`apply-prod`) on merge | The PR gets a read-only plan as a comment. Merging applies that plan and refuses anything different ([0026](decisions/0026-plan-fingerprint-covers-planned-values.md)). |
| `infra/terraform/envs/github/` | `terraform-plan.yml` (`plan-github`) on the PR, `terraform-apply.yml` (`apply-github`) on merge | The repository's own GitHub settings: rulesets, Environments, Actions variables, labels. The PR gets a read-only plan as a comment. Merging applies that plan and refuses anything different ([0025](decisions/0025-github-settings-in-terraform.md)). |
| Logjam GPS | `deploy-mobile.yml`, on a `mobile-v*` tag the maintainer pushes | EAS builds it; a release tag also submits a draft to Google Play. An OTA hotfix publishes from `ota-hotfix.yml` when the maintainer merges a PR labelled `ota-hotfix`, signed in the `mobile-ota` Environment and served from our own bucket and API ([0057](decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md)). See [`operations/mobile-release.md`](operations/mobile-release.md). |

Migrations run before the new API version serves traffic, so every migration
must also work with the release before it
([0003](decisions/0003-pre-deploy-migrations-expand-contract.md)). The
`rollback-compat.yml` check runs the live release's tests against a PR's new
schema. For a manual rollback, see [`operations/rollback.md`](operations/rollback.md).

GitHub Actions reaches AWS through OIDC, with no stored keys. There are three
roles in `envs/prod/iam.tf` and `envs/prod/iam_apply.tf`, and a fourth, for OTA
publishing, in `envs/prod/ota.tf`:

| Role | Used by | Trusted when |
|---|---|---|
| deploy (`github_actions_deploy_role_arn`) | the deploy, deploy-guard and rollback workflows | the job runs in the `prod` GitHub Environment, which only `main` can deploy to |
| apply (`github_actions_apply_role_arn`) | `terraform-apply.yml`: `apply-prod`, and `apply-github` only to write its state; the `envs/github` drift run only to read it | the job runs in the `prod` Environment; a permission boundary denies it user data, the database, secrets and changes to itself |
| plan (`github_actions_plan_role_arn`) | `terraform-plan.yml` and the `envs/prod` drift run; for `plan-github`, only to read its state | a pull request, or `main`; read-only, and denied user data and secret values |
| OTA publish (`logjam-ota-publish`) | the OTA publish workflows: `ota-hotfix.yml`, `ota-rollback.yml` and the preview dispatch | the job runs in the `mobile-ota` GitHub Environment, which only `main` can deploy to; reads and writes the OTA bucket's `ota/assets/`, `manifests/` and `channels/` prefixes, and deletes nothing ([0057](decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md)) |

Logjam GPS releases use a separate `mobile-release` Environment (`mobile-v*`
tags only), which touches no AWS, and OTA hotfixes and rollbacks a `mobile-ota`
Environment (`main` only, holding the signing key), which assumes the OTA
publish role.

`envs/github` changes GitHub, not AWS, so it reaches GitHub through two
GitHub Apps installed on this repository only, mirroring the plan and apply
roles ([0025](decisions/0025-github-settings-in-terraform.md)). Each App's
client ID is a repository variable; its private key is a secret:

| App | Used by | Key |
|---|---|---|
| plan (reads the settings, except rulesets' bypass actors) | `plan-github` | repository secret `SETTINGS_PLAN_APP_KEY`, client ID `SETTINGS_PLAN_APP_CLIENT_ID` |
| apply (admin on the settings) | `apply-github`, and the `envs/github` drift run, which needs to see bypass actors | secret `SETTINGS_APPLY_APP_KEY` of the `prod` Environment only, so only a job on `main` can mint a token; client ID `SETTINGS_APPLY_APP_CLIENT_ID` |

## Core invariants

These hold across every package. Each ADR explains why; this page does not
repeat it.

- **404, not 403.** A resource the caller cannot see gets the same 404 as one
  that does not exist, so status codes never confirm that something exists
  ([0002](decisions/0002-place-share-visibility.md)).
- **Share visibility.** What a sharee may see of a place: [0002](decisions/0002-place-share-visibility.md),
  [0016](decisions/0016-share-versus-send-a-copy.md).
- **Expand/contract migrations**, run by a gated task before the release:
  [0003](decisions/0003-pre-deploy-migrations-expand-contract.md).
- **The sync protocol** and how long the server supports old Logjam GPS
  builds: [0022](decisions/0022-mobile-builds-supported-three-months.md), with
  [0017](decisions/0017-inbox-edits-are-outbox-ops.md) and
  [0018](decisions/0018-foreign-fields.md).
- **The brain's rules** (one instance, data on a disk Terraform cannot destroy,
  backups nobody can empty, CI never has a shell on it):
  [0047](decisions/0047-prod-runs-on-one-self-managed-instance-with-object-lock-backups.md).
- **Prod, and this repository's GitHub settings, change only through a
  merged PR**:
  [0026](decisions/0026-plan-fingerprint-covers-planned-values.md),
  [0025](decisions/0025-github-settings-in-terraform.md), and the privacy
  rules in the root [`AGENTS.md`](../AGENTS.md#privacy).

## Looking up ids

Run these from `infra/terraform/envs/prod`, which needs the maintainer's AWS
access (`terraform init` first). The output always beats any copy of a value.

| You need | Run |
|---|---|
| Media, topo-jobs, frontend, OTA, access-log buckets | `terraform output s3_bucket_media`, `s3_bucket_topo`, `s3_bucket_frontend`, `s3_bucket_ota`, `s3_bucket_access_logs` |
| Audit bucket | `terraform output audit_bucket` |
| CloudFront distributions | `terraform output web_cloudfront_distribution_id`, `api_cloudfront_distribution_id`, `tiles_cloudfront_distribution_id` |
| Topo CDN base URL | `terraform output topo_cdn_base_url` |
| The brain's stable name (the database's host name) | `terraform output brain_public_dns`; its instance id changes on every replacement, so find it by its `Name` tag (`operations/brain.md`) |
| ECS cluster, worker subnets and security group | `terraform output ecs_cluster`, `ecs_subnets`, `ecs_security_groups` |
| ECR repositories | `terraform output ecr_api_repository_url`, `ecr_topo_worker_repository_url` |
| Cognito pool and app client | `terraform output cognito_user_pool_id`, `cognito_client_id`, `cognito_region` |
| Cognito email sender Lambda | `terraform output cognito_email_sender_function_name` |
| Alarm topic | `terraform output alerts_topic_arn` |
| GitHub Actions roles | `terraform output github_actions_deploy_role_arn`, `github_actions_plan_role_arn`, `github_actions_apply_role_arn` |

`terraform output` with no name prints them all.

## Local development

You need neither AWS nor these ids to work on Logjam. `make setup`, then
`make dev`, runs the whole stack locally. Postgres runs in Docker; MiniStack
stands in for S3 and ECS, so jobs run as local containers; Postgres is the same image the brain runs; and auth is faked
as the seeded user alice. `envs/local` provisions it with the same storage
module prod uses. Step-by-step setup is in `docs/dev-setup.md`.

## Where the rules live

- [`AGENTS.md`](../AGENTS.md): privacy, environments, how we work, testing.
- [`api/AGENTS.md`](../api/AGENTS.md), [`frontend/AGENTS.md`](../frontend/AGENTS.md),
  [`mobile/AGENTS.md`](../mobile/AGENTS.md), [`shared/AGENTS.md`](../shared/AGENTS.md),
  [`topo/AGENTS.md`](../topo/AGENTS.md), [`infra/AGENTS.md`](../infra/AGENTS.md):
  each package's rules and how its tests run.
- [`decisions/`](decisions/README.md): why.
- [`operations/`](operations/): alarms, rollback, drills, saved queries, mobile
  releases, maintainer announcements, adding a
  region.
