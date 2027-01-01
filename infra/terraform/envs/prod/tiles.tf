# The `tiles` distribution (tiles.logjam.earth): /master/* of the topo-jobs
# bucket again, on a plan allowance of its own. `web` serves the same paths
# still, for the Logjam GPS builds that ask it (ADR 0022).
#
# That bucket also holds private job inputs and outputs. The bucket policy
# (s3_policies.tf) is the whole boundary: it lets this distribution read
# master/* and nothing else. Guard: tests/guards.tftest.hcl
# (tiles_reads_only_master).
#
# Subscribe it to the Free flat-rate plan in the console: Terraform can't. That
# plan takes AWS's managed policies only, and needs a web ACL.
#
# CORS is the bucket's (s3.tf): CORS-S3Origin forwards Origin and the preflight
# headers to S3. The cache must then key on Origin, or one origin's
# Access-Control-Allow-Origin is served to another, and Elemental-MediaPackage
# is the managed policy that does (despite its name). The managed CORS response
# headers policies can't replace this: they leave S3's status on a preflight.

resource "aws_cloudfront_distribution" "tiles" {
  aliases          = ["tiles.logjam.earth"]
  enabled          = true
  http_version     = "http2"
  is_ipv6_enabled  = true
  price_class      = "PriceClass_All"
  retain_on_delete = false
  staging          = false
  tags = {
    Name = "logjam-tiles-distribution"
  }
  wait_for_deployment = true

  default_cache_behavior {
    allowed_methods          = ["GET", "HEAD", "OPTIONS"]
    cache_policy_id          = "08627262-05a9-4f76-9ded-b50ca2e3a84f" # Managed-Elemental-MediaPackage
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    origin_request_policy_id = "88a5eaf4-2fd4-4709-b370-b4c650ea3fcf" # Managed-CORS-S3Origin
    target_origin_id         = "logjam-topo-jobs"
    viewer_protocol_policy   = "redirect-to-https"
  }

  origin {
    domain_name              = "logjam-topo-jobs.s3.ap-southeast-2.amazonaws.com"
    origin_access_control_id = aws_cloudfront_origin_access_control.topo_jobs.id
    origin_id                = "logjam-topo-jobs"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.tiles.certificate_arn
    minimum_protocol_version = "TLSv1.2_2021"
    ssl_support_method       = "sni-only"
  }

  lifecycle {
    prevent_destroy = true
    # The console attaches the plan's web ACL after the first apply, and AWS
    # refuses to remove it from a distribution on a plan.
    ignore_changes = [web_acl_id]
  }
}

# The zone is not managed here. The older certificate (a literal in
# cloudfront.tf) does not cover tiles.
data "aws_route53_zone" "main" {
  name = "logjam.earth."
}

resource "aws_acm_certificate" "tiles" {
  provider          = aws.us_east_1
  domain_name       = "tiles.logjam.earth"
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# One domain, so one validation record. ACM renews the certificate through it:
# it stays.
resource "aws_route53_record" "tiles_certificate" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = tolist(aws_acm_certificate.tiles.domain_validation_options)[0].resource_record_name
  type    = tolist(aws_acm_certificate.tiles.domain_validation_options)[0].resource_record_type
  records = [tolist(aws_acm_certificate.tiles.domain_validation_options)[0].resource_record_value]
  ttl     = 300
}

resource "aws_acm_certificate_validation" "tiles" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.tiles.arn
  validation_record_fqdns = [aws_route53_record.tiles_certificate.fqdn]
}

resource "aws_route53_record" "tiles" {
  for_each = toset(["A", "AAAA"])

  zone_id = data.aws_route53_zone.main.zone_id
  name    = "tiles.logjam.earth"
  type    = each.key

  alias {
    name                   = aws_cloudfront_distribution.tiles.domain_name
    zone_id                = aws_cloudfront_distribution.tiles.hosted_zone_id
    evaluate_target_health = false
  }
}
