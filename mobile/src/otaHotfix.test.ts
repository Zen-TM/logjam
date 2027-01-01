import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  actorRefusal,
  gateRefusal,
  latestRelease,
  planCheckRefusal,
  planComment,
  planRefusal,
  SCHEMA_FILES,
  schemaLines,
} from "../scripts/ota-hotfix";

// The automated OTA hotfix lane: docs/operations/mobile-release.md, and
// docs/decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md.
describe("OTA hotfix plan", () => {
  // Mutation: compare versions as strings, or let a release candidate through.
  it("targets the newest release tag, never a candidate", () => {
    expect(
      latestRelease([
        "mobile-v0.9.0",
        "mobile-v0.10.0",
        "mobile-v0.10.1-rc.1",
        "maplibre-android-v1.0.0",
      ]),
    ).toBe("0.10.0");
    expect(latestRelease(["mobile-v1.0.0-rc.1", ""])).toBeNull();
  });

  const ok = {
    version: "1.2.0",
    changed: ["mobile/src/a.ts"],
    pick: "ok" as const,
    baseRuntime: "abc",
    patchedRuntime: "abc",
  };

  it("lets a clean JavaScript-only fix through", () => {
    expect(planRefusal(ok)).toBeNull();
    expect(planRefusal({ ...ok, changed: ["shared/src/a.ts"] })).toBeNull();
  });

  // Mutation: drop any one condition in planRefusal.
  it("refuses what an update must not carry", () => {
    expect(planRefusal({ ...ok, version: null })).toMatch(/no build/);
    expect(
      planRefusal({ ...ok, changed: ["mobile/src/a.ts", "api/src/b.ts"] }),
    ).toMatch(/api\/src\/b\.ts/);
    expect(planRefusal({ ...ok, changed: ["frontend/src/a.ts"] })).toMatch(
      /nothing under mobile/,
    );
    expect(planRefusal({ ...ok, pick: "empty" })).toMatch(/already has/);
    expect(planRefusal({ ...ok, pick: ["mobile/src/a.ts"] })).toMatch(
      /mobile\/src\/a\.ts conflict/,
    );
    expect(planRefusal({ ...ok, patchedRuntime: "def" })).toMatch(
      /needs a release/,
    );
  });

  // Mutation: post the go-ahead when the plan or the smoke failed.
  it("promises a publish only when every check passed", () => {
    const plan = {
      version: "1.2.0",
      runtime: "abc",
      refusal: "",
      plan: "success",
      smoke: "success",
      runUrl: "https://example.invalid/run",
    };
    expect(planComment(plan)).toMatch(
      /^<!-- ota-plan -->\nOn merge.*1\.2\.0.*abc/,
    );
    expect(planComment({ ...plan, refusal: "No tag." })).toMatch(
      /Can't publish.*No tag\./,
    );
    expect(planComment({ ...plan, plan: "failure" })).toMatch(/Can't publish/);
    expect(planComment({ ...plan, smoke: "cancelled" })).toMatch(/Maestro/);
  });

  // Mutation: check only github.actor, or only github.triggering_actor.
  it("lets only the owner publish or roll back, re-runs included", () => {
    const owner = "maintainer";
    expect(
      actorRefusal({ actor: owner, triggeringActor: owner, owner }),
    ).toBeNull();
    expect(
      actorRefusal({ actor: "writer", triggeringActor: owner, owner }),
    ).toMatch(/writer started this run/);
    expect(
      actorRefusal({ actor: owner, triggeringActor: "writer", owner }),
    ).toMatch(/writer started this run/);
  });

  // Mutation: let a missing actor or owner through (a dropped or misspelt
  // env line in a workflow), or skip the plan check when CHECK_RUNS is unset.
  it("refuses when the gate is missing what it decides on", () => {
    expect(
      actorRefusal({
        actor: undefined,
        triggeringActor: undefined,
        owner: undefined,
      }),
    ).not.toBeNull();
    expect(
      actorRefusal({ actor: "", triggeringActor: "", owner: "" }),
    ).not.toBeNull();
    const owner = { ACTOR: "o", TRIGGERING_ACTOR: "o", OWNER: "o" };
    expect(gateRefusal("rollback", owner)).toBeNull();
    expect(gateRefusal("publish", owner)).toMatch(/no ota-plan check runs/);
    expect(
      gateRefusal("publish", { ...owner, CHECK_RUNS: "runs.json" }),
    ).toMatch(/no ota-plan check runs/);
    expect(gateRefusal("", owner)).toMatch(/Unknown gate/);
    const runs = JSON.stringify([
      {
        name: "ota-plan",
        app: { id: 15368 },
        conclusion: "success",
        started_at: "2026-11-07T01:00:00Z",
      },
    ]);
    expect(
      gateRefusal(
        "publish",
        { ...owner, CHECK_RUNS: "runs.json", HEAD: "abc" },
        () => runs,
      ),
    ).toBeNull();
    expect(
      gateRefusal(
        "publish",
        { ...owner, ACTOR: "w", CHECK_RUNS: "runs.json", HEAD: "abc" },
        () => runs,
      ),
    ).toMatch(/w started/);
  });

  // Mutation: print a path as git gives it under -z, newline and all.
  it("keeps every refusal on one line", () => {
    const evil = "api/a\nrefusal=\nz";
    expect(
      planRefusal({ ...ok, changed: ["mobile/src/a.ts", evil] }),
    ).not.toMatch(/\n/);
    expect(planRefusal({ ...ok, pick: [evil] })).not.toMatch(/\n/);
  });

  // Mutation: drop the app filter or the skipped filter, sort by
  // started_at or completed_at, or let a run with no conclusion through.
  it("publishes only on GitHub Actions' latest finished ota-plan pass", () => {
    // Ids rise in the order the runs are made here, as GitHub's do.
    let made = 0;
    const run = (
      conclusion: string | null,
      started_at: string | null,
      app = 15368,
    ) => ({
      id: ++made,
      name: "ota-plan",
      app: { id: app },
      conclusion,
      started_at,
      // As GitHub reports it: none until the run finishes.
      completed_at: conclusion ? started_at : null,
    });
    const pass = run("success", "2026-11-07T01:00:00Z");
    expect(planCheckRefusal([pass], "abc")).toBeNull();
    expect(planCheckRefusal([], "abc")).toMatch(/abc is missing/);
    expect(
      planCheckRefusal([pass, run("skipped", "2026-11-07T02:00:00Z")], "abc"),
    ).toBeNull();
    expect(
      planCheckRefusal([run("failure", "2026-11-07T00:00:00Z", 999)], "abc"),
    ).toMatch(/missing/);
    expect(
      planCheckRefusal(
        [
          run("failure", "2026-11-07T00:00:00Z"),
          run("success", "2026-11-07T00:00:00Z", 999),
        ],
        "abc",
      ),
    ).toMatch(/failure/);
    // A re-run in progress has started but not finished.
    expect(
      planCheckRefusal([pass, run(null, "2026-11-07T02:00:00Z")], "abc"),
    ).toMatch(/still running/);
    expect(planCheckRefusal([pass, run(null, null)], "abc")).toMatch(
      /still running/,
    );
    // A run cancelled before it started, with no start time or the time it
    // was cancelled, does not outrank the run that replaced it.
    const superseded = [
      run("cancelled", null),
      run("cancelled", "2026-11-07T09:00:00Z"),
    ];
    expect(
      planCheckRefusal(
        [...superseded, run("success", "2026-11-07T03:00:00Z")],
        "abc",
      ),
    ).toBeNull();
    // The newest run stopped by hand refuses, whatever passed before it.
    expect(
      planCheckRefusal([pass, run("cancelled", "2026-11-07T00:30:00Z")], "abc"),
    ).toMatch(/cancelled/);
  });

  // Mutation: drop the gate call from either workflow, move it after the step
  // that publishes or rolls back, drop its `exit 1`, its CHECK_RUNS or HEAD,
  // an actor env line, or an actor clause from either job's `if:`.
  it("runs the gate before every publish and rollback", () => {
    const workflow = (name: string) =>
      readFileSync(join(__dirname, "../../.github/workflows", name), "utf8");
    const actorEnv = [
      "ACTOR: ${{ github.actor }}",
      "TRIGGERING_ACTOR: ${{ github.triggering_actor }}",
      "OWNER: ${{ github.repository_owner }}",
    ];
    const owner =
      "github.actor == github.repository_owner && github.triggering_actor == github.repository_owner";
    const between = (text: string, from: string, to: string) => {
      const start = text.indexOf(from);
      const end = text.indexOf(to, start);
      expect(start, from).toBeGreaterThan(-1);
      expect(end, to).toBeGreaterThan(start);
      return text.slice(start, end);
    };

    const hotfix = workflow("ota-hotfix.yml");
    const find = between(hotfix, "\n  find:\n", "\n  publish:\n");
    for (const line of actorEnv) expect(find).toContain(line);
    const gated = between(
      find,
      'refusal=$(CHECK_RUNS="$RUNNER_TEMP/runs.json" HEAD="$head" node mobile/scripts/ota-hotfix.js gate publish)',
      'echo "pr=$number"',
    );
    expect(gated).toMatch(/if \[ -n "\$refusal" \]; then[^]*exit 1\n {10}fi\n/);
    const publishIf = between(hotfix, "\n  publish:\n", "runs-on:");
    expect(publishIf.replace(/\s+/g, " ")).toContain(
      `needs.find.outputs.pr != '' && ${owner}`,
    );

    const rollback = workflow("ota-rollback.yml");
    expect(between(rollback, "\n  rollback:\n", "runs-on:")).toContain(
      `if: ${owner}\n`,
    );
    const step = between(
      rollback,
      "- name: Only the owner rolls back",
      "node mobile/scripts/ota-publish.js rollback",
    );
    for (const line of actorEnv) expect(step).toContain(line);
    expect(step).toContain(
      'refusal=$(node mobile/scripts/ota-hotfix.js gate rollback)\n          if [ -n "$refusal" ]; then echo "::error::$refusal"; exit 1; fi\n',
    );

    // The preview lane is the owner's too, and reaches no other channel.
    const preview = workflow("ota-preview.yml");
    expect(between(preview, "\n  publish:\n", "runs-on:")).toContain(
      `if: ${owner}\n`,
    );
    const previewGate = between(
      preview,
      "- name: Only the owner publishes",
      "node scripts/ota-publish.js publish",
    );
    for (const line of actorEnv) expect(previewGate).toContain(line);
    expect(previewGate).toContain(
      'refusal=$(node mobile/scripts/ota-hotfix.js gate rollback)\n          if [ -n "$refusal" ]; then echo "::error::$refusal"; exit 1; fi\n',
    );
    expect(preview).toContain("publish --channel preview ");
    expect(preview.replace(/^\s*#.*$/gm, "")).not.toMatch(/production|promote/);
  });

  // The signing key and the bucket's role are the Environment's, and the key
  // is in one step's environment: a step that runs the tree's own code (npm ci,
  // expo export in the hotfix, which the publish step runs) must not see it.
  // Mutation: set OTA_PRIVATE_KEY at the job's or workflow's `env:`, or give
  // the AWS step a role from anywhere but the Environment's variable.
  it("gives the signing key to the publishing step alone", () => {
    for (const name of [
      "ota-hotfix.yml",
      "ota-preview.yml",
      "ota-rollback.yml",
    ]) {
      const text = readFileSync(
        join(__dirname, "../../.github/workflows", name),
        "utf8",
      );
      const uses = text.match(
        /OTA_PRIVATE_KEY: \$\{\{ secrets\.OTA_PRIVATE_KEY \}\}/g,
      );
      expect(uses, name).toHaveLength(1);
      // Its line is indented as a step's env (10 spaces), not a job's (6).
      expect(text, name).toMatch(/\n {10}OTA_PRIVATE_KEY: /);
      expect(text, name).toContain(
        "role-to-assume: ${{ vars.OTA_AWS_ROLE_ARN }}",
      );
      expect(text, name).not.toMatch(/EXPO_TOKEN|eas update|eas-cli/);
    }
  });

  // Mutation: drop OTA_ASSET_BASE_URL from a publishing step (the script then
  // refuses on the first real publish), take it from anywhere but the
  // Environment's variable, or publish the hotfix's bundle with the preview
  // profile: it is promoted to production, so it must embed what a production
  // build does.
  it("gives each publishing step the asset URL, and the hotfix the production profile", () => {
    const publishes = (name: string) => {
      const text = readFileSync(
        join(__dirname, "../../.github/workflows", name),
        "utf8",
      );
      const start = text.indexOf("- name: Publish to preview");
      const end = text.indexOf("node scripts/ota-publish.js publish", start);
      expect(start, name).toBeGreaterThan(-1);
      expect(end, name).toBeGreaterThan(start);
      const step = text.slice(start, end);
      expect(step, name).toContain(
        "OTA_ASSET_BASE_URL: ${{ vars.OTA_ASSET_BASE_URL }}",
      );
      return text;
    };
    expect(publishes("ota-hotfix.yml")).toContain(
      "publish --channel preview --profile production ",
    );
    expect(publishes("ota-preview.yml")).not.toContain("--profile production");
  });

  // `ota-plan` is a required check, and the ruleset reads the newest check of
  // that name: a skipped one passes, and a job has no check until the jobs it
  // `needs` finish. So the plan runs on every event while the label is on
  // (were it to skip on some, as it once did when another label was added,
  // that event would turn a red plan green), one run at a time, and the
  // `ota-plan` job has no `needs`: it starts with the run and waits for
  // `verdict`, so a plan in progress shows as one.
  // Mutation: add an event test such as `github.event.action != 'labeled'` to
  // the plan's `if:`, drop `opened` or `unlabeled` from the trigger, put
  // anything but the PR number in the concurrency group, give the `ota-plan`
  // job a `needs:`, drop its `actions: read`, or have it pass on anything but
  // verdict's success.
  it("plans on every event while the label is on, and shows as running until the verdict", () => {
    const plan = readFileSync(
      join(__dirname, "../../.github/workflows/ota-plan.yml"),
      "utf8",
    );
    const labelled =
      "    if: contains(github.event.pull_request.labels.*.name, 'ota-hotfix')\n    runs-on:";
    expect(plan).toContain(
      "    types: [opened, reopened, synchronize, labeled, unlabeled]\n",
    );
    expect(plan).toContain(`\n  plan:\n${labelled}`);
    expect(plan).toContain(
      "concurrency:\n  group: ota-plan-${{ github.event.pull_request.number }}\n  cancel-in-progress: true\n",
    );
    expect(plan).toContain(
      "\n  verdict:\n    needs: [plan, smoke]\n    if: ${{ !cancelled() && needs.plan.result != 'skipped' }}\n",
    );
    const reporter = plan.slice(plan.indexOf(`\n  ota-plan:\n${labelled}`));
    expect(reporter.startsWith("\n  ota-plan:\n")).toBe(true);
    expect(reporter).not.toMatch(/^ {4}needs:/m);
    // Without it every request for the run's jobs is refused.
    expect(reporter).toContain("    permissions:\n      actions: read\n");
    expect(reporter).toContain(
      'select(.name == "verdict" and .status == "completed") | .conclusion] | last // empty',
    );
    expect(reporter.trimEnd().endsWith('[ "$verdict" = success ]')).toBe(true);

    // The step's own filter, over job lists as GitHub returns them: nothing
    // until `verdict` has completed, then its conclusion.
    // Mutation: drop `.status == "completed"`, or select another job's name.
    const filter = /--jq '([^']+)'/.exec(reporter)?.[1] ?? "";
    const read = (...jobs: object[]) =>
      execFileSync("jq", ["-r", filter], {
        input: JSON.stringify({ jobs }),
        encoding: "utf8",
      }).trim();
    const job = (name: string, status: string, conclusion: string | null) => ({
      name,
      status,
      conclusion,
    });
    expect(read(job("plan", "completed", "success"))).toBe("");
    expect(read(job("verdict", "in_progress", null))).toBe("");
    expect(
      read(
        job("smoke / emulator", "completed", "success"),
        job("verdict", "completed", "failure"),
      ),
    ).toBe("failure");
    expect(read(job("verdict", "completed", "success"))).toBe("success");
  });
});

// What the schema refusal reads, against this tree's own sources.
describe("ota-hotfix.js schema check", () => {
  const mobile = join(__dirname, "..");
  const lines = (file: string) =>
    schemaLines(readFileSync(join(mobile, file), "utf8"))
      .split("\n")
      .filter(Boolean);

  // Mutation: drop SCHEMA_VERSION or user_version from SCHEMA_STATEMENT, or
  // move a SCHEMA_FILES entry without updating the list.
  it("sees the schema each database declares", () => {
    for (const file of SCHEMA_FILES)
      expect(lines(file.replace("mobile/", "")).join("\n"), file).toContain(
        "CREATE TABLE",
      );
    const syncDb = lines("src/sync/syncDb.ts");
    expect(syncDb.join("\n")).toMatch(/MIRROR_SCHEMA_VERSION = \d+/);
    expect(syncDb.length).toBeGreaterThanOrEqual(4);
    expect(lines("src/prefsDb.ts").join("\n")).toMatch(
      /CREATE TABLE[^]*user_version = 1/,
    );
  });

  // Columns on their own lines are seen only in a SCHEMA_FILES entry. The two
  // others are MBTiles files, whose layout is the format's.
  // Mutation: remove offline/schema.ts from SCHEMA_FILES.
  it("lists every file whose CREATE TABLE runs over several lines", () => {
    const found = readdirSync(join(mobile, "src"), { recursive: true })
      .map((f) => `src/${String(f)}`)
      .filter((f) => /(?<!\.test)\.[jt]sx?$/.test(f))
      .filter((f) =>
        lines(f).some((l: string) =>
          /CREATE\s+((VIRTUAL|TEMP)\s+)?TABLE[^)]*$/.test(l),
        ),
      )
      .map((f) => `mobile/${f}`);
    expect(found).toContain("mobile/src/offline/schema.ts");
    expect(found.filter((f) => !SCHEMA_FILES.includes(f)).sort()).toEqual([
      "mobile/src/offline/nswStore.ts",
      "mobile/src/offline/regionMbtiles.ts",
    ]);
  });
});

// The plan reads no schema outside mobile/. i18nSource.ts is test tooling whose
// SQL keyword pattern would read as one.
// Mutation: add a CREATE TABLE to a file in shared/src.
it("finds no database schema in shared/", () => {
  const src = join(__dirname, "../../shared/src");
  const files = readdirSync(src, { recursive: true })
    .map(String)
    .filter((f) => /(?<!\.test)\.[jt]sx?$/.test(f) && f !== "i18nSource.ts");
  expect(files.length).toBeGreaterThan(20);
  expect(
    files.filter((f) => schemaLines(readFileSync(join(src, f), "utf8"))),
  ).toEqual([]);
});

// The CLI against a real repository, with a stand-in for expo-updates whose
// runtime version is mobile/native.txt. ota-plan.yml and ota-hotfix.yml write
// its stdout to $GITHUB_OUTPUT, which fails on any line that isn't key=value.
describe("ota-hotfix.js plan", () => {
  const script = join(__dirname, "../scripts/ota-hotfix.js");
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  let root: string;
  let repo: string;
  const sh = (cmd: string, args: string[], cwd = repo) =>
    execFileSync(cmd, args, { cwd, env, encoding: "utf8" }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  // A commit off the tag that changes the given files.
  const fix = (name: string, files: Record<string, string>) => {
    sh("git", ["switch", "-q", "-c", name, "mobile-v1.0.0"]);
    for (const [path, text] of Object.entries(files)) write(path, text);
    sh("git", ["add", "-A"]);
    sh("git", ["commit", "-q", "-m", name]);
    return sh("git", ["rev-parse", "HEAD"]);
  };
  const plan = (name: string, commit: string) => {
    const dir = join(root, name);
    const out = sh("node", [script, "plan", dir, commit]);
    for (const line of out.split("\n")) expect(line).toMatch(/^[a-z]+=/);
    const result: Record<string, string> = Object.fromEntries(
      out
        .split("\n")
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
    // One plan per runner in CI; here the next case needs the branch name.
    if (result.base) {
      result.branch = sh("git", ["-C", dir, "branch", "--show-current"]);
      sh("git", ["worktree", "remove", "--force", dir]);
      sh("git", ["branch", "-D", result.branch]);
    }
    return result;
  };

  // The filler keeps a change to one line out of the other's cherry-pick context.
  const syncDb = (version: number, body: string) =>
    `export const MIRROR_SCHEMA_VERSION = ${version};\n${"//\n".repeat(8)}export const b = "${body}";\n`;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "ota-hotfix-"));
    repo = join(root, "repo");
    mkdirSync(repo);
    sh("git", ["init", "-q", "-b", "main"]);
    write(".gitignore", "node_modules/\n");
    write(
      "fake-expo-updates/package.json",
      JSON.stringify({
        name: "expo-updates",
        version: "0.0.0",
        bin: { "expo-updates": "cli.js" },
      }),
    );
    write(
      "fake-expo-updates/cli.js",
      '#!/usr/bin/env node\nconsole.log(JSON.stringify({ runtimeVersion: require("fs").readFileSync("native.txt", "utf8").trim() }));\n',
    );
    write(
      "mobile/package.json",
      JSON.stringify({
        name: "m",
        version: "1.0.0",
        dependencies: { "expo-updates": "file:../fake-expo-updates" },
      }),
    );
    write("mobile/native.txt", "abc\n");
    write("mobile/scripts/ota-publish.js", "// stand-in\n");
    write("mobile/src/a.ts", "export const a = 1;\n");
    write("mobile/src/sync/mirrorSchema.ts", 'const id = "TEXT";\n');
    write("mobile/src/offline/schema.ts", "const sql = 1;\n");
    write("mobile/src/sync/syncDb.ts", syncDb(1, "a"));
    sh(
      "npm",
      ["install", "--no-audit", "--no-fund", "--offline"],
      join(repo, "mobile"),
    );
    sh("git", ["add", "-A"]);
    sh("git", ["commit", "-q", "-m", "release"]);
    sh("git", ["tag", "mobile-v1.0.0"]);
  }, 60_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  // Mutation: let the cherry-pick's stdout reach this script's stdout.
  it("picks a JavaScript fix onto the release and prints only outputs", () => {
    const result = plan(
      "js",
      fix("js", { "mobile/src/a.ts": "export const a = 2;\n" }),
    );
    expect(result).toMatchObject({
      version: "1.0.0",
      runtime: "abc",
      refusal: "",
    });
    expect(result.branch).toBe("release/mobile-v1.0.0");
  }, 60_000);

  it("refuses a native change", () => {
    const result = plan(
      "native",
      fix("native", { "mobile/native.txt": "def\n" }),
    );
    expect(result.refusal).toMatch(/abc to def/);
  }, 60_000);

  // Mutation: drop -z from the diff-tree call (git quotes the path).
  it("refuses an API change even under a non-ASCII name", () => {
    const result = plan(
      "api",
      fix("api", {
        "mobile/src/a.ts": "export const a = 3;\n",
        "api/é.ts": "x\n",
      }),
    );
    expect(result.refusal).toMatch(/api\/é\.ts/);
  }, 60_000);

  it("refuses a fix that conflicts with an earlier hotfix", () => {
    const earlier = fix("earlier", {
      "mobile/src/a.ts": "export const a = 4;\n",
    });
    sh("git", [
      "update-ref",
      "refs/remotes/origin/release/mobile-v1.0.0",
      earlier,
    ]);
    const result = plan(
      "conflict",
      fix("conflict", { "mobile/src/a.ts": "export const a = 5;\n" }),
    );
    expect(result.refusal).toMatch(/mobile\/src\/a\.ts conflict/);
    sh("git", [
      "update-ref",
      "-d",
      "refs/remotes/origin/release/mobile-v1.0.0",
    ]);
  }, 60_000);

  // Mutation: drop the cat-file check from `plan` (or its `publisher` argument
  // to planRefusal): a labelled PR passes while the newest release cannot run
  // the publisher, and the hotfix fails after the cherry-pick and AWS login.
  it("refuses while the newest release has no publisher (0.1.0)", () => {
    sh("git", ["switch", "-q", "-c", "old", "mobile-v1.0.0"]);
    sh("git", ["rm", "-q", "mobile/scripts/ota-publish.js"]);
    sh("git", ["commit", "-q", "-m", "an old release"]);
    sh("git", ["tag", "mobile-v1.0.1"]);
    write("mobile/src/a.ts", "export const a = 7;\n");
    sh("git", ["commit", "-qam", "late fix"]);
    const result = plan("late", sh("git", ["rev-parse", "HEAD"]));
    expect(result).toMatchObject({ version: "1.0.1", base: "", runtime: "" });
    expect(result.refusal).toMatch(/ota-publish\.js.*start from 0\.1\.1/);
    sh("git", ["tag", "-d", "mobile-v1.0.1"]);
  }, 60_000);

  // Mutation: drop the schema refusal in planRefusal, drop SCHEMA_FILES from
  // schemaChanges, or compare no lines in the other files.
  it("refuses a change to the phone's database schema", () => {
    const files: [string, string, string][] = [
      ["column", "mobile/src/sync/mirrorSchema.ts", 'const id = "BLOB";\n'],
      ["bump", "mobile/src/sync/syncDb.ts", syncDb(2, "a")],
      [
        "table",
        "mobile/src/new.ts",
        'db.execSync("CREATE TABLE x (id TEXT)");\n',
      ],
    ];
    for (const [name, path, text] of files)
      expect(plan(name, fix(name, { [path]: text })).refusal, name).toContain(
        `database schema (${path})`,
      );
    expect(
      plan("sync", fix("sync", { "mobile/src/sync/syncDb.ts": syncDb(1, "b") }))
        .refusal,
    ).toBe("");
  }, 60_000);

  // Mutation: diff the release tree against the fix commit (`commit`), which
  // carries what main has and the release lacks, instead of the patched HEAD.
  it("judges the schema by what the release gets, not what main holds", () => {
    fix("ahead", { "mobile/src/sync/syncDb.ts": syncDb(2, "a") });
    write("mobile/src/sync/syncDb.ts", syncDb(2, "b"));
    sh("git", ["commit", "-q", "-am", "fix on ahead"]);
    const result = plan("onmain", sh("git", ["rev-parse", "HEAD"]));
    expect(result.refusal).toBe("");
  }, 60_000);

  // Mutation: drop the `unread` refusal in planRefusal, or its computation in
  // `plan`.
  it("refuses when the release lacks a file it reads the schema from", () => {
    sh("git", ["switch", "-q", "-c", "unread", "mobile-v1.0.0"]);
    sh("git", ["rm", "-q", "mobile/src/offline/schema.ts"]);
    sh("git", ["commit", "-q", "-m", "before the schema file"]);
    sh("git", ["tag", "mobile-v1.0.2"]);
    write("mobile/src/a.ts", "export const a = 8;\n");
    sh("git", ["commit", "-qam", "later fix"]);
    const result = plan("unread", sh("git", ["rev-parse", "HEAD"]));
    sh("git", ["tag", "-d", "mobile-v1.0.2"]);
    expect(result.refusal).toMatch(/offline\/schema\.ts.*can't be checked/);
  }, 60_000);
});
