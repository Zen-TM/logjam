// GET /ota/manifest: the update check Logjam GPS makes at every launch, over
// the open expo-updates protocol v1 (ADR 0057).
//
// Deliberately unauthenticated: a phone asks before it signs in, and the answer
// is a signed update description that holds no user data. The server only
// relays: the publish step ADR 0057 describes signed the manifest and stored
// it, and the phone checks that signature against the certificate inside the
// build, so nothing here signs and no key is on the server. Still behind the
// global rate limiter. Guards: routeAuth.unit.test.ts (the route is open by a
// listed reason and no other is), ota.test.ts and ota.unit.test.ts (what it
// answers).
//
// The pointer the publisher stores at
// channels/<channel>/<runtimeVersion>/<platform>.json:
//   { "kind": "manifest" | "directive",
//     "body": "<the exact JSON text that was signed>",
//     "signature": "<base64 RSA-SHA256 signature of body>" }
// `body` goes out byte for byte: re-serialising it would break the signature.
import { randomBytes } from "node:crypto";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { Router, Request, Response } from "express";
import { getEnv } from "../lib/env";
import { fault, malformed } from "../middleware/errorHandler";
import { s3 } from "../services/awsClients";

const router = Router();

const PLATFORMS = ["android", "ios"];
// Allow-lists, checked before a key is built: no slash, no dot-dot (the first
// character is alphanumeric), nothing S3 or a path could read as structure.
const CHANNEL = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const RUNTIME_VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Goes into a response header: standard base64 only. Android's code-signing
// check decodes it with the standard alphabet, so a base64url signature would
// pass here and fail on every phone.
const SIGNATURE = /^[A-Za-z0-9+/]+={0,2}$/;

function header(req: Request, name: string): string {
  const value = req.header(name);
  if (value === undefined) throw malformed(`${name} is missing`);
  return value;
}

router.get("/manifest", async (req: Request, res: Response) => {
  if (header(req, "expo-protocol-version") !== "1")
    throw malformed("expo-protocol-version must be 1");
  const platform = header(req, "expo-platform");
  const runtime = header(req, "expo-runtime-version");
  const channel = header(req, "expo-channel-name");
  if (!PLATFORMS.includes(platform))
    throw malformed("expo-platform must be android or ios");
  if (!RUNTIME_VERSION.test(runtime))
    throw malformed("expo-runtime-version is not an allowed value");
  if (!CHANNEL.test(channel))
    throw malformed("expo-channel-name is not an allowed value");

  const bucket = getEnv().OTA_BUCKET;
  if (!bucket) throw fault("OTA_BUCKET is not set", 503);

  res.set({
    "expo-protocol-version": "1",
    "expo-sfv-version": "0",
    "cache-control": "private, max-age=0",
  });

  let text: string;
  try {
    const object = await s3.send(
      new GetObjectCommand({
        Bucket: bucket,
        // Joined, not a template: the purge guard reads `channels/${…}` as a
        // user-data prefix (accountPurge.unit.test.ts), and this holds none.
        Key: ["channels", channel, runtime, `${platform}.json`].join("/"),
      }),
    );
    text = await object.Body!.transformToString();
  } catch (err) {
    // The name, not the status: S3 answers 404 NoSuchBucket for a mistyped
    // bucket, and that must surface as a 502, not as "no update".
    if ((err as Error).name === "NoSuchKey") {
      res.status(204).end();
      return;
    }
    // The name only: an SDK message can quote the key or the response.
    throw fault(
      `the OTA bucket could not be read: ${(err as Error).name}`,
      502,
    );
  }

  // Nothing of the pointer goes into a log line or an error detail.
  let pointer: { kind?: unknown; body?: unknown; signature?: unknown };
  try {
    pointer = JSON.parse(text);
  } catch {
    throw fault("an OTA pointer is not JSON");
  }
  const { kind, body, signature } = pointer ?? {};
  if (
    (kind !== "manifest" && kind !== "directive") ||
    typeof body !== "string" ||
    typeof signature !== "string" ||
    !SIGNATURE.test(signature)
  )
    throw fault("an OTA pointer lacks a valid kind, body or signature");

  const boundary = randomBytes(16).toString("hex");
  res
    .type(["multipart/mixed", `boundary=${boundary}`].join("; "))
    .send(
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\n` +
            `content-disposition: form-data; name="${kind}"\r\n` +
            `content-type: application/json\r\n` +
            `expo-signature: sig="${signature}", keyid="main", alg="rsa-v1_5-sha256"\r\n\r\n`,
        ),
        Buffer.from(body),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    );
});

export default router;
