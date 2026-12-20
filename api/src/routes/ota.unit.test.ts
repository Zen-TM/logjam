// GET /ota/manifest against a stubbed S3: the answers to a bucket that cannot
// be read or is not configured, and what a bad pointer leaves in the log. The
// happy path and the header allow-lists run against a real bucket in
// __tests__/ota.test.ts.
import { GetObjectCommand } from "@aws-sdk/client-s3";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Every log line the API would write, through the real redact paths.
const lines = vi.hoisted(() => [] as string[]);
vi.mock("../lib/logger", async (original) => {
  const real = await original<typeof import("../lib/logger")>();
  const { default: pino } = await import("pino");
  return {
    ...real,
    logger: pino(
      { level: "debug", redact: { paths: real.redactPaths } },
      { write: (line: string) => void lines.push(line) },
    ),
  };
});
const env = vi.hoisted(() => ({
  bucket: "logjam-ota-test" as string | undefined,
}));
vi.mock("../lib/env", async (original) => {
  const real = await original<typeof import("../lib/env")>();
  return {
    ...real,
    getEnv: () => ({ ...real.getEnv(), OTA_BUCKET: env.bucket }),
  };
});
const send = vi.hoisted(() => vi.fn());
vi.mock("../services/awsClients", () => ({ s3: { send } }));

import { errorHandler } from "../middleware/errorHandler";
import otaRouter from "./ota";

const app = express();
app.use("/ota", otaRouter);
app.use(errorHandler);

const SECRET = "SECRET-BODY-MARKER";
const KEY = "channels/preview/1.0.0/android.json";
const SIGNATURE = "c2lnbmF0dXJlLWJ5dGVz+/=";

const ask = (over: Record<string, string> = {}) =>
  request(app)
    .get("/ota/manifest")
    .set({
      "expo-protocol-version": "1",
      "expo-platform": "android",
      "expo-runtime-version": "1.0.0",
      "expo-channel-name": "preview",
      ...over,
    });

const stored = (text: string) =>
  send.mockResolvedValue({ Body: { transformToString: async () => text } });
const s3Error = (name: string, status: number, message = "") =>
  Object.assign(new Error(message || name), {
    name,
    $metadata: { httpStatusCode: status },
  });

beforeEach(() => {
  send.mockReset();
  lines.length = 0;
  env.bucket = "logjam-ota-test";
});

describe("GET /ota/manifest when the bucket answers an error", () => {
  // Mutation: answering 204 for an error that is not NoSuchKey: a mistyped
  // OTA_BUCKET or a missing grant then reads as "no update" on every phone.
  it("answers 204 for a missing key only", async () => {
    send.mockRejectedValue(s3Error("NoSuchKey", 404));
    const res = await ask();
    expect(res.status).toBe(204);
    expect(res.headers["expo-protocol-version"]).toBe("1");
  });

  // Mutation: answering 204 for any 404 (NoSuchBucket is one) or for every
  // error (AccessDenied, throttling); or putting the SDK message, which quotes
  // the key, into the log detail.
  it.each([
    ["NoSuchBucket", 404],
    ["AccessDenied", 403],
    ["ThrottlingException", 503],
  ])(
    "answers 502 for %s without the key in the response or the log",
    async (name, status) => {
      send.mockRejectedValue(s3Error(name, status, `no access to ${KEY}`));
      const res = await ask();
      expect(res.status).toBe(502);
      expect(JSON.stringify(res.body)).not.toContain("channels/");
      const log = lines.join("\n");
      expect(log).toContain(`the OTA bucket could not be read: ${name}`);
      expect(log).not.toContain("channels/");
    },
  );

  // Mutation: treating every error as a missing key, which a failed read of the
  // body would then be.
  it("answers 502 when the body cannot be read", async () => {
    send.mockResolvedValue({
      Body: {
        transformToString: async () => {
          throw s3Error("TimeoutError", 0);
        },
      },
    });
    expect((await ask()).status).toBe(502);
  });
});

describe("GET /ota/manifest when OTA_BUCKET is not set", () => {
  // Mutation: dropping the guard, so S3 is asked for a key in a bucket named
  // "undefined" and the phone is told "no update".
  it("answers 503 and reads nothing", async () => {
    env.bucket = undefined;
    const res = await ask();
    expect(res.status).toBe(503);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("GET /ota/manifest reads the key the headers name", () => {
  // Mutation: dropping `.` from RUNTIME_VERSION, or an off-by-one on the
  // 64-character bound of either pattern (a 400 instead of a read), or a key
  // built from other parts.
  it("accepts a dotted runtime version and 64-character values", async () => {
    send.mockRejectedValue(s3Error("NoSuchKey", 404));
    const runtime = `1.${"0".repeat(62)}`;
    const channel = "c".repeat(64);
    expect(
      (
        await ask({
          "expo-runtime-version": runtime,
          "expo-channel-name": channel,
        })
      ).status,
    ).toBe(204);
    const [command] = send.mock.calls[0];
    expect(command).toBeInstanceOf(GetObjectCommand);
    expect(command.input).toEqual({
      Bucket: "logjam-ota-test",
      Key: `channels/${channel}/${runtime}/android.json`,
    });
  });

  // Mutation: moving the validation after the read.
  it("reads nothing for a value the allow-list refuses", async () => {
    expect((await ask({ "expo-channel-name": "../production" })).status).toBe(
      400,
    );
    expect(send).not.toHaveBeenCalled();
  });
});

describe("GET /ota/manifest with a pointer it cannot serve", () => {
  // Mutation: putting the stored text (`text`, `body`) into the fault's
  // detail, which errorHandler logs; or into the response.
  it.each([
    ["not JSON", `${SECRET} {`],
    ["without a signature", JSON.stringify({ kind: "manifest", body: SECRET })],
    [
      "of an unknown kind",
      JSON.stringify({ kind: "other", body: SECRET, signature: SIGNATURE }),
    ],
  ])("never logs the stored text of a pointer %s", async (_name, text) => {
    stored(text);
    const res = await ask();
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    const log = lines.join("\n");
    expect(log).toMatch(/an OTA pointer/);
    expect(log).not.toContain(SECRET);
  });

  // Mutation: widening SIGNATURE back to base64url: Android decodes the header
  // with the standard alphabet, so such an update fails on every phone.
  it("answers 500 for a base64url signature", async () => {
    stored(
      JSON.stringify({ kind: "manifest", body: SECRET, signature: "ab-_cd" }),
    );
    expect((await ask()).status).toBe(500);
  });

  // Mutation: tightening SIGNATURE until a padded standard signature fails.
  it("serves a standard base64 signature", async () => {
    stored(
      JSON.stringify({ kind: "manifest", body: "{}", signature: SIGNATURE }),
    );
    expect((await ask()).status).toBe(200);
  });
});
