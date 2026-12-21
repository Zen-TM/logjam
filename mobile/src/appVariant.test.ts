import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import appConfig from "../app.config";
import packageJson from "../package.json";

type Config = Parameters<typeof appConfig>[0]["config"];

const appJson = JSON.parse(
  readFileSync(join(__dirname, "../app.json"), "utf8"),
) as { expo: Config };

const resolve = (env: Record<string, string | undefined>) => {
  vi.stubEnv("GOOGLE_SERVICES_JSON", undefined);
  vi.stubEnv("LOGJAM_APP_VARIANT", undefined);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  return appConfig({ config: appJson.expo } as Parameters<typeof appConfig>[0]);
};

afterEach(() => vi.unstubAllEnvs());

// LOGJAM_APP_VARIANT=dev builds an app that installs beside Logjam GPS, on a
// phone that holds the user's real places. Anything it shares with Logjam GPS
// (the application id, a URL scheme) lets one replace or answer for the other.
describe("app variant", () => {
  // Mutation: make any dev-only field unconditional in app.config.ts.
  it("is exactly app.json plus the version when no variant is set", () => {
    expect(JSON.stringify(resolve({}))).toBe(
      JSON.stringify({
        ...appJson.expo,
        version: packageJson.version,
      }),
    );
  });

  // Mutation: stop dropping codeSigningCertificate in app.config.ts. Metro then
  // fails every dev client request for want of the signing key (the emulator
  // smoke check, mobile-emulator.yml, goes red).
  it("dev is not code-signed, the real app is", () => {
    expect(resolve({}).updates?.codeSigningCertificate).toBeDefined();
    const dev = resolve({ LOGJAM_APP_VARIANT: "dev" });
    expect(dev.updates?.codeSigningCertificate).toBeUndefined();
    expect(dev.updates?.codeSigningMetadata).toBeUndefined();
    expect(dev.updates?.url).toBe(appJson.expo.updates?.url);
  });

  // Mutation: drop any one of the dev overrides in app.config.ts.
  it("dev changes the id, the name and every scheme together", () => {
    const real = resolve({});
    const dev = resolve({ LOGJAM_APP_VARIANT: "dev" });

    expect(dev.android?.package).toBe("earth.logjam.gps.dev");
    expect(dev.ios?.bundleIdentifier).toBe("earth.logjam.gps.dev");
    expect(dev.name).toBe("Logjam Dev");
    expect(dev.scheme).toBe("logjamdev");
    expect(dev.plugins).toContainEqual([
      "expo-dev-client",
      { addGeneratedScheme: false },
    ]);
    expect(dev.plugins).not.toContain("expo-dev-client");

    // Nothing else moves: the same native build, under another identity.
    const identity = ({
      name,
      scheme,
      ios,
      android,
      plugins,
      updates,
      ...rest
    }: Config) => ({
      // Code signing is the one update setting that differs, tested below.
      updates: {
        ...updates,
        codeSigningCertificate: null,
        codeSigningMetadata: null,
      },
      ...rest,
      ios: { ...ios, bundleIdentifier: null },
      android: { ...android, package: null },
      plugins: plugins?.filter(
        (plugin) =>
          (Array.isArray(plugin) ? plugin[0] : plugin) !== "expo-dev-client",
      ),
    });
    expect(identity(dev)).toEqual(identity(real));
  });

  // The Firebase file names the real application id only; the Gradle plugin
  // fails the build for any other.
  it("dev leaves google-services.json out", () => {
    const env = { GOOGLE_SERVICES_JSON: "/somewhere/google-services.json" };
    expect(resolve(env).android?.googleServicesFile).toBe(
      env.GOOGLE_SERVICES_JSON,
    );
    expect(
      resolve({ ...env, LOGJAM_APP_VARIANT: "dev" }).android,
    ).not.toHaveProperty("googleServicesFile");
  });

  // Every Maestro flow drives the dev variant: a phone that holds the real
  // Logjam GPS has only that one, and a flow under the real id fails there.
  // Mutation: set one flow's appId back to earth.logjam.gps.
  it("every Maestro flow opens the dev variant", () => {
    const dev = resolve({ LOGJAM_APP_VARIANT: "dev" });
    const flows = ["../e2e", "../maestro"].flatMap((dir) =>
      readdirSync(join(__dirname, dir))
        .filter((name) => name.endsWith(".yaml"))
        .map((name) => join(__dirname, dir, name)),
    );
    expect(flows.length).toBeGreaterThanOrEqual(6);
    let links = 0;
    for (const flow of flows) {
      const text = readFileSync(flow, "utf8");
      expect(text.split("\n"), flow).toContain(
        `appId: ${dev.android?.package}`,
      );
      for (const [, link] of text.matchAll(/openLink:\s*(\S+)/g)) {
        expect(link, flow).toMatch(new RegExp(`^"${dev.scheme}://`));
        links++;
      }
    }
    expect(links).toBeGreaterThanOrEqual(8);
  });

  // signin.yaml types the test password, which Maestro writes into its log;
  // signin.sh keeps that log in a directory it deletes.
  // Mutation: drop --test-output-dir from signin.sh.
  it("signin.sh keeps Maestro's log out of ~/.maestro", () => {
    const script = readFileSync(join(__dirname, "../e2e/signin.sh"), "utf8");
    expect(script).toMatch(
      /maestro test .*--debug-output "\$out" --test-output-dir "\$out"/,
    );
    expect(script).toContain(`trap 'rm -rf "$out"' EXIT`);
  });

  // A typo that fell back to the real id would install over Logjam GPS.
  it("refuses a variant it does not know", () => {
    expect(() => resolve({ LOGJAM_APP_VARIANT: "development" })).toThrow(
      /LOGJAM_APP_VARIANT/,
    );
  });
});
