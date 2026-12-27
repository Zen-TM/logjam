import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { getPrebuildConfigAsync } from "@expo/prebuild-config";
import { compileModsAsync } from "expo/config-plugins";
import { afterEach, describe, expect, it } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withUpdateChannel = require("../plugins/withUpdateChannel");

// Where a build's phones look for updates, and which channel they ask for:
// docs/decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md.
const root = join(__dirname, "..");
const json = (file: string) =>
  JSON.parse(readFileSync(join(root, file), "utf8")) as Record<string, any>;

// The meta-data a prebuild would write into AndroidManifest.xml, with every
// plugin of app.json applied in its order (introspection: no files written).
async function manifestMeta() {
  const { exp } = await getPrebuildConfigAsync(root, {
    platforms: ["android"],
  });
  const out = await compileModsAsync(exp, {
    projectRoot: root,
    platforms: ["android"],
    introspect: true,
  });
  const meta: { $: Record<string, string> }[] =
    out._internal?.modResults.android.manifest.manifest.application[0][
      "meta-data"
    ];
  return Object.fromEntries(
    meta.map((m) => [m.$["android:name"], m.$["android:value"]]),
  );
}
const HEADERS =
  "expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY";

const saved = { ...process.env };
afterEach(() => {
  for (const k of ["LOGJAM_UPDATE_CHANNEL", "EAS_BUILD", "LOGJAM_APP_VARIANT"])
    delete process.env[k];
  Object.assign(process.env, saved);
});

describe("update channel", () => {
  // Mutation: list the plugin after "expo-updates" in app.json, whose own mod
  // then removes the header it finds no `updates.requestHeaders` for; or
  // write a different header name, and the endpoint answers every phone 400;
  // or set `updates.checkAutomatically` to ON_LOAD/NEVER: the launch waits on
  // the update server again, or a crashing update is never replaced.
  it.each(["preview", "production"])(
    "puts the %s channel in the build's manifest, and the endpoint's URL",
    async (channel) => {
      process.env.LOGJAM_UPDATE_CHANNEL = channel;
      const meta = await manifestMeta();
      expect(meta[HEADERS]).toBe(
        JSON.stringify({ "expo-channel-name": channel }),
      );
      expect(meta["expo.modules.updates.EXPO_UPDATE_URL"]).toBe(
        "https://api.logjam.earth/ota/manifest",
      );
      // No check at launch (dailyUpdateCheck.ts makes it), but expo-updates'
      // crash recovery may still fetch a fix.
      expect(meta["expo.modules.updates.EXPO_UPDATES_CHECK_ON_LAUNCH"]).toBe(
        "ERROR_RECOVERY_ONLY",
      );
      expect(meta["expo.modules.updates.CODE_SIGNING_CERTIFICATE"]).toContain(
        "BEGIN CERTIFICATE",
      );
    },
  );

  // Mutation: drop the EAS_BUILD refusal: a store build with no channel
  // compiles, then never receives an update.
  it("refuses an EAS build with no channel, and a local build carries none", async () => {
    process.env.EAS_BUILD = "true";
    expect(() => withUpdateChannel({ name: "x", slug: "x" })).toThrow(
      /LOGJAM_UPDATE_CHANNEL is not set/,
    );
    delete process.env.EAS_BUILD;
    expect((await manifestMeta())[HEADERS]).toBeUndefined();
  });

  // Mutation: drop the dev-variant early return: a dev build on EAS would
  // be refused, or carry a channel it never reads.
  it("leaves the dev variant alone", async () => {
    process.env.LOGJAM_APP_VARIANT = "dev";
    process.env.EAS_BUILD = "true";
    expect(() => withUpdateChannel({ name: "x", slug: "x" })).not.toThrow();
    process.env.LOGJAM_UPDATE_CHANNEL = "preview";
    expect((await manifestMeta())[HEADERS]).toBeUndefined();
  });

  // Mutation: restore `channel` in a profile, or give a profile another
  // channel's name: EAS Build ignores `channel` for a URL that is not
  // u.expo.dev, so it would say nothing and the build would never update.
  it("names each EAS profile's channel in its env, once", () => {
    const { build } = json("eas.json");
    const env = (name: string): Record<string, string> => ({
      ...(build[build[name].extends]?.env ?? {}),
      ...build[name].env,
    });
    for (const name of ["development", "preview", "production"]) {
      expect(env(name).LOGJAM_UPDATE_CHANNEL, name).toBe(name);
      expect(build[name].channel, name).toBeUndefined();
    }
  });

  // Mutation: read LOGJAM_UPDATE_CHANNEL in app.config.ts or app.json (an
  // `updates.requestHeaders`): the fingerprint is the runtime version, so an
  // update published with no channel would match no build.
  it("is no part of the native fingerprint", () => {
    const fingerprint = (channel?: string) =>
      execFileSync(
        process.execPath,
        [
          "-e",
          `require("@expo/fingerprint").createProjectHashAsync(process.cwd(), { platforms: ["android"], silent: true }).then((h) => console.log(h.hash ?? h))`,
        ],
        {
          cwd: root,
          env: { ...process.env, LOGJAM_UPDATE_CHANNEL: channel },
          encoding: "utf8",
        },
      ).trim();
    const none = fingerprint();
    expect(none).toMatch(/^[0-9a-f]{40}$/);
    expect(fingerprint("preview")).toBe(none);
    expect(fingerprint("production")).toBe(none);
  }, 60_000);

  // Mutation: point the URL back at u.expo.dev, or drop the signing keys.
  it("keeps the signed endpoint in the config", () => {
    const { updates } = json("app.json").expo;
    expect(updates.url).toBe("https://api.logjam.earth/ota/manifest");
    expect(updates.codeSigningCertificate).toBe("./certs/certificate.pem");
    expect(updates.codeSigningMetadata).toEqual({
      keyid: "main",
      alg: "rsa-v1_5-sha256",
    });
  });
});
