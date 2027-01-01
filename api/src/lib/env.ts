import { z } from "zod";

const baseSchema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(8080),
  // Proxies in front of the API that append to X-Forwarded-For (index.ts).
  // 1 is prod's chain, CloudFront straight to the container. A count above
  // the real chain lets a client forge its own address.
  TRUST_PROXY_HOPS: z.coerce.number().int().nonnegative().default(1),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),

  // Postgres connection is composed at runtime from these discrete parts
  // (see lib/databaseUrl.ts) — never DATABASE_URL. DB_USER/DB_PASSWORD are
  // ECS-secrets-injected in Fargate workers, or resolved from DB_SECRET_ID
  // by src/boot.ts before this schema is parsed in the brain's API container.
  DB_HOST: z.string(),
  DB_PORT: z.coerce.number().int().positive().default(5432),
  DB_NAME: z.string(),
  DB_USER: z.string(),
  DB_PASSWORD: z.string(),
  // Secrets Manager secret id/ARN; only used by src/boot.ts to resolve
  // DB_USER/DB_PASSWORD before the app's getEnv() runs. Optional because
  // ECS workers get DB_USER/DB_PASSWORD injected directly.
  DB_SECRET_ID: z.string().optional(),

  AUTH_MODE: z.enum(["fake", "oidc"]),
  // Set to "prod" by a host that has no AWS-injected variables for
  // middleware/auth.ts and lib/runtime.ts to key on; there it forces real auth
  // and refuses the dev-only switches. Read from
  // process.env at module load, declared here so it is validated at boot.
  LOGJAM_RUNTIME: z.enum(["prod"]).optional(),
  // "1" adds the simulated regions of shared/src/simRegions.ts in a dev stack.
  // loadEnv.ts reads it from process.env before shared loads and refuses it in
  // a runtime lib/runtime.ts calls non-dev; declared here so a typo is caught.
  SIM_REGIONS: z.enum(["1"]).optional(),
  FAKE_USER_SUB: z.string().optional(),
  // Token verification (middleware/auth.ts), required unless AUTH_MODE=fake.
  // OIDC_AUDIENCE is a comma-separated list of the client ids whose ID tokens
  // are accepted (parsed to OIDC_AUDIENCE_LIST).
  OIDC_ISSUER: z.string().optional(),
  OIDC_AUDIENCE: z.string().optional(),

  AWS_REGION: z.string().default("ap-southeast-2"),
  AWS_ENDPOINT_URL: z.string().url().optional(),

  CORS_ORIGIN: z.string().optional(),

  // Forced-upgrade lever for the mobile app (GET /meta/min-mobile-version).
  // Mobile builds below this semver show a blocking upgrade prompt. Default
  // 0.0.0 = no build is ever blocked; bump only when a breaking API change
  // strands stale clients.
  MIN_MOBILE_VERSION: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/, "must be a bare semver like 1.2.3")
    .default("0.0.0"),

  // CloudFront origin-verify (WAF-bypass guard). CloudFront injects a
  // secret X-Origin-Verify header on every origin fetch; a request lacking the
  // matching value reached the origin directly, bypassing the edge WAF.
  // The app compares that header to ORIGIN_VERIFY_SECRET, which is resolved at
  // boot from Secrets Manager (ORIGIN_VERIFY_SECRET_ID) like the DB creds. Both
  // optional: a deployment with neither configured disables the check (no-op).
  // ORIGIN_VERIFY_ENFORCE flips block-vs-log — false (default) LOGS mismatches
  // without blocking so the CloudFront header rollout is confirmable before
  // enforcement; true returns 403. ENFORCE=true with no secret is refused at
  // boot (validateEnv) so enforcement can never be on with nothing to compare.
  ORIGIN_VERIFY_SECRET: z.string().optional(),
  ORIGIN_VERIFY_SECRET_ID: z.string().optional(),
  ORIGIN_VERIFY_ENFORCE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),

  S3_BUCKET_TOPO: z.string().optional(),
  S3_BUCKET_MEDIA: z.string().optional(),
  // The OTA bucket (ADR 0057): routes/ota.ts reads update pointers from it.
  // Unset, the route answers 503 rather than failing boot.
  OTA_BUCKET: z.string().optional(),
  ECS_CLUSTER: z.string().default("logjam-cluster"),
  ECS_TOPO_TASK_DEF: z.string().default("logjam-topo-worker"),
  ECS_TOPO_EXPORT_TASK_DEF: z.string().default("logjam-topo-export-worker"),
  ECS_SUBNETS: z.string().optional(),
  ECS_SECURITY_GROUPS: z.string().optional(),
  TOPO_CDN_BASE_URL: z.string().url().optional(),

  // Transactional email over SMTP (services/email.ts). All optional so a
  // process with no provider configured degrades to a no-op send instead of
  // crashing; SMTP_PORT stays a string so that an empty one does too. The names
  // are shared with the Python workers (@logjam/shared SMTP_ENV_KEYS).
  // RESEND_SECRET_ID is the Secrets Manager id src/boot.ts resolves
  // SMTP_PASSWORD from, on a host with no secrets injection. FRONTEND_URL
  // builds the completion-email deep link.
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.string().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_CA_CERT: z.string().optional(),
  RESEND_SECRET_ID: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  // Where POST /reports sends a user's report (routes/reports.ts). Unset: the
  // route answers 503 rather than say a report went that did not.
  SUPPORT_EMAIL: z.string().optional(),
  // Where POST /bug-reports files an issue: a PRIVATE "owner/repo", and the
  // Secrets Manager id of the GitHub App that writes there, a JSON object of
  // `appId` and `privateKey` (services/bugReportIssue.ts). Either unset, a
  // report is emailed to SUPPORT_EMAIL instead.
  BUG_REPORTS_REPO: z.string().optional(),
  BUG_REPORTS_APP_SECRET_ID: z.string().optional(),
  FRONTEND_URL: z.string().url().optional(),

  // Where services/push.ts POSTs. CI points it at infra/scripts/expo-push-stub.mjs
  // so no run reaches Expo; everywhere else the default is the real service.
  EXPO_PUSH_URL: z
    .string()
    .url()
    .default("https://exp.host/--/api/v2/push/send"),

  // Stuck-topo-job reaper. A job stuck in `pending` longer than the
  // PENDING timeout (task never placed / never started) or in `processing`
  // longer than the PROCESSING timeout (Fargate task SIGKILLed before its
  // Python `except` ran) is force-failed by the periodic sweep. Set
  // TOPO_REAPER_INTERVAL_MS to 0 to disable the sweep entirely, which also
  // stops every other sweep startTopoJobReaper runs (topoJobReaper.ts),
  // import-snapshot expiry among them.
  TOPO_REAPER_INTERVAL_MS: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(300_000), // 5 min
  TOPO_REAPER_PENDING_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(900_000), // 15 min
  // A processing job is reaped when its render/PDAL progress STALLS for this
  // long (the worker heartbeats lastProgressAt through the long phases), so a
  // slow-but-advancing job is never force-failed.
  TOPO_REAPER_PROGRESS_STALL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(1_200_000), // 20 min
  // Absolute ceiling backstop for the per-job processing deadline: the reaper
  // allows max(this, ESTIMATE_SAFETY_FACTOR × estimatedSeconds) per job even if
  // it keeps emitting progress, to catch a pathological never-finishing job.
  TOPO_REAPER_PROCESSING_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(21_600_000), // 6 h
  // Adaptive runtime estimator (routes/topoJobs.ts): the per-input-tile rate is
  // fitted from recent completed jobs once at least MIN_SAMPLES exist; until
  // then it falls back to a cold-start rate (lib/runtimeEstimates.ts).
  TOPO_ESTIMATE_MIN_SAMPLES: z.coerce.number().int().positive().default(3),
  // Adaptive runtime estimator for topo exports (lib/runtimeEstimates.ts):
  // fitted per-(format, bundling) bucket from recent completed exports' actual
  // runtimes, keyed on the source job's input tile count. Falls back to this
  // cold-start rate below MIN_SAMPLES.
  TOPO_EXPORT_ESTIMATE_DEFAULT_SECONDS_PER_TILE: z.coerce
    .number()
    .positive()
    .default(20),
  TOPO_EXPORT_ESTIMATE_MIN_SAMPLES: z.coerce
    .number()
    .int()
    .positive()
    .default(3),
  // Account-wide ceiling on concurrently running worker vCPUs
  // (lib/fargateCapacity.ts). Sits BELOW the AWS Fargate On-Demand vCPU
  // service quota (30 in ap-southeast-2) so excess load becomes a retryable
  // 429 rather than a RunTask placement failure, which this codebase treats as
  // a job failure. The 6 vCPU of headroom absorbs the api_migrate one-shot and
  // any task ECS has not finished reaping. Raise this only alongside the AWS
  // quota; 0 disables the check.
  MAX_CONCURRENT_WORKER_VCPUS: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(24),
  // The month's compute credits (vCPU-minutes) all accounts share, checked
  // before a launch beside the per-user allowance (lib/computeCredits.ts). A
  // credit is about US$0.001 of Fargate at ap-southeast-2 on-demand prices
  // (about US$0.062 per vCPU-hour with the workers' 2 GiB per vCPU), so 32000
  // credits, about 533 vCPU-hours, is about US$33 a month. 0 = no site-wide cap.
  SITE_MONTHLY_COMPUTE_CREDITS: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(32000),
  // Egress meter (lib/egressMeter.ts). The sweep rides the topo reaper's
  // existing interval rather than owning a timer — it is incremental and does
  // nothing when no new log objects have been delivered.
  //
  // Empty bucket name disables the sweep, which also means the monthly egress
  // cap stops advancing and therefore stops biting. Local dev has no access
  // logs and leaves it empty.
  S3_BUCKET_ACCESS_LOGS: z.string().default(""),
  // Substring identifying the API's own IAM principal in an access log's
  // requester field. Only requests signed by the API are user downloads; the
  // workers' same-region reads and CloudFront's basemap reads share the same
  // buckets and must not be charged to anyone. An empty value matches nothing
  // (fail closed — under-count rather than bill users for worker traffic). Guard: s3AccessLog.unit.test.ts ("charges nothing when the requester pattern is empty").
  // No default names a role: a host sets its own (infra/brain/api.env).
  EGRESS_API_REQUESTER_PATTERN: z.string().default(""),
  // Ceiling on access-log objects consumed per sweep, so a backlog is worked
  // through over several passes instead of one unbounded run.
  EGRESS_MAX_LOG_OBJECTS_PER_SWEEP: z.coerce
    .number()
    .int()
    .positive()
    .default(500),
  // Site-wide caps beside the per-user quotas: bytes stored by every account
  // together (lib/storageQuota.ts, 500 GiB) and bytes downloaded this month by
  // every account together (lib/egressQuota.ts, 300 GiB). S3 is about
  // US$0.025 per GiB-month stored and the internet egress about US$0.114 per
  // GiB at ap-southeast-2 prices, so the defaults are roughly US$12.50 and
  // US$34 a month at the cap. 0 = no cap, like SITE_MONTHLY_COMPUTE_CREDITS.
  SITE_STORAGE_BYTES: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(500 * 1024 ** 3),
  SITE_MONTHLY_EGRESS_BYTES: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(300 * 1024 ** 3),
  // TopoExportJob sweeps: queued rows older than the QUEUED timeout
  // (task never placed/started) and running rows older than the RUNNING
  // timeout (worker SIGKILLed before its except path ran) are force-failed.
  TOPO_REAPER_EXPORT_QUEUED_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(900_000), // 15 min
  TOPO_REAPER_EXPORT_RUNNING_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(10_800_000), // 3 h
  // Completed exports older than this are swept: S3 object deleted, quota
  // decremented, row removed. 0 disables the sweep.
  TOPO_EXPORT_TTL_MS: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(604_800_000), // 7 days
  // Unconfirmed media uploads (presigned PUT done, /media/:id/confirm never
  // called — no Media row exists) are orphans in S3 with no quota charge.
  // Objects older than this with no confirmed row are deleted by the periodic
  // sweep. A value near the 15-minute upload URL lifetime (routes/media.ts)
  // would race an upload still waiting for its confirm. 0 disables the sweep.
  MEDIA_ORPHAN_TTL_MS: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(86_400_000), // 24 h
  // Sync tombstones older than this are swept by the reaper. A
  // client whose delta cursor predates the horizon is told to full-resync
  // (resetRequired), so the TTL bounds table growth, not correctness.
  // 0 disables the sweep (rows kept forever).
  SYNC_TOMBSTONE_TTL_MS: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(7_776_000_000), // 90 days
  // Fleet-wide full-resync lever: bump when server-side data
  // changes shape without moving updatedAt (e.g. a migration rewriting rows).
  // Clients whose cursor was minted under a different epoch get resetRequired.
  // 2: the places rework renames every canyon row and empties the tombstone
  // log, so no pre-rework cursor can be resumed.
  SYNC_EPOCH: z.coerce.number().int().positive().default(2),

  // Read at module load by services/prisma.ts (not via getEnv(), which would
  // run before boot.ts resolves DB credentials) — declared here so the values
  // are still validated at boot and appear in the var list. DATABASE_SSL is an
  // exact-string compare against "disable" so invalid values fail loud at boot
  // rather than silently leaving TLS enabled.
  DATABASE_SSL: z.enum(["disable"]).optional(),
  DATABASE_SSL_CA: z.string().optional(),
  // CI-only headroom for the global rate limiter (middleware/rateLimit.ts,
  // which reads it from process.env at module load — declared here so it is
  // still validated and appears in the var list). IGNORED when
  // NODE_ENV=production, so it can never widen the production abuse cap. Set
  // only by the api-integration job in .github/workflows/ci.yml; no dev value,
  // so it is deliberately absent from the env.local Terraform template.
  RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().positive().optional(),
  // Same contract for the per-user write limiter (userPatchLimitMax).
  RATE_LIMIT_USER_PATCH_MAX: z.coerce.number().int().positive().optional(),
  // Same contract for the import limiter (bulkImportLimitMax).
  RATE_LIMIT_BULK_IMPORT_MAX: z.coerce.number().int().positive().optional(),
  // Commit the image was built from, baked in by api/Dockerfile's GIT_SHA
  // build arg; GET /meta reports it so a deploy can prove what is serving.
  // Not a sha regex: a build without the arg bakes in "", and a malformed
  // value must not stop the API booting (env.unit.test.ts). No dev value, so
  // it is absent from the env.local Terraform template.
  GIT_SHA: z.string().optional(),
});

type Env = z.infer<typeof baseSchema> & {
  ECS_SUBNETS_LIST: string[];
  ECS_SECURITY_GROUPS_LIST: string[];
  CORS_ORIGIN_LIST: string[];
  OIDC_AUDIENCE_LIST: string[];
};

const required = (key: keyof z.infer<typeof baseSchema>, val: unknown) =>
  val === undefined || val === "" ? key : null;

// console.error, not logger: logger calls getEnv() as it loads, so it cannot
// report getEnv's own failure.
export function validateEnv(): Env {
  const parsed = baseSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    console.error(`Environment validation failed:\n${issues}`);
    process.exit(1);
  }

  const env = parsed.data;
  const missing: string[] = [];

  const audienceList = (env.OIDC_AUDIENCE ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (env.AUTH_MODE !== "fake") {
    const issuer = required("OIDC_ISSUER", env.OIDC_ISSUER);
    if (issuer) missing.push(issuer);
    if (audienceList.length === 0) missing.push("OIDC_AUDIENCE");
    if (
      env.NODE_ENV === "production" &&
      env.OIDC_ISSUER &&
      !env.OIDC_ISSUER.startsWith("https://")
    ) {
      console.error("OIDC_ISSUER must be https:// in production.");
      process.exit(1);
    }
  }

  if (env.AUTH_MODE === "fake" && env.NODE_ENV === "production") {
    console.error("AUTH_MODE=fake is forbidden in production.");
    process.exit(1);
  }

  // services/prisma.ts reads DATABASE_SSL at module load, before this runs;
  // refusing here still stops a prod process that would talk plain to Postgres.
  if (env.DATABASE_SSL === "disable" && env.NODE_ENV === "production") {
    console.error("DATABASE_SSL=disable is forbidden in production.");
    process.exit(1);
  }

  // Fail closed: never enforce origin-verify with no secret to compare against
  // (would 403 every request). boot.ts resolves ORIGIN_VERIFY_SECRET from
  // Secrets Manager before this runs, so a true value here means it stayed unset.
  if (env.ORIGIN_VERIFY_ENFORCE && !env.ORIGIN_VERIFY_SECRET) {
    console.error(
      "ORIGIN_VERIFY_ENFORCE=true requires ORIGIN_VERIFY_SECRET (resolved at boot from ORIGIN_VERIFY_SECRET_ID) — refusing to start with enforcement on and no secret.",
    );
    process.exit(1);
  }

  if (env.NODE_ENV === "production") {
    const prodRequired: Array<[keyof typeof env, unknown]> = [
      ["CORS_ORIGIN", env.CORS_ORIGIN],
      ["S3_BUCKET_TOPO", env.S3_BUCKET_TOPO],
      ["S3_BUCKET_MEDIA", env.S3_BUCKET_MEDIA],
      ["ECS_SUBNETS", env.ECS_SUBNETS],
      ["ECS_SECURITY_GROUPS", env.ECS_SECURITY_GROUPS],
      ["TOPO_CDN_BASE_URL", env.TOPO_CDN_BASE_URL],
    ];
    for (const [k, v] of prodRequired) {
      const m = required(k, v);
      if (m) missing.push(m);
    }
  }

  if (missing.length > 0) {
    console.error(
      `Missing required environment variables for NODE_ENV=${env.NODE_ENV}, AUTH_MODE=${env.AUTH_MODE}:\n${missing.map((k) => `  - ${k}`).join("\n")}`,
    );
    process.exit(1);
  }

  const corsList = env.CORS_ORIGIN
    ? env.CORS_ORIGIN.split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : env.AUTH_MODE === "fake"
      ? ["http://localhost:5173", "http://127.0.0.1:5173"]
      : [];

  return {
    ...env,
    ECS_SUBNETS_LIST: env.ECS_SUBNETS
      ? env.ECS_SUBNETS.split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
    ECS_SECURITY_GROUPS_LIST: env.ECS_SECURITY_GROUPS
      ? env.ECS_SECURITY_GROUPS.split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
    CORS_ORIGIN_LIST: corsList,
    OIDC_AUDIENCE_LIST: audienceList,
  };
}

let cached: Env | null = null;

export function getEnv(): Env {
  if (!cached) cached = validateEnv();
  return cached;
}
