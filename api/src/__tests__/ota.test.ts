import { randomUUID } from "node:crypto";
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { s3 } from "../services/awsClients";
import { API_URL } from "./_actors";

// GET /ota/manifest, end to end against the running API and MiniStack's S3.
// The route is unauthenticated, so no actor header is set anywhere here.

const BUCKET = process.env.OTA_BUCKET ?? "";
// A runtime version no other run shares, so a pointer left by a failed run
// cannot answer this one.
const RUNTIME = `t${randomUUID().replace(/-/g, "").slice(0, 16)}`;
const SIGNATURE = "c2lnbmF0dXJlLWJ5dGVz+/=";
const written: string[] = [];

const key = (channel: string, runtime: string, platform: string) =>
  `channels/${channel}/${runtime}/${platform}.json`;

async function put(k: string, text: string) {
  await s3.send(
    new PutObjectCommand({ Bucket: BUCKET, Key: k, Body: Buffer.from(text) }),
  );
  written.push(k);
}

const asks = (over: Record<string, string | undefined> = {}) => {
  const headers: Record<string, string | undefined> = {
    "expo-protocol-version": "1",
    "expo-platform": "android",
    "expo-runtime-version": RUNTIME,
    "expo-channel-name": "preview",
    ...over,
  };
  const req = request(API_URL)
    .get("/ota/manifest")
    .buffer(true)
    .parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => done(null, Buffer.concat(chunks)));
    });
  for (const [name, value] of Object.entries(headers))
    if (value !== undefined) req.set(name, value);
  return req;
};

/** The one part of a multipart/mixed response: its headers and exact bytes. */
function onlyPart(res: { body: Buffer; headers: Record<string, string> }) {
  const boundary = /boundary=(\S+)/.exec(res.headers["content-type"])![1];
  const raw = res.body.toString("latin1");
  const open = `--${boundary}\r\n`;
  const close = `\r\n--${boundary}--\r\n`;
  expect(raw.startsWith(open)).toBe(true);
  expect(raw.endsWith(close)).toBe(true);
  const inner = raw.slice(open.length, raw.length - close.length);
  const split = inner.indexOf("\r\n\r\n");
  return {
    headers: inner.slice(0, split),
    body: Buffer.from(inner.slice(split + 4), "latin1"),
  };
}

beforeAll(async () => {
  expect(
    BUCKET,
    "OTA_BUCKET must be set for the API and for this test",
  ).not.toBe("");
  await s3
    .send(new CreateBucketCommand({ Bucket: BUCKET }))
    .catch((e: Error) => {
      if (!/BucketAlready/.test(e.name)) throw e;
    });
});

afterAll(async () => {
  for (const k of written)
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: k }));
});

describe("GET /ota/manifest", () => {
  // Mutation: tightening RUNTIME_VERSION to drop "." or lowering a length
  // bound: a real version such as 1.0.0, or a 64-character value, is then a
  // 400 and no phone on it ever finds an update.
  it.each([
    ["a dotted runtime version", { "expo-runtime-version": "1.0.0" }],
    [
      "a 64-character runtime version",
      { "expo-runtime-version": `1.${"0".repeat(62)}` },
    ],
    ["a 64-character channel", { "expo-channel-name": "c".repeat(64) }],
  ])("accepts %s (no pointer, so 204)", async (_name, over) => {
    expect((await asks(over)).status).toBe(204);
  });

  // Mutation: answering 200 or 404 with no pointer, or dropping the
  // protocol-version header from the 204 (expo-updates reads 204 as "no
  // update" only for protocol 1).
  it("answers 204 with the protocol header when no pointer exists", async () => {
    const res = await asks({ "expo-runtime-version": `${RUNTIME}-none` });
    expect(res.status).toBe(204);
    expect(res.headers["expo-protocol-version"]).toBe("1");
  });

  // Mutation: JSON.parse then JSON.stringify the body in the route (the signed
  // text changes and a phone refuses the update), or dropping the signature
  // header, a response header, or the part's name.
  it("serves the stored body byte for byte with its signature", async () => {
    // Odd spacing, an escape, non-ASCII and a trailing newline: all of it is
    // signed text.
    const body = '{ "id" : "a\\u00e9",  "n":"café ☃"}\n';
    await put(
      key("preview", RUNTIME, "android"),
      JSON.stringify({ kind: "manifest", body, signature: SIGNATURE }),
    );
    const res = await asks();
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^multipart\/mixed; boundary=/);
    expect(res.headers["expo-protocol-version"]).toBe("1");
    expect(res.headers["expo-sfv-version"]).toBe("0");
    expect(res.headers["cache-control"]).toBe("private, max-age=0");
    const part = onlyPart(res);
    expect(part.body.toString("utf8")).toBe(body);
    expect(part.headers).toContain('name="manifest"');
    expect(part.headers).toContain("content-type: application/json");
    expect(part.headers).toContain(
      `expo-signature: sig="${SIGNATURE}", keyid="main", alg="rsa-v1_5-sha256"`,
    );
  });

  // Mutation: naming the part "manifest" whatever the pointer's kind.
  it("names the part a directive when the pointer is one", async () => {
    const body =
      '{"type":"rollBackToEmbedded","parameters":{"commitTime":"x"}}';
    await put(
      key("preview", RUNTIME, "ios"),
      JSON.stringify({ kind: "directive", body, signature: SIGNATURE }),
    );
    const res = await asks({ "expo-platform": "ios" });
    expect(res.status).toBe(200);
    const part = onlyPart(res);
    expect(part.headers).toContain('name="directive"');
    expect(part.body.toString("utf8")).toBe(body);
  });

  // Mutation: loosening a pattern to let "/" or ".." through (the request then
  // reaches the bucket and answers 204, not 400). That no key is built or read
  // first is ota.unit.test.ts's.
  it.each([
    ["a protocol version of 0", { "expo-protocol-version": "0" }],
    ["a protocol version of 2", { "expo-protocol-version": "2" }],
    ["no protocol version", { "expo-protocol-version": undefined }],
    ["no platform", { "expo-platform": undefined }],
    ["no runtime version", { "expo-runtime-version": undefined }],
    ["no channel", { "expo-channel-name": undefined }],
    ["an unknown platform", { "expo-platform": "windows" }],
    ["a path in the runtime version", { "expo-runtime-version": "../1.0.0" }],
    ["a bare .. runtime version", { "expo-runtime-version": ".." }],
    ["a path in the channel", { "expo-channel-name": "../production" }],
    ["a slash in the channel", { "expo-channel-name": `preview/${RUNTIME}` }],
    ["a dot-dot in the channel", { "expo-channel-name": ".." }],
    ["a percent escape", { "expo-channel-name": "%2e%2e" }],
    ["an empty channel", { "expo-channel-name": "" }],
    ["an over-long channel", { "expo-channel-name": "a".repeat(65) }],
    [
      "an over-long runtime version",
      { "expo-runtime-version": "1".repeat(65) },
    ],
  ])("refuses %s with a 400", async (_name, over) => {
    const res = await asks(over);
    expect(res.status).toBe(400);
  });

  // Mutation: echoing `body` into the response, or letting a pointer with no
  // signature through. That the stored text stays out of the log is
  // ota.unit.test.ts's.
  it.each([
    ["not JSON", "SECRET-BODY-MARKER {"],
    [
      "without a signature",
      JSON.stringify({ kind: "manifest", body: "SECRET-BODY-MARKER" }),
    ],
    [
      "with a signature that is not base64",
      JSON.stringify({
        kind: "manifest",
        body: "SECRET-BODY-MARKER",
        signature: 'x", evil="1',
      }),
    ],
    [
      "with a base64url signature",
      JSON.stringify({
        kind: "manifest",
        body: "SECRET-BODY-MARKER",
        signature: "ab-_cd",
      }),
    ],
    [
      "of an unknown kind",
      JSON.stringify({
        kind: "other",
        body: "SECRET-BODY-MARKER",
        signature: SIGNATURE,
      }),
    ],
  ])(
    "answers 500 without the stored text for a pointer %s",
    async (_n, text) => {
      const runtime = `${RUNTIME}-bad`;
      await put(key("preview", runtime, "android"), text);
      const res = await asks({ "expo-runtime-version": runtime });
      expect(res.status).toBe(500);
      expect(res.body.toString()).not.toContain("SECRET-BODY-MARKER");
    },
  );
});
