import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { secretMock, warn, env } = vi.hoisted(() => ({
  secretMock: vi.fn(),
  warn: vi.fn(),
  env: {} as Record<string, string | undefined>,
}));
vi.mock("./awsClients", () => ({ secretsManager: { send: secretMock } }));
vi.mock("../lib/env", () => ({ getEnv: () => env }));
vi.mock("../lib/logger", () => ({ logger: { warn } }));

import { createBugReportIssue } from "./bugReportIssue";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const issue = { title: "bug: blank map", body: "At Hidden Slot." };
const fetchMock = vi.fn();
const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status });

/** GitHub's three answers, in the order they are asked for. */
function githubAnswers(isPrivate: boolean, issueStatus = 201) {
  fetchMock
    .mockResolvedValueOnce(json({ id: 7 }))
    .mockResolvedValueOnce(
      json({ token: "ghs_x", repositories: [{ private: isPrivate }] }, 201),
    )
    .mockResolvedValueOnce(json({ message: "Hidden Slot" }, issueStatus));
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  env.BUG_REPORTS_REPO = "owner/private-reports";
  env.BUG_REPORTS_APP_SECRET_ID = "bug-reports-app";
  secretMock.mockResolvedValue({
    SecretString: JSON.stringify({ appId: "123", privateKey }),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("createBugReportIssue", () => {
  it("files the issue with a token for that repository's issues alone", async () => {
    githubAnswers(true);
    expect(await createBugReportIssue(issue)).toBe(true);
    const [installation, token, created] = fetchMock.mock.calls;
    expect(installation[0]).toBe(
      "https://api.github.com/repos/owner/private-reports/installation",
    );
    expect(JSON.parse(token[1].body)).toEqual({
      repositories: ["private-reports"],
      permissions: { issues: "write" },
    });
    expect(created[0]).toBe(
      "https://api.github.com/repos/owner/private-reports/issues",
    );
    expect(created[1].headers.authorization).toBe("Bearer ghs_x");
    expect(JSON.parse(created[1].body)).toEqual(issue);
  });

  it("signs in as the App with a short-lived RS256 token", async () => {
    githubAnswers(true);
    await createBugReportIssue(issue);
    const jwt: string = fetchMock.mock.calls[0][1].headers.authorization.slice(
      "Bearer ".length,
    );
    const [header, claims, signature] = jwt.split(".");
    expect(
      createVerify("RSA-SHA256")
        .update(`${header}.${claims}`)
        .verify(publicKey, signature, "base64url"),
    ).toBe(true);
    const { iss, iat, exp } = JSON.parse(
      Buffer.from(claims, "base64url").toString(),
    );
    expect(iss).toBe("123");
    expect(exp - iat).toBeLessThanOrEqual(600); // GitHub's limit
  });

  // Mutation: drop the `private !== true` check, and a report that may name a
  // place is published the day the repository is made public.
  it("files nothing in a repository that is not private", async () => {
    githubAnswers(false);
    expect(await createBugReportIssue(issue)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  // Mutation: give each call a timeout of its own. A GitHub that hangs then
  // outlasts the phone's 15 s, and the report is sent twice.
  it("puts one deadline on every call together", async () => {
    githubAnswers(true);
    await createBugReportIssue(issue);
    const signals = fetchMock.mock.calls.map(([, init]) => init.signal);
    expect(signals).toHaveLength(3);
    expect(new Set(signals).size).toBe(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it("asks nothing of GitHub when it is not set up", async () => {
    env.BUG_REPORTS_REPO = undefined;
    expect(await createBugReportIssue(issue)).toBe(false);
    expect(secretMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Mutation: log `err.message` for every error: a secret that isn't JSON is
  // then quoted by JSON.parse's own message.
  it("reports a failure without the report, the key or GitHub's answer", async () => {
    githubAnswers(true, 403);
    expect(await createBugReportIssue(issue)).toBe(false);
    secretMock.mockResolvedValueOnce({ SecretString: "PRIVATE KEY" });
    expect(await createBugReportIssue(issue)).toBe(false);
    expect(warn.mock.calls.map(([fields]) => fields)).toEqual([
      { reason: "issue answered 403" },
      { reason: "SyntaxError" },
    ]);
  });
});
