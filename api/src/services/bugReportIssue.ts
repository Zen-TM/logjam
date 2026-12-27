// Files a bug report as an issue in the private repository BUG_REPORTS_REPO, as
// a GitHub App installed on that repository alone. Setting it up:
// docs/operations/bug-reports.md.
import { sign } from "node:crypto";
import { GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { getEnv } from "../lib/env";
import { logger } from "../lib/logger";
import { secretsManager } from "./awsClients";

const TIMEOUT_MS = 10_000;

/** A failure whose message is written here, so it is safe to log. */
class Refused extends Error {}

async function appSecret(
  id: string,
): Promise<{ appId: string; privateKey: string }> {
  const { SecretString } = await secretsManager.send(
    new GetSecretValueCommand({ SecretId: id }),
  );
  return JSON.parse(SecretString ?? "{}");
}

function appJwt(appId: string, privateKey: string): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (part: object) =>
    Buffer.from(JSON.stringify(part)).toString("base64url");
  // Issued a minute ago, in case this clock runs ahead of GitHub's.
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: appId, iat: now - 60, exp: now + 300 })}`;
  return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
}

async function github<T>(
  step: string,
  path: string,
  token: string,
  body?: object,
): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "logjam-api",
      "x-github-api-version": "2022-11-28",
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Refused(`${step} answered ${res.status}`);
  return (await res.json()) as T;
}

/**
 * True once GitHub has the issue; false when nothing is configured or any step
 * fails, for the route to email the report instead.
 */
export async function createBugReportIssue(issue: {
  title: string;
  body: string;
}): Promise<boolean> {
  const { BUG_REPORTS_REPO: repo, BUG_REPORTS_APP_SECRET_ID: secretId } =
    getEnv();
  if (!repo || !secretId) return false;
  try {
    const { appId, privateKey } = await appSecret(secretId);
    const jwt = appJwt(appId, privateKey);
    const { id } = await github<{ id: number }>(
      "installation",
      `/repos/${repo}/installation`,
      jwt,
    );
    const { token, repositories } = await github<{
      token: string;
      repositories?: { private: boolean }[];
    }>("token", `/app/installations/${id}/access_tokens`, jwt, {
      repositories: [repo.split("/")[1]],
      permissions: { issues: "write" },
    });
    // A report may name a place, so it never goes to a repository that is,
    // or has been made, public.
    if (repositories?.length !== 1 || repositories[0].private !== true)
      throw new Refused("the repository is not private");
    await github("issue", `/repos/${repo}/issues`, token, issue);
    return true;
  } catch (err) {
    // Any other error's class only: its message can quote the key.
    logger.warn(
      {
        reason:
          err instanceof Refused
            ? err.message
            : err instanceof Error
              ? err.constructor.name
              : typeof err,
      },
      "bug_report_issue_failed",
    );
    return false;
  }
}
