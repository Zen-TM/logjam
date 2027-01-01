# Prod S3 buckets, via the same storage module the local root uses. Bucket
# policies are declared in s3_policies.tf.

# S3 server access logs for the two buckets users can pull bytes out of. This
# is the ONLY source of real egress volume: the API hands out presigned GET
# URLs far more often than they are fetched (lib/mediaPresign.ts mints one per
# photo on every canyon read), so minting cannot be used as a proxy for
# downloading. The per-user monthly egress meter reads these.
#
# No logging config on this bucket itself — delivery writes here would be
# logged here, which does not terminate.
#
# Operational retention (logging.tf): the sweeper reads each log object once, on
# the reaper's next tick, and resumes from a cursor, so the logs are summed
# long before they expire. An outage longer than this loses records, which
# under-counts egress: the safe direction for a limit that refuses service.
module "access_logs" {
  source        = "../../modules/storage"
  bucket_name   = "logjam-access-logs-620853681701"
  sse_algorithm = "AES256"

  public_access_block = {
    block_public_acls       = true
    block_public_policy     = true
    ignore_public_acls      = true
    restrict_public_buckets = true
  }

  lifecycle_rules = [{
    id              = "expire-access-logs"
    prefix          = ""
    expiration_days = local.operational_log_retention_days
  }]
}

# User media uploads. Fully private (presigned URLs only); browser-direct
# uploads need the CORS rule.
#
# Versioned, so a delete or an overwrite is a window of about 10 days rather than
# final (docs/operations/brain.md, "Bringing back deleted media"). The window
# is a lifecycle rule on NONCURRENT versions only. NEVER give that rule, or any
# other rule here outside file-sends/, an `expiration_days`: it would delete
# every current photo when it ran. Guard: tests/guards.tftest.hcl
# (media_is_versioned_and_never_expires_current_objects).
#
# Noncurrent versions cost the operator, not the user, for about 10 days:
# storage accounting counts current objects only, so no quota changes.
#
# The two settings are locals so the guard can read them.
locals {
  media_versioned = true
  media_lifecycle_rules = [
    # "Send a copy" handoffs. The bytes are transient by design: one object per
    # send, collected here rather than by any application delete path.
    #
    # 8 days, deliberately ONE MORE than shared/src/sharing.ts's
    # FILE_SEND_TTL_DAYS = 7. The API reaper sweeps the rows (and refunds the
    # sender's quota) at day 7; this rule must not remove the object first, or a
    # recipient gets a download URL for bytes that are already gone. S3 expiry is
    # asynchronous and only guaranteed to be "at least" N days, so the margin is
    # what keeps the ordering true. Raising FILE_SEND_TTL_DAYS means raising this
    # first.
    #
    # It also collects abandoned presigns: an upload that never confirmed leaves
    # an orphan blob with no row, which is why this feature needs no orphan
    # sweeper of its own.
    {
      id              = "expire-file-sends"
      prefix          = "file-sends/"
      expiration_days = 8
    },
    # A send's bytes go sooner than the rest: privacy.html promises a sent file
    # is gone after 7 days, so its noncurrent version goes a day after its
    # bytes are deleted (the reaper's day 7, or the day-8 rule if the reaper
    # missed it) rather than ten.
    {
      id                         = "end-the-undo-window-for-sends"
      prefix                     = "file-sends/"
      noncurrent_expiration_days = 1
    },
    # The undo window for everything else: about 10 days (S3 removes a version
    # at the next midnight UTC after the tenth day). No `expiration_days` here.
    {
      id                         = "end-the-undo-window"
      prefix                     = ""
      noncurrent_expiration_days = 10
      expire_delete_markers      = true
    },
  ]
}

module "media" {
  source             = "../../modules/storage"
  bucket_name        = "logjam-media"
  sse_algorithm      = "AES256"
  versioning_enabled = local.media_versioned

  log_target = {
    bucket = module.access_logs.bucket_id
    prefix = "media/"
  }

  public_access_block = {
    block_public_acls       = true
    block_public_policy     = true
    ignore_public_acls      = true
    restrict_public_buckets = true
  }

  cors_rules = [{
    allowed_headers = ["*"]
    allowed_methods = ["PUT", "GET", "HEAD"]
    allowed_origins = ["https://logjam.earth", "https://www.logjam.earth"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }]

  lifecycle_rules = local.media_lifecycle_rules
}

# A local so the guard can read it. Logjam Web's cross-origin reads through the
# tiles distribution (tiles.tf) are answered by this rule, and the pmtiles
# library needs the ETag. Guard: tests/guards.tftest.hcl
# (tiles_reads_only_master).
locals {
  topo_jobs_cors_rules = [{
    allowed_headers = ["*"]
    allowed_methods = ["GET", "PUT", "HEAD"]
    allowed_origins = ["http://localhost:5173", "https://logjam.earth", "https://www.logjam.earth"]
    expose_headers  = ["ETag", "Content-Range", "Accept-Ranges", "Content-Length"]
  }]
}

# Topo job inputs/outputs + CDN-served master tiles. All four PAB flags true:
# the CloudFront OAC bucket policy grants read to the cloudfront.amazonaws.com
# SERVICE principal under an AWS:SourceArn condition — S3 does not classify that
# as "public", so block_public_policy / restrict_public_buckets do not affect
# OAC tile serving (verify with a CloudFront tile fetch after apply).
module "topo_jobs" {
  source                 = "../../modules/storage"
  bucket_name            = "logjam-topo-jobs"
  sse_algorithm          = "AES256"
  sse_bucket_key_enabled = true

  log_target = {
    bucket = module.access_logs.bucket_id
    prefix = "topo-jobs/"
  }

  public_access_block = {
    block_public_acls       = true
    block_public_policy     = true
    ignore_public_acls      = true
    restrict_public_buckets = true
  }

  cors_rules = local.topo_jobs_cors_rules

  # A LiDAR ZIP arrives as a multipart upload; one that never completes keeps
  # its parts (billed, invisible to a prefix delete) until aborted. The API
  # aborts it with its job (lib/topoJobReaper.ts sweeps an abandoned one after
  # a day); this rule, a day later, catches an abort that failed.
  lifecycle_rules = [
    {
      id              = "expire-exports"
      prefix          = "exports/"
      expiration_days = 7
    },
    {
      id                              = "abort-incomplete-uploads"
      prefix                          = "inputs/"
      abort_incomplete_multipart_days = 2
    },
  ]
}

# Frontend SPA bundle, served via CloudFront OAC. Private bucket; the OAC
# bucket policy (s3_policies.tf) is the only read grant.
module "frontend" {
  source                 = "../../modules/storage"
  bucket_name            = "logjam-frontend-620853681701-ap-southeast-2-an"
  sse_algorithm          = "AES256"
  sse_bucket_key_enabled = true

  public_access_block = {
    block_public_acls       = true
    block_public_policy     = true
    ignore_public_acls      = true
    restrict_public_buckets = true
  }
}

# Account-level S3 Block Public Access backstop. Per-bucket PAB above
# only covers buckets Terraform manages; this catches every bucket in the
# account — including one an AWS service makes for itself (created without
# PAB by default) and any future/orphan bucket. All logjam buckets are already private (OAC
# service-principal policies, not Principal:"*"), so this adds no access
# regression — it is a defence-in-depth floor against an accidental public ACL
# or policy.
resource "aws_s3_account_public_access_block" "account" {
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
