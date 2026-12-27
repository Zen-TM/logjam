import { S3Client } from "@aws-sdk/client-s3";
import { ECSClient } from "@aws-sdk/client-ecs";
import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";

const region = process.env.AWS_REGION ?? "ap-southeast-2";
const endpoint = process.env.AWS_ENDPOINT_URL;

export const s3 = new S3Client({
  region,
  // Don't auto-add CRC32 integrity checksums to uploads. The AWS SDK
  // defaults to "when_supported", which bakes an x-amz-checksum-crc32 requirement
  // into presigned PUT URLs that a plain browser fetch can't satisfy (S3 returns
  // 400 "Value for x-amz-checksum-crc32 header is invalid"). WHEN_REQUIRED still
  // adds checksums for operations that mandate them (e.g. DeleteObjects).
  requestChecksumCalculation: "WHEN_REQUIRED",
  ...(endpoint && { endpoint, forcePathStyle: true }),
});

export const ecs = new ECSClient({
  region,
  ...(endpoint && { endpoint }),
});

export const secretsManager = new SecretsManagerClient({
  region,
  ...(endpoint && { endpoint }),
});

// Built per use: the region comes from the configured issuer
// (lib/identityProvider.ts), not from the process's own.
export const cognitoIdpClient = (cognitoRegion: string) =>
  new CognitoIdentityProviderClient({
    region: cognitoRegion,
    ...(endpoint && { endpoint }),
  });
