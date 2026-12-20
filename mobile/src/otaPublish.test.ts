import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  assetBase,
  assetKey,
  buildManifest,
  channelKey,
  directiveBody,
  exportEnv,
  manifestKey,
  promote,
  publish,
  rollback,
  signBody,
} from "../scripts/ota-publish";

// Publishing to our own bucket: docs/decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md.
// The key pair is made here and thrown away: the real private key is never in
// the repo (0009).
const pair = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const other = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const BASE = "https://api.logjam.earth/ota/assets";
const RUNTIME = "0de07cd7bcea2c5e40988b3cd574ace7dd889fb8";
const BUNDLE = Buffer.from("hermes bytecode");
const ICON = Buffer.from("png bytes");
const files: Record<string, Buffer> = {
  "_expo/static/js/android/entry-abc.hbc": BUNDLE,
  "assets/aaa": ICON,
  "assets/bbb": ICON,
};
const metadata = {
  fileMetadata: {
    android: {
      bundle: "_expo/static/js/android/entry-abc.hbc",
      assets: [
        { path: "assets/aaa", ext: "png" },
        { path: "assets/bbb", ext: "ttf" },
      ],
    },
  },
};
const read = (p: string) => {
  const f = files[p];
  if (!f) throw new Error(`no ${p}`);
  return f;
};
const sha = (b: Buffer, enc: "hex" | "base64url") =>
  createHash("sha256").update(b).digest(enc);

// An in-memory bucket that records the order of its writes.
function memoryStore() {
  const objects = new Map<string, Buffer>();
  const writes: string[] = [];
  const headers = new Map<string, { contentType?: string; cache?: string }>();
  return {
    objects,
    writes,
    headers,
    has: (k: string) => objects.has(k),
    get: (k: string) => objects.get(k) ?? null,
    put: (
      k: string,
      bytes: Buffer | string,
      contentType?: string,
      cache?: string,
    ) => {
      writes.push(k);
      headers.set(k, { contentType, cache });
      objects.set(k, Buffer.from(bytes));
    },
    json: (k: string) => JSON.parse(objects.get(k)?.toString() ?? "null"),
  };
}

let ids = 0;
const base = {
  runtimeVersion: RUNTIME,
  metadata,
  read,
  expoClient: { name: "Logjam" },
  assetBaseUrl: BASE,
  privateKey: pair.privateKey,
  certificate: pair.publicKey,
  gitCommit: "abc123",
  now: () => "2026-12-20T00:00:00.000Z",
  newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
};

describe("manifest", () => {
  // Mutation: hash the file as hex, or take the key from the sha256, and the
  // client rejects the download or never matches its embedded asset.
  it("describes each asset as expo-updates protocol 1 expects", () => {
    const { manifest, uploads } = buildManifest({
      id: "00000000-0000-4000-8000-000000000001",
      createdAt: "2026-12-20T00:00:00.000Z",
      runtimeVersion: RUNTIME,
      metadata,
      read,
      expoClient: { name: "Logjam" },
      assetBaseUrl: BASE,
    });
    expect(manifest.launchAsset).toEqual({
      hash: sha(BUNDLE, "base64url"),
      key: createHash("md5").update(BUNDLE).digest("hex"),
      fileExtension: ".bundle",
      contentType: "application/javascript",
      url: `${BASE}/${sha(BUNDLE, "hex")}.bundle`,
    });
    expect(manifest.assets).toHaveLength(2);
    expect(manifest.assets[0]).toMatchObject({
      hash: sha(ICON, "base64url"),
      fileExtension: ".png",
      contentType: "image/png",
      url: `${BASE}/${sha(ICON, "hex")}.png`,
    });
    expect(manifest.assets[1].fileExtension).toBe(".ttf");
    expect(manifest).toMatchObject({
      runtimeVersion: RUNTIME,
      metadata: {},
      extra: { expoClient: { name: "Logjam" } },
    });
    // The URL's path is the storage key the bucket serves it from.
    expect(
      uploads.map((u: { key: string }) => `https://api.logjam.earth/${u.key}`),
    ).toEqual([manifest.launchAsset, ...manifest.assets].map((a) => a.url));
  });

  // Mutation: read the iOS entry, or skip the bundle check.
  it("refuses an export with no Android bundle", () => {
    expect(() =>
      buildManifest({
        id: "x",
        createdAt: "x",
        runtimeVersion: RUNTIME,
        metadata: { fileMetadata: { ios: { bundle: "b", assets: [] } } },
        read,
        expoClient: {},
        assetBaseUrl: BASE,
      }),
    ).toThrow(/no android bundle/);
  });

  // Mutation: join with a bare "+", or skip the trailing-slash strip: a variable
  // set with a slash gives `ota/assets//<sha>` URLs, which the api distribution
  // does not map to the bucket's key.
  it("joins the asset base and key with exactly one slash", () => {
    for (const given of [BASE, `${BASE}/`, `${BASE}///`]) {
      expect(assetBase(given)).toBe(BASE);
      const { manifest } = buildManifest({
        id: "x",
        createdAt: "x",
        runtimeVersion: RUNTIME,
        metadata,
        read,
        expoClient: {},
        assetBaseUrl: given,
      });
      expect(manifest.launchAsset.url).toBe(
        `${BASE}/${sha(BUNDLE, "hex")}.bundle`,
      );
    }
  });

  // Mutation: accept any value of OTA_ASSET_BASE_URL: a manifest naming a URL
  // phones cannot fetch (or a plain-http one) is signed and published.
  it("refuses an asset base that is missing or not the https ota/assets path", () => {
    for (const bad of [
      undefined,
      "",
      "https://api.logjam.earth",
      "https://api.logjam.earth/ota",
      "https://api.logjam.earth/ota/assets/x",
      "http://api.logjam.earth/ota/assets",
      "https://api.logjam.earth/ota/assets?x=1",
      "not a url",
    ])
      expect(() => assetBase(bad as string), String(bad)).toThrow(
        /OTA_ASSET_BASE_URL/,
      );
  });
});

describe("signing", () => {
  // Mutation: sign a re-serialised body, a different digest, or a prefix of it.
  it("signs the exact body, verifiable with the public key", () => {
    const body = JSON.stringify({ a: 1, b: [" spaced "] });
    const sig = signBody(body, pair.privateKey);
    expect(
      verify(
        "sha256",
        Buffer.from(body),
        pair.publicKey,
        Buffer.from(sig, "base64"),
      ),
    ).toBe(true);
    expect(
      verify(
        "sha256",
        Buffer.from(`${body} `),
        pair.publicKey,
        Buffer.from(sig, "base64"),
      ),
    ).toBe(false);
  });

  // Mutation: skip the check against the certificate, and an update signed by
  // the wrong key reaches the bucket and is refused by every phone.
  it("uploads nothing when the key does not match the certificate", async () => {
    const store = memoryStore();
    await expect(
      publish({
        ...base,
        store,
        channel: "preview",
        privateKey: other.privateKey,
      }),
    ).rejects.toThrow(/does not match certs\/certificate\.pem/);
    expect(store.writes).toEqual([]);
    await expect(
      rollback({
        ...base,
        store,
        channel: "production",
        embedded: true,
        privateKey: other.privateKey,
      }),
    ).rejects.toThrow(/does not match/);
    expect(store.writes).toEqual([]);
  });

  // Mutation: break the committed certificate or the way it is read: a parse
  // error would then stand in for the mismatch this expects.
  it("checks against the committed certificate", () => {
    const cert = readFileSync(
      join(__dirname, "../certs/certificate.pem"),
      "utf8",
    );
    const store = memoryStore();
    return expect(
      publish({ ...base, store, channel: "preview", certificate: cert }),
    ).rejects.toThrow(/does not match/);
  });
});

describe("publish", () => {
  // Mutation: drop the cache-control argument of an asset's put, or send it
  // for a pointer. The api distribution's CachingOptimized policy takes its
  // TTL from the object (default one day), so an asset without it is
  // refetched daily and a pointer with it would be served stale for a year.
  it("stores assets as immutable with their type, and manifests and pointers uncached", async () => {
    const store = memoryStore();
    const result = await publish({ ...base, store, channel: "preview" });
    const assets = [...store.headers].filter(([k]) =>
      k.startsWith("ota/assets/"),
    );
    expect(assets).toHaveLength(3);
    for (const [, h] of assets)
      expect(h.cache).toBe("public, max-age=31536000, immutable");
    expect(
      Object.fromEntries(
        assets.map(([k, h]) => [k.slice(k.indexOf(".")), h.contentType]),
      ),
    ).toEqual({
      ".bundle": "application/javascript",
      ".png": "image/png",
      ".ttf": "font/ttf",
    });
    for (const k of [
      manifestKey(result.updateId),
      channelKey("preview", RUNTIME, "android"),
    ])
      expect(store.headers.get(k), k).toEqual({
        contentType: "application/json",
        cache: undefined,
      });
  });

  // Mutation: write the pointer before the manifest or the assets, so a phone
  // can read an update whose files are missing.
  it("uploads the assets, then the manifest, then the pointer", async () => {
    const store = memoryStore();
    const result = await publish({ ...base, store, channel: "preview" });
    const id = result.updateId;
    expect(store.writes.slice(-2)).toEqual([
      manifestKey(id),
      channelKey("preview", RUNTIME, "android"),
    ]);
    expect(
      store.writes.filter((k) => k.startsWith("ota/assets/")).sort(),
    ).toEqual(
      [
        assetKey(sha(BUNDLE, "hex"), ".bundle"),
        assetKey(sha(ICON, "hex"), ".png"),
        assetKey(sha(ICON, "hex"), ".ttf"),
      ].sort(),
    );
    // What the API reads: kind, the exact body, a signature that verifies.
    const pointer = store.json(channelKey("preview", RUNTIME, "android"));
    expect(pointer).toMatchObject({
      kind: "manifest",
      updateId: id,
      gitCommit: "abc123",
    });
    expect(
      verify(
        "sha256",
        Buffer.from(pointer.body),
        pair.publicKey,
        Buffer.from(pointer.signature, "base64"),
      ),
    ).toBe(true);
    expect(JSON.parse(pointer.body).id).toBe(id);
    expect(store.json(manifestKey(id))).toEqual(pointer);
  });

  // Mutation: upload an asset whose key exists, and a year-immutable URL
  // could come to serve other bytes.
  it("never overwrites an asset that is already there", async () => {
    const store = memoryStore();
    const key = assetKey(sha(ICON, "hex"), ".png");
    store.objects.set(key, Buffer.from("already"));
    await publish({ ...base, store, channel: "preview" });
    expect(store.writes).not.toContain(key);
    expect(store.objects.get(key)?.toString()).toBe("already");
  });

  // Mutation: drop the production refusal, so a publish skips the preview.
  it("publishes to preview only, and dry-run writes nothing", async () => {
    const store = memoryStore();
    await expect(
      publish({ ...base, store, channel: "production" }),
    ).rejects.toThrow(/promote/);
    const result = await publish({
      ...base,
      store,
      channel: "preview",
      dryRun: true,
    });
    expect(result.uploaded).toBe(0);
    expect(store.writes).toEqual([]);
  });
});

describe("promote and rollback", () => {
  // Mutation: re-sign or re-id on promotion (the production pointer would no
  // longer be the update that was checked on preview), or promote a directive.
  it("points production at the stored update unchanged", async () => {
    const store = memoryStore();
    const { updateId } = await publish({ ...base, store, channel: "preview" });
    const preview = store.json(channelKey("preview", RUNTIME, "android"));
    await promote({
      productionGuard: () => null,
      store,
      from: "preview",
      to: "production",
      runtimeVersion: RUNTIME,
      certificate: pair.publicKey,
      now: base.now,
    });
    const production = store.json(channelKey("production", RUNTIME, "android"));
    expect(production).toMatchObject({
      kind: "manifest",
      body: preview.body,
      signature: preview.signature,
      updateId,
    });
    await promote({
      productionGuard: () => null,
      store,
      from: "preview",
      to: "production",
      updateId,
      certificate: pair.publicKey,
      now: base.now,
    });
    await rollback({
      ...base,
      store,
      channel: "preview",
      runtimeVersion: RUNTIME,
      embedded: true,
    });
    await expect(
      promote({
        productionGuard: () => null,
        store,
        from: "preview",
        to: "production",
        runtimeVersion: RUNTIME,
        certificate: pair.publicKey,
        now: base.now,
      }),
    ).rejects.toThrow(/directive/);
  });

  // Mutation: skip the verify in promote, and a tampered object spreads.
  it("refuses to promote an object whose signature no longer verifies", async () => {
    const store = memoryStore();
    await publish({ ...base, store, channel: "preview" });
    const key = channelKey("preview", RUNTIME, "android");
    store.objects.set(
      key,
      Buffer.from(JSON.stringify({ ...store.json(key), body: "{}" })),
    );
    await expect(
      promote({
        productionGuard: () => null,
        store,
        from: "preview",
        to: "production",
        runtimeVersion: RUNTIME,
        certificate: pair.publicKey,
        now: base.now,
      }),
    ).rejects.toThrow(/does not verify/);
  });

  // Mutation: drop `newerPointer` from promote, or compare `<` for `>`, or
  // ignore --force: a stale --update, or a hotfix running beside a rollback,
  // overwrites what production serves, and the bad update goes live again.
  it("refuses to overwrite a newer update or a rollback, unless forced", async () => {
    const store = memoryStore();
    const at = (iso: string) => ({ ...base, store, now: () => iso });
    const go = (updateId: string, force?: boolean) =>
      promote({
        productionGuard: () => null,
        store,
        from: "preview",
        to: "production",
        updateId,
        certificate: pair.publicKey,
        now: base.now,
        force,
      });
    const old = await publish({
      ...at("2026-12-20T00:00:00.000Z"),
      channel: "preview",
    });
    const newer = await publish({
      ...at("2026-12-20T01:00:00.000Z"),
      channel: "preview",
    });
    await go(newer.updateId);
    // Production serves the newer update: the older one would reach no phone.
    await expect(go(old.updateId)).rejects.toThrow(/after update/);
    expect(
      store.json(channelKey("production", RUNTIME, "android")),
    ).toMatchObject({ updateId: newer.updateId });
    await go(old.updateId, true);
    expect(
      store.json(channelKey("production", RUNTIME, "android")),
    ).toMatchObject({ updateId: old.updateId });

    // A rollback made after the update was published stays.
    await rollback({
      ...at("2026-12-20T02:00:00.000Z"),
      channel: "production",
      runtimeVersion: RUNTIME,
      embedded: true,
    });
    await expect(go(newer.updateId)).rejects.toThrow(/rollback/);
    await go(newer.updateId, true);
    // A rollback, then an update published after it, is the normal hotfix.
    await rollback({
      ...at("2026-12-20T03:00:00.000Z"),
      channel: "production",
      runtimeVersion: RUNTIME,
      embedded: true,
    });
    const fix = await publish({
      ...at("2026-12-20T04:00:00.000Z"),
      channel: "preview",
    });
    await go(fix.updateId);
    expect(
      store.json(channelKey("production", RUNTIME, "android")),
    ).toMatchObject({ updateId: fix.updateId });
  });

  // Mutation: make the commitTime a constant, drop the type, or sign nothing.
  it("rolls back to the embedded bundle with a signed directive", async () => {
    const store = memoryStore();
    await rollback({
      ...base,
      store,
      channel: "production",
      runtimeVersion: RUNTIME,
      embedded: true,
    });
    const object = store.json(channelKey("production", RUNTIME, "android"));
    expect(object.kind).toBe("directive");
    expect(JSON.parse(object.body)).toEqual({
      type: "rollBackToEmbedded",
      parameters: { commitTime: "2026-12-20T00:00:00.000Z" },
    });
    expect(object.body).toBe(directiveBody("2026-12-20T00:00:00.000Z"));
    expect(
      verify(
        "sha256",
        Buffer.from(object.body),
        pair.publicKey,
        Buffer.from(object.signature, "base64"),
      ),
    ).toBe(true);
  });

  // Mutation: point the channel at the old manifest as it is: a phone on a
  // newer update never loads an older createdAt, so nothing would change.
  it("republishes an earlier update under a new id and a later createdAt", async () => {
    const store = memoryStore();
    const first = await publish({
      ...base,
      store,
      channel: "preview",
      now: () => "2026-12-01T00:00:00.000Z",
    });
    await rollback({
      ...base,
      store,
      channel: "production",
      runtimeVersion: RUNTIME,
      to: first.updateId,
    });
    const object = store.json(channelKey("production", RUNTIME, "android"));
    const body = JSON.parse(object.body);
    expect(body.id).not.toBe(first.updateId);
    expect(body.createdAt).toBe("2026-12-20T00:00:00.000Z");
    expect(body.launchAsset).toEqual(
      JSON.parse(store.json(manifestKey(first.updateId)).body).launchAsset,
    );
    expect(store.json(manifestKey(body.id))).toEqual(object);
    // Another runtime's update is not this one's to restore.
    await expect(
      rollback({
        ...base,
        store,
        channel: "production",
        runtimeVersion: "f".repeat(40),
        to: first.updateId,
      }),
    ).rejects.toThrow(/runtime/);
    await expect(
      rollback({
        ...base,
        store,
        channel: "production",
        runtimeVersion: RUNTIME,
      }),
    ).rejects.toThrow(/--embedded or --to/);
  });
});

describe("keys", () => {
  // Mutation: loosen any pattern in SAFE: a segment with a slash, a dot
  // segment or an upper-case channel would write outside its prefix or be a
  // key the endpoint refuses.
  it("refuses a channel, runtime, platform or id that is not safe in a key", () => {
    expect(channelKey("preview", RUNTIME, "android")).toBe(
      `channels/preview/${RUNTIME}/android.json`,
    );
    for (const bad of [
      "",
      "..",
      ".",
      "a/b",
      "Prod",
      "a b",
      "-x",
      "a\nb",
      "x".repeat(33),
    ])
      expect(() => channelKey(bad, RUNTIME, "android"), bad).toThrow(
        /Refusing/,
      );
    for (const bad of ["", "..", "../x", "a/b", "a b", "x".repeat(65)])
      expect(() => channelKey("preview", bad, "android"), bad).toThrow(
        /Refusing/,
      );
    expect(() => channelKey("preview", RUNTIME, "web")).toThrow(/Refusing/);
    expect(() => manifestKey("../channels/x")).toThrow(/Refusing/);
    expect(() => assetKey("abc", ".png")).toThrow(/Refusing/);
    expect(() => assetKey(sha(ICON, "hex"), "/../x")).toThrow(/Refusing/);
  });
});

describe("the publish role's policy", () => {
  const source = readFileSync(
    join(__dirname, "../scripts/ota-publish.js"),
    "utf8",
  );

  // Mutation: add a delete-object, `s3 rm`, `s3 sync` or list call, or drop
  // the base-URL check from `publish`. The logjam-ota-publish role (ADR 0057,
  // infra/terraform/envs/prod/ota.tf) gets and puts objects and deletes
  // nothing, so such a call fails only on the first real publish.
  it("calls only head-object, put-object and a cp read, and needs the asset base", () => {
    const calls = [...source.matchAll(/"(s3api|s3)",\s*"([a-z-]+)"/g)].map(
      (m) => `${m[1]} ${m[2]}`,
    );
    expect(new Set(calls)).toEqual(
      new Set(["s3api head-object", "s3api put-object", "s3 cp"]),
    );
    expect(source).toMatch(/assetBase\(process\.env\.OTA_ASSET_BASE_URL\)/);
  });
});

describe("export environment", () => {
  const full = {
    EXPO_PUBLIC_OIDC_ISSUER: "https://issuer.example",
    EXPO_PUBLIC_OIDC_CLIENT_ID: "client",
    EXPO_PUBLIC_SENTRY_DSN: "https://dsn.example",
  };
  const mobile = join(__dirname, "..");

  // Mutation: drop a name from FROM_ENVIRONMENT, and a bundle without it is
  // published: it throws on every launch (OIDC) or reports no crash (Sentry).
  it("refuses to bundle without the sign-in and Sentry values", () => {
    expect(exportEnv(mobile, full).EXPO_PUBLIC_OIDC_ISSUER).toBe(
      full.EXPO_PUBLIC_OIDC_ISSUER,
    );
    for (const name of Object.keys(full)) {
      const { [name]: _gone, ...rest } = full as Record<string, string>;
      void _gone;
      expect(() => exportEnv(mobile, rest)).toThrow(new RegExp(name));
      expect(() => exportEnv(mobile, { ...rest, [name]: "" })).toThrow(
        new RegExp(name),
      );
    }
  });

  // Mutation: pass the runner's EXPO_PUBLIC_* through, or read the preview
  // profile for a production export: a bundle then embeds a value no EAS
  // build of it carries (a fake sign-in, a simulated region).
  it("gives the export only the profile's and the Environment's EXPO_PUBLIC values", () => {
    const out = exportEnv(
      mobile,
      { ...full, EXPO_PUBLIC_FAKE_SUB: "alice", PATH: "/bin" },
      "production",
    );
    expect(out.EXPO_PUBLIC_FAKE_SUB).toBeUndefined();
    expect(out.PATH).toBe("/bin");
    expect(out.EXPO_PUBLIC_AUTH_MODE).toBe("oidc");
    expect(out.LOGJAM_UPDATE_CHANNEL).toBe("production");
    expect(exportEnv(mobile, full).LOGJAM_UPDATE_CHANNEL).toBe("preview");
    expect(() => exportEnv(mobile, full, "development")).toThrow(/profile/);
  });

  // Mutation: let the runner's environment override eas.json's API URL.
  it("takes the API and web URLs from eas.json's preview profile", () => {
    expect(
      exportEnv(mobile, {
        ...full,
        EXPO_PUBLIC_API_URL: "http://127.0.0.1:8080",
      }).EXPO_PUBLIC_API_URL,
    ).toBe("https://api.logjam.earth");
  });
});
