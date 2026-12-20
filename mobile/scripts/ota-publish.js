#!/usr/bin/env node
// Publishes, promotes and rolls back Logjam GPS OTA updates in our own bucket
// (docs/decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md;
// procedure in docs/operations/mobile-release.md). The API route
// GET /ota/manifest serves what this writes, and never signs. The manifest
// follows the expo-updates protocol 1 as expo/custom-expo-updates-server
// builds it. Guard: src/otaPublish.test.ts.
//
//   node scripts/ota-publish.js publish --channel preview
//     `expo export` for Android, then upload the assets (skipping keys that
//     exist), manifests/<id>.json, and last the channel's pointer. Only
//     `preview`: production is reached by promote.
//     [--skip-export] uses the existing --export-dir (default dist);
//     [--dry-run] builds and signs, uploads nothing; [--message] is kept in
//     the stored object, for the record.
//   node scripts/ota-publish.js promote --from preview --to production [--update <id>]
//     Points <to> at the stored manifest as it is (same id, same signature).
//     Without --update, the one <from> serves now for this tree's runtime.
//     To production only from release/mobile-vX.Y.Z (0023).
//   node scripts/ota-publish.js rollback --channel production --runtime <rv> (--embedded | --to <id>)
//     --embedded: a signed rollBackToEmbedded directive. --to: a stored
//     update, republished under a new id and a new createdAt, since a phone
//     never moves back to an update older than the one it runs.
//
// Environment: OTA_BUCKET, AWS credentials (the mobile-ota role), and for
// publish and rollback OTA_PRIVATE_KEY (PEM). Every signature is checked
// against certs/certificate.pem, the certificate inside every build, before
// anything is uploaded. Prints one JSON line on stdout.
const {
  createPublicKey,
  createHash,
  randomUUID,
  sign,
  verify,
} = require("node:crypto");
const { execFileSync, spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");
const { Buffer } = require("node:buffer");
const { parseArgs } = require("node:util");

const { productionRefusal } = require("./check-production-update");

const PLATFORM = "android";
const ASSET_BASE = "https://logjam.earth/ota/assets/";
const IMMUTABLE = "public, max-age=31536000, immutable";

// These land in an S3 key and in a header the API checks against its own
// allow-list: start alphanumeric so `.` and `..` are not segments.
const SAFE = {
  channel: /^[a-z0-9][a-z0-9._-]{0,31}$/,
  runtime: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
  platform: /^(android|ios)$/,
  id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  sha256: /^[0-9a-f]{64}$/,
  ext: /^(\.[a-z0-9]{1,16})?$/,
};
function safe(what, value) {
  if (typeof value !== "string" || !SAFE[what].test(value))
    throw new Error(`Refusing the ${what} ${JSON.stringify(value)}.`);
  return value;
}

const channelKey = (channel, runtime, platform) =>
  `channels/${safe("channel", channel)}/${safe("runtime", runtime)}/${safe("platform", platform)}.json`;
const manifestKey = (id) => `manifests/${safe("id", id)}.json`;
const assetKey = (sha256, ext) =>
  `ota/assets/${safe("sha256", sha256)}${safe("ext", ext)}`;

const sha = (algorithm, bytes, encoding) =>
  createHash(algorithm).update(bytes).digest(encoding);
// ponytail: the types the bundle carries today; add one when an asset of
// another type ships (octet-stream still loads, only the header is vaguer).
const MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  ttf: "font/ttf",
  otf: "font/otf",
  json: "application/json",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
};

// One manifest asset from a file of the export: the hash the client checks
// (base64url SHA-256), the key it matches embedded assets by (Metro's md5),
// and where it is stored (its SHA-256, so unchanged assets are shared).
function describeAsset(bytes, ext, launch) {
  const fileExtension = launch ? ".bundle" : ext ? `.${ext}` : "";
  const sha256 = sha("sha256", bytes, "hex");
  return {
    asset: {
      hash: sha("sha256", bytes, "base64url"),
      key: sha("md5", bytes, "hex"),
      fileExtension,
      contentType: launch
        ? "application/javascript"
        : (MIME[ext] ?? "application/octet-stream"),
      url: `${ASSET_BASE}${sha256}${fileExtension}`,
    },
    upload: { key: assetKey(sha256, fileExtension), bytes },
  };
}

// `metadata` is the export's metadata.json; `read` returns a file of it.
function buildManifest({
  id,
  createdAt,
  runtimeVersion,
  metadata,
  read,
  expoClient,
}) {
  const platform = metadata.fileMetadata?.[PLATFORM];
  if (!platform?.bundle)
    throw new Error(`The export has no ${PLATFORM} bundle.`);
  const uploads = [];
  const make = (path, ext, launch) => {
    const { asset, upload } = describeAsset(read(path), ext, launch);
    uploads.push({ ...upload, contentType: asset.contentType });
    return asset;
  };
  const launchAsset = make(platform.bundle, "", true);
  const assets = platform.assets.map((a) => make(a.path, a.ext, false));
  const manifest = {
    id,
    createdAt,
    runtimeVersion,
    launchAsset,
    assets,
    metadata: {},
    extra: { expoClient },
  };
  return { manifest, uploads };
}

const directiveBody = (commitTime) =>
  JSON.stringify({
    type: "rollBackToEmbedded",
    parameters: { commitTime },
  });

// RSA-SHA256, PKCS#1 v1.5, over the exact string the API will send.
const signBody = (body, privateKeyPem) =>
  sign("sha256", Buffer.from(body, "utf8"), privateKeyPem).toString("base64");

function checkedSignature(body, privateKeyPem, certificatePem) {
  const signature = signBody(body, privateKeyPem);
  const ok = verify(
    "sha256",
    Buffer.from(body, "utf8"),
    createPublicKey(certificatePem),
    Buffer.from(signature, "base64"),
  );
  if (!ok)
    throw new Error(
      "OTA_PRIVATE_KEY does not match certs/certificate.pem, the certificate in every build: no phone would accept this update.",
    );
  return signature;
}

// What the endpoint reads: the response part and its signature, plus
// bookkeeping it ignores.
const stored = (kind, body, signature, extra) => ({
  kind,
  body,
  signature,
  ...extra,
});

// `store` has has(key), put(key, bytes, contentType, cacheControl) and
// get(key), which returns the bytes or null; `now()` and `newId()` are
// injected for tests.
/** @param {any} options Optional keys are left out by the caller. */
async function publish({
  store,
  channel,
  runtimeVersion,
  metadata,
  read,
  expoClient,
  privateKey,
  certificate,
  gitCommit,
  message,
  now,
  newId,
  dryRun,
}) {
  safe("channel", channel);
  if (channel === "production")
    throw new Error(
      "Refusing to publish to production: publish to preview, then promote.",
    );
  const id = newId();
  const createdAt = now();
  const { manifest, uploads } = buildManifest({
    id,
    createdAt,
    runtimeVersion,
    metadata,
    read,
    expoClient,
  });
  const body = JSON.stringify(manifest);
  const signature = checkedSignature(body, privateKey, certificate);
  const object = stored("manifest", body, signature, {
    updateId: id,
    runtimeVersion,
    platform: PLATFORM,
    channel,
    publishedAt: createdAt,
    gitCommit,
    message,
  });
  const result = {
    updateId: id,
    channel,
    runtimeVersion,
    assets: uploads.length,
    uploaded: 0,
  };
  if (dryRun) return result;
  // Assets first, the pointer last: a phone never reads a manifest whose
  // assets are missing.
  for (const u of uploads) {
    if (await store.has(u.key)) continue;
    await store.put(u.key, u.bytes, u.contentType, IMMUTABLE);
    result.uploaded += 1;
  }
  const json = JSON.stringify(object);
  await store.put(manifestKey(id), json, "application/json");
  await store.put(
    channelKey(channel, runtimeVersion, PLATFORM),
    json,
    "application/json",
  );
  return result;
}

async function readStored(store, key) {
  const bytes = await store.get(key);
  if (bytes === null) throw new Error(`Nothing is stored at ${key}.`);
  return JSON.parse(bytes.toString("utf8"));
}

// To production only past `productionGuard`, which returns why not, or null
// (check-production-update.js): there is no way to forget it.
/** @param {any} options Optional keys are left out by the caller. */
async function promote({
  store,
  from,
  to,
  updateId,
  runtimeVersion,
  certificate,
  now,
  productionGuard,
}) {
  safe("channel", from);
  safe("channel", to);
  if (to === "production") {
    const refusal = productionGuard
      ? productionGuard()
      : "no production guard was given.";
    if (refusal) throw new Error(`Refusing to promote: ${refusal}`);
  }
  const object = await readStored(
    store,
    updateId
      ? manifestKey(updateId)
      : channelKey(from, runtimeVersion, PLATFORM),
  );
  if (object.kind !== "manifest")
    throw new Error(
      `${updateId ?? from} holds a ${object.kind}, not an update to promote.`,
    );
  const manifest = JSON.parse(object.body);
  if (updateId && runtimeVersion && manifest.runtimeVersion !== runtimeVersion)
    throw new Error(
      `Update ${updateId} has runtime ${manifest.runtimeVersion}, not ${runtimeVersion}.`,
    );
  // A stored object that no longer verifies is refused here, not by every phone.
  const ok = verify(
    "sha256",
    Buffer.from(object.body, "utf8"),
    createPublicKey(certificate),
    Buffer.from(object.signature, "base64"),
  );
  if (!ok)
    throw new Error(
      "The stored signature does not verify against certs/certificate.pem.",
    );
  await store.put(
    channelKey(to, manifest.runtimeVersion, PLATFORM),
    JSON.stringify({
      ...object,
      channel: to,
      promotedFrom: from,
      promotedAt: now(),
    }),
    "application/json",
  );
  return {
    updateId: manifest.id,
    channel: to,
    runtimeVersion: manifest.runtimeVersion,
  };
}

/** @param {any} options Optional keys are left out by the caller. */
async function rollback({
  store,
  channel,
  runtimeVersion,
  embedded,
  to,
  privateKey,
  certificate,
  now,
  newId,
}) {
  safe("channel", channel);
  safe("runtime", runtimeVersion);
  if (!embedded === !to)
    throw new Error("Give --embedded or --to <update id>.");
  const at = now();
  let object;
  if (embedded) {
    const body = directiveBody(at);
    object = stored(
      "directive",
      body,
      checkedSignature(body, privateKey, certificate),
      {
        runtimeVersion,
        platform: PLATFORM,
        channel,
        publishedAt: at,
      },
    );
  } else {
    const earlier = await readStored(store, manifestKey(to));
    if (earlier.kind !== "manifest") throw new Error(`${to} is not an update.`);
    const manifest = JSON.parse(earlier.body);
    if (manifest.runtimeVersion !== runtimeVersion)
      throw new Error(
        `Update ${to} has runtime ${manifest.runtimeVersion}, not ${runtimeVersion}.`,
      );
    const id = newId();
    const body = JSON.stringify({ ...manifest, id, createdAt: at });
    object = stored(
      "manifest",
      body,
      checkedSignature(body, privateKey, certificate),
      {
        updateId: id,
        runtimeVersion,
        platform: PLATFORM,
        channel,
        publishedAt: at,
        rollbackOf: to,
      },
    );
    await store.put(
      manifestKey(id),
      JSON.stringify(object),
      "application/json",
    );
  }
  await store.put(
    channelKey(channel, runtimeVersion, PLATFORM),
    JSON.stringify(object),
    "application/json",
  );
  return {
    updateId: object.updateId ?? null,
    kind: object.kind,
    channel,
    runtimeVersion,
  };
}

// The bucket through the AWS CLI, which every runner has: no SDK to install.
function awsStore(bucket) {
  const run = (args) =>
    spawnSync("aws", args, { maxBuffer: 1 << 28, encoding: "buffer" });
  const fail = (what, r) => {
    throw new Error(`aws ${what} failed: ${r.stderr.toString().trim()}`);
  };
  return {
    has(key) {
      const r = run(["s3api", "head-object", "--bucket", bucket, "--key", key]);
      if (r.status === 0) return true;
      if (/\(404\)|Not Found/.test(r.stderr.toString())) return false;
      return fail(`head-object ${key}`, r);
    },
    put(key, bytes, contentType, cacheControl) {
      const dir = mkdtempSync(join(tmpdir(), "ota-put-"));
      try {
        const file = join(dir, "body");
        writeFileSync(file, bytes);
        const r = run([
          "s3api",
          "put-object",
          "--bucket",
          bucket,
          "--key",
          key,
          "--body",
          file,
          "--content-type",
          contentType,
          ...(cacheControl ? ["--cache-control", cacheControl] : []),
        ]);
        if (r.status !== 0) fail(`put-object ${key}`, r);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    get(key) {
      const r = run([
        "s3",
        "cp",
        `s3://${bucket}/${key}`,
        "-",
        "--no-progress",
      ]);
      if (r.status === 0) return r.stdout;
      if (/\(404\)|NoSuchKey|does not exist/.test(r.stderr.toString()))
        return null;
      return fail(`cp ${key}`, r);
    },
  };
}

const need = (value, name) => {
  if (!value) throw new Error(`${name} is not set.`);
  return value;
};

// The runtime version the build has: the native fingerprint, as ota-hotfix.js
// resolves it.
function resolveRuntime(mobile) {
  const out = execFileSync(
    "npx",
    ["expo-updates", "runtimeversion:resolve", "--platform", PLATFORM],
    { cwd: mobile, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  return JSON.parse(out).runtimeVersion;
}

// The export bakes in EXPO_PUBLIC_*: eas.json's preview profile (the API and
// web URLs; production extends it) and, from the mobile-ota Environment, the
// values EAS keeps for a store build. Missing sign-in values would build a
// bundle that throws on every launch (assertOidcConfigured, index.ts).
const FROM_ENVIRONMENT = [
  "EXPO_PUBLIC_OIDC_ISSUER",
  "EXPO_PUBLIC_OIDC_CLIENT_ID",
  "EXPO_PUBLIC_SENTRY_DSN",
];
function exportEnv(mobile, env) {
  const profile = JSON.parse(readFileSync(join(mobile, "eas.json"), "utf8"))
    .build.preview.env;
  const merged = { ...env, ...profile };
  const missing = FROM_ENVIRONMENT.filter((n) => !env[n]);
  if (missing.length > 0)
    throw new Error(
      `${missing.join(", ")} not set (variables of the mobile-ota Environment): the bundle would crash on launch or report no errors.`,
    );
  for (const n of FROM_ENVIRONMENT) merged[n] = env[n];
  return merged;
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const mobile = dirname(require.resolve("../package.json"));
  const { values: o } = parseArgs({
    args: rest,
    options: {
      channel: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      update: { type: "string" },
      runtime: { type: "string" },
      embedded: { type: "boolean" },
      "export-dir": { type: "string", default: "dist" },
      "skip-export": { type: "boolean" },
      "dry-run": { type: "boolean" },
      message: { type: "string" },
      certificate: {
        type: "string",
        default: join(mobile, "certs/certificate.pem"),
      },
    },
  });
  const certificate = () => readFileSync(o.certificate, "utf8");
  const now = () => new Date().toISOString();
  const store = () => awsStore(need(process.env.OTA_BUCKET, "OTA_BUCKET"));
  const { version } = require("../package.json");
  const git = (...a) =>
    execFileSync("git", a, { cwd: mobile, encoding: "utf8" }).trim();

  if (cmd === "publish") {
    const dir = resolve(mobile, o["export-dir"]);
    if (!o["skip-export"]) {
      // The key is not for the export, whose code is the tree's own.
      const env = { ...process.env };
      delete env.OTA_PRIVATE_KEY;
      execFileSync(
        "npx",
        [
          "expo",
          "export",
          "--platform",
          PLATFORM,
          "--output-dir",
          dir,
          "--source-maps",
        ],
        {
          cwd: mobile,
          stdio: ["ignore", 2, "inherit"],
          env: exportEnv(mobile, env),
        },
      );
    }
    const expoClient = JSON.parse(
      execFileSync("npx", ["expo", "config", "--json", "--type", "public"], {
        cwd: mobile,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
      }),
    );
    return publish({
      store: o["dry-run"] ? null : store(),
      channel: o.channel,
      runtimeVersion: resolveRuntime(mobile),
      metadata: JSON.parse(readFileSync(join(dir, "metadata.json"), "utf8")),
      read: (p) => readFileSync(join(dir, p)),
      expoClient,
      privateKey: need(process.env.OTA_PRIVATE_KEY, "OTA_PRIVATE_KEY"),
      certificate: certificate(),
      gitCommit: git("rev-parse", "HEAD"),
      message: o.message,
      now,
      newId: randomUUID,
      dryRun: o["dry-run"],
    });
  }
  if (cmd === "promote") {
    return promote({
      store: store(),
      from: o.from,
      to: o.to,
      updateId: o.update,
      runtimeVersion: o.update ? undefined : resolveRuntime(mobile),
      certificate: certificate(),
      now,
      productionGuard: () =>
        productionRefusal(
          {
            branch: git("rev-parse", "--abbrev-ref", "HEAD"),
            fromTag:
              spawnSync(
                "git",
                ["merge-base", "--is-ancestor", `mobile-v${version}`, "HEAD"],
                { cwd: mobile },
              ).status === 0,
          },
          version,
        ),
    });
  }
  if (cmd === "rollback") {
    return rollback({
      store: store(),
      channel: o.channel,
      runtimeVersion: o.runtime,
      embedded: o.embedded,
      to: o.to,
      privateKey: need(process.env.OTA_PRIVATE_KEY, "OTA_PRIVATE_KEY"),
      certificate: certificate(),
      now,
      newId: randomUUID,
    });
  }
  throw new Error(
    "usage: ota-publish.js publish|promote|rollback (see the header)",
  );
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (result) => console.log(JSON.stringify(result)),
    (err) => {
      console.error(`ota-publish: ${err.message}`);
      process.exit(1);
    },
  );
}

module.exports = {
  assetKey,
  buildManifest,
  channelKey,
  checkedSignature,
  directiveBody,
  exportEnv,
  manifestKey,
  promote,
  publish,
  rollback,
  signBody,
};
