import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { generateKeyPairSync } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// scripts/ota-publish.js run as the workflows run it, in a throwaway copy of
// mobile/ that is a git repository, with `aws` and `npx` stand-ins first on
// PATH that record their arguments and environment. Nothing reaches AWS or Expo.
const SCRIPTS = join(__dirname, "../scripts");
const pair = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const KEY_NAME = "OTA_PRIVATE_KEY";
const UPDATE = "00000000-0000-4000-8000-000000000001";

const STUB = `#!${process.execPath}
const fs = require("node:fs");
const name = require("node:path").basename(process.argv[1]);
const [a, b] = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ name, argv: process.argv.slice(2), env: process.env }) + "\\n");
if (name === "aws") {
  // head-object: not there; cp (a read): not there; put-object: fine.
  if (a === "s3api" && b === "head-object") { console.error("(404) Not Found"); process.exit(254); }
  if (a === "s3") { console.error("(404) NoSuchKey"); process.exit(1); }
  process.exit(0);
}
if (a === "expo" && b === "export") {
  const dir = process.argv[process.argv.indexOf("--output-dir") + 1];
  fs.mkdirSync(dir + "/bundles", { recursive: true });
  fs.writeFileSync(dir + "/bundles/a.hbc", "bytecode");
  fs.writeFileSync(dir + "/metadata.json", JSON.stringify({ fileMetadata: { android: { bundle: "bundles/a.hbc", assets: [] } } }));
} else if (a === "expo") console.log("{}");
else console.log(JSON.stringify({ runtimeVersion: "abc123" }));
`;

let root: string;
let mobile: string;
let log: string;
const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(
    process.execPath,
    [join(mobile, "scripts/ota-publish.js"), ...args],
    {
      cwd: mobile,
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: [join(root, "bin"), process.env.PATH].join(delimiter),
        HOME: root,
        STUB_LOG: log,
        OTA_BUCKET: "bucket",
        ...env,
      },
    },
  );
const calls = (name: string) =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((c) => c.name === name) as {
    argv: string[];
    env: Record<string, string>;
  }[];
const git = (...args: string[]) => {
  const r = spawnSync("git", args, {
    cwd: mobile,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  });
  if (r.status !== 0) throw new Error(r.stderr);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ota-cli-"));
  mobile = join(root, "mobile");
  log = join(root, "stub.log");
  writeFileSync(log, "");
  mkdirSync(join(root, "bin"));
  for (const n of ["aws", "npx"]) {
    writeFileSync(join(root, "bin", n), STUB);
    chmodSync(join(root, "bin", n), 0o755);
  }
  mkdirSync(join(mobile, "scripts"), { recursive: true });
  for (const f of ["ota-publish.js", "check-production-update.js"])
    copyFileSync(join(SCRIPTS, f), join(mobile, "scripts", f));
  copyFileSync(join(__dirname, "../eas.json"), join(mobile, "eas.json"));
  writeFileSync(join(mobile, "package.json"), '{ "version": "1.2.0" }');
  writeFileSync(join(root, "public.pem"), pair.publicKey);
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "release");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("ota-publish.js as the workflows run it", () => {
  // Mutation: read OTA_PRIVATE_KEY from process.env where it is used instead
  // of deleting it at the top of `main`, or pass `env: process.env` to one of
  // the three child processes: the tree's own code then sees the key, or the
  // AWS session, or the `aws` calls lose theirs.
  it("gives no child process the signing key, and only `aws` the AWS session", () => {
    const aws = {
      AWS_ACCESS_KEY_ID: "id",
      AWS_SECRET_ACCESS_KEY: "secret",
      AWS_SESSION_TOKEN: "token",
      AWS_REGION: "ap-southeast-2",
    };
    const r = run(
      [
        "publish",
        "--channel",
        "preview",
        "--profile",
        "production",
        "--export-dir",
        join(root, "dist"),
        "--certificate",
        join(root, "public.pem"),
      ],
      {
        ...aws,
        [KEY_NAME]: pair.privateKey,
        OTA_ASSET_BASE_URL: "https://api.logjam.earth/ota/assets",
        EXPO_PUBLIC_OIDC_ISSUER: "https://issuer.example",
        EXPO_PUBLIC_OIDC_CLIENT_ID: "client",
        EXPO_PUBLIC_SENTRY_DSN: "https://dsn.example",
      },
    );
    expect(r.status, r.stderr).toBe(0);
    const npx = calls("npx");
    // expo export, expo config, expo-updates runtimeversion:resolve.
    expect(npx.map((c) => c.argv.slice(0, 2).join(" "))).toEqual([
      "expo export",
      "expo config",
      "expo-updates runtimeversion:resolve",
    ]);
    for (const c of npx) {
      expect(Object.keys(c.env)).not.toContain(KEY_NAME);
      expect(Object.keys(c.env).filter((n) => n.startsWith("AWS_"))).toEqual(
        [],
      );
      expect(c.env.PATH).toBeTruthy();
    }
    const puts = calls("aws");
    expect(puts.some((c) => c.argv.includes("put-object"))).toBe(true);
    for (const c of puts) {
      expect(c.env.AWS_SESSION_TOKEN).toBe("token");
      expect(Object.keys(c.env)).not.toContain(KEY_NAME);
    }
  });

  // Mutation: replace `productionGuard: () => productionRefusal(...)` in
  // `main` with `() => null`, or read the branch or the tag wrongly (a
  // `fromTag` that is always true, or one that is always false).
  describe("promote to production", () => {
    const promote = () =>
      run([
        "promote",
        "--from",
        "preview",
        "--to",
        "production",
        "--update",
        UPDATE,
        "--certificate",
        join(root, "public.pem"),
      ]);

    it("exits non-zero on a branch that is not the release branch, writing nothing", () => {
      const r = promote();
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/release\/mobile-v1\.2\.0.*on main/);
      expect(calls("aws")).toEqual([]);
    });

    it("exits non-zero on a release branch that does not descend from the tag", () => {
      git("tag", "mobile-v1.2.0");
      git("checkout", "-q", "--orphan", "release/mobile-v1.2.0");
      git("commit", "-q", "-m", "unrelated");
      const r = promote();
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/does not descend from tag mobile-v1\.2\.0/);
      expect(calls("aws")).toEqual([]);
    });

    it("goes on to the bucket from the release branch cut from the tag", () => {
      git("tag", "mobile-v1.2.0");
      git("switch", "-q", "-c", "release/mobile-v1.2.0");
      const r = promote();
      // The bucket stand-in has nothing stored: the refusal is the next step's.
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/Nothing is stored at manifests\//);
      expect(r.stderr).not.toMatch(/Refusing to promote/);
    });
  });
});
