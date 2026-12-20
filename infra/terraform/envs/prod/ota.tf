# Self-hosted OTA updates for Logjam GPS
# (docs/decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md).
#
# One private bucket, three prefixes:
#   ota/assets/<sha256><ext>  the JS bundle and assets, content-addressed and
#                             immutable; the only prefix CloudFront can read,
#                             served at https://api.logjam.earth/ota/assets/...
#                             by an ordered behaviour of the api distribution
#                             (cloudfront.tf)
#   manifests/<updateId>.json every published update, kept for promotion and
#                             rollback
#   channels/<channel>/<runtimeVersion>/<platform>.json
#                             the pointer the API's /ota/manifest serves (the
#                             brain reads it)
# Nothing here is user data. The bucket is not on the audit trail's selectors
# for that reason (infra/AGENTS.md).
locals {
  ota_bucket     = "logjam-ota-${local.account_id}"
  ota_bucket_arn = "arn:aws:s3:::${local.ota_bucket}"

  # Named locals, not inline values, so the guard can read them (a test cannot
  # read a module's rendered rules).
  ota_versioned = true
  ota_public_access_block = {
    block_public_acls       = true
    block_public_policy     = true
    ignore_public_acls      = true
    restrict_public_buckets = true
  }
  ota_lifecycle_rules = [{
    id                              = "end-the-undo-window"
    prefix                          = ""
    noncurrent_expiration_days      = 30
    expire_delete_markers           = true
    abort_incomplete_multipart_days = 2
  }]
}

# Versioned so that overwriting a channel pointer or manifest is undoable for a
# month; an asset's key is its content hash, so a second version of one never
# appears. Never an `expiration_days` on current objects: a channel pointer
# that expires would take an update off every phone. Guard: tests/guards.tftest.hcl
# (ota_bucket_is_versioned_private_and_never_expires_current_objects).
module "ota" {
  source              = "../../modules/storage"
  bucket_name         = local.ota_bucket
  sse_algorithm       = "AES256"
  versioning_enabled  = local.ota_versioned
  public_access_block = local.ota_public_access_block
  lifecycle_rules     = local.ota_lifecycle_rules
}

resource "aws_cloudfront_origin_access_control" "ota" {
  name                              = "logjam-ota-oac"
  description                       = "Reads ota/assets/* from the OTA bucket (ota.tf)."
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# A key under ota/assets/ is the SHA-256 of its bytes, so it never changes:
# cache a year, whatever header the object carries.
resource "aws_cloudfront_cache_policy" "ota_assets" {
  name        = "logjam-ota-assets"
  comment     = "Content-addressed OTA assets: immutable."
  min_ttl     = 31536000
  default_ttl = 31536000
  max_ttl     = 31536000

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_gzip   = true
    enable_accept_encoding_brotli = true
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "none"
    }
    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

# The role the `mobile-ota` GitHub Environment assumes (ota-hotfix.yml,
# ota-rollback.yml and the preview dispatch). That Environment admits main
# only, and its `sub` is the one subject trusted. It writes the three prefixes
# and deletes nothing: a rollback overwrites a pointer. ListBucket is
# bucket-wide because S3 answers 403, not 404, for a missing key without it,
# and the publisher asks whether an asset is already there. Guard:
# tests/guards.tftest.hcl (ota_role_trusts_only_mobile_ota_and_writes_only_ota_keys).
resource "aws_iam_role" "ota_publish" {
  name        = "logjam-ota-publish"
  description = "Publishes Logjam GPS OTA updates from the mobile-ota GitHub Environment."
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = local.github_oidc_provider_arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = "repo:Zen-TM/logjam:environment:mobile-ota"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "ota_publish" {
  name = "logjam-ota-publish"
  role = aws_iam_role.ota_publish.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "OtaObjects"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject"]
        Resource = [for p in ["ota/assets", "manifests", "channels"] : "${local.ota_bucket_arn}/${p}/*"]
      },
      {
        Sid      = "OtaList"
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = local.ota_bucket_arn
      },
    ]
  })
}
