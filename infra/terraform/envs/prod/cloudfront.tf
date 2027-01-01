# CloudFront distributions (config pinned to live via -generate-config-out).
#   web (E22J79PHZM2K): logjam.earth + www — multi-origin, serves the frontend
#     SPA bucket (default behavior) AND topo tiles from logjam-topo-jobs under
#     /master/* (ordered behavior), for the Logjam GPS builds that ask it there
#     (ADR 0022). TOPO_CDN_BASE_URL is the tiles distribution.
#   api (E29GLTTDM6CXX4): api.logjam.earth — fronts the API on the brain, and
#     serves Logjam GPS's OTA assets from the OTA bucket under /ota/assets/*
#     (ota.tf). A flat-rate plan's allowance is per distribution, and the Free
#     plan's (1 M requests, 100 GB) is about 100 KB a request: the API is many
#     tiny responses and OTA files are few large ones, so they share one plan
#     without either using it up. A sustained overage from OTA would slow the
#     API's delivery too; the fix then is the Pro plan on this distribution.
#   tiles (tiles.tf): tiles.logjam.earth — /master/* only, for the map traffic
#     that grows with use.
# All three go on CloudFront's Free pricing plan (set in the console, not here),
# which takes aliases from one root domain only: UpdateDistribution refused a
# second on 2026-11-13 ("Aliases with different root domains"). On this plan a
# distribution cannot answer for two root domains at once.
#
# The OAC ids (E1WNCNLBS8VU / E23DDV2YT80WV) and the CloudFront-created WAF web
# ACLs are referenced as literals, not managed here (optional later adoption).
# CI only ever invalidates these (not a TF-tracked field), so no ignore_changes
# is needed. prevent_destroy guards the public domains + cert bindings.

resource "aws_cloudfront_distribution" "web" {
  aliases             = ["logjam.earth", "www.logjam.earth"]
  default_root_object = "index.html"
  enabled             = true
  http_version        = "http2"
  is_ipv6_enabled     = true
  price_class         = "PriceClass_All"
  retain_on_delete    = false
  staging             = false
  tags = {
    Name = "logjam-frontend-distribution"
  }
  wait_for_deployment = true
  web_acl_id          = "arn:aws:wafv2:us-east-1:620853681701:global/webacl/CreatedByCloudFront-1abfc8e5/bf94aa3e-ff2d-4152-9e79-e38f51b04f33"

  default_cache_behavior {
    allowed_methods            = ["GET", "HEAD"]
    cache_policy_id            = "658327ea-f89d-4fab-a63d-7e88639e58f6"
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    default_ttl                = 0
    max_ttl                    = 0
    min_ttl                    = 0
    response_headers_policy_id = "67f7725c-6f97-4210-82d7-5512b31e9d03"
    smooth_streaming           = false
    target_origin_id           = "logjam-frontend-620853681701-ap-southeast-2-an.s3.ap-southeast-2.amazonaws.com-mn1lqt3k67c"
    trusted_key_groups         = []
    trusted_signers            = []
    viewer_protocol_policy     = "redirect-to-https"
    grpc_config {
      enabled = false
    }
  }

  ordered_cache_behavior {
    allowed_methods          = ["GET", "HEAD"]
    cache_policy_id          = "658327ea-f89d-4fab-a63d-7e88639e58f6"
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    default_ttl              = 0
    max_ttl                  = 0
    min_ttl                  = 0
    origin_request_policy_id = "88a5eaf4-2fd4-4709-b370-b4c650ea3fcf"
    path_pattern             = "/master/*"
    smooth_streaming         = false
    target_origin_id         = "logjam-topo-jobs.s3.ap-southeast-2.amazonaws.com"
    trusted_key_groups       = []
    trusted_signers          = []
    viewer_protocol_policy   = "redirect-to-https"
    grpc_config {
      enabled = false
    }
  }

  origin {
    connection_attempts      = 3
    connection_timeout       = 10
    domain_name              = "logjam-frontend-620853681701-ap-southeast-2-an.s3.ap-southeast-2.amazonaws.com"
    origin_access_control_id = "E1WNCNLBS8VU"
    origin_id                = "logjam-frontend-620853681701-ap-southeast-2-an.s3.ap-southeast-2.amazonaws.com-mn1lqt3k67c"
  }

  origin {
    connection_attempts      = 3
    connection_timeout       = 10
    domain_name              = "logjam-topo-jobs.s3.ap-southeast-2.amazonaws.com"
    origin_access_control_id = "E23DDV2YT80WV"
    origin_id                = "logjam-topo-jobs.s3.ap-southeast-2.amazonaws.com"
  }

  restrictions {
    geo_restriction {
      locations        = []
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = "arn:aws:acm:us-east-1:620853681701:certificate/f1924a39-45ff-48fa-b9fa-34ba5cbb5934"
    minimum_protocol_version = "TLSv1.2_2021"
    ssl_support_method       = "sni-only"
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_cloudfront_distribution" "api" {
  aliases          = ["api.logjam.earth"]
  enabled          = true
  http_version     = "http2"
  is_ipv6_enabled  = true
  price_class      = "PriceClass_All"
  retain_on_delete = false
  staging          = false
  tags = {
    Name = "logjam-api-distribution"
  }
  wait_for_deployment = true
  web_acl_id          = "arn:aws:wafv2:us-east-1:620853681701:global/webacl/CreatedByCloudFront-7d98928a/f0fe94a8-5bfa-433e-a66a-0c862e154e6a"

  default_cache_behavior {
    allowed_methods          = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
    cache_policy_id          = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    default_ttl              = 0
    max_ttl                  = 0
    min_ttl                  = 0
    origin_request_policy_id = "216adef6-5c7f-47e4-b989-5492eafa07d3"
    smooth_streaming         = false
    target_origin_id         = "logjam-brain"
    trusted_key_groups       = []
    trusted_signers          = []
    viewer_protocol_policy   = "redirect-to-https"
    grpc_config {
      enabled = false
    }
  }

  # Logjam GPS's OTA assets (ota.tf): content-addressed and uploaded with a
  # year-long Cache-Control, which the managed CachingOptimized policy honours.
  # The distribution's Free pricing plan refuses a custom cache policy at
  # apply, though a plan passes; the guard below holds the managed one.
  # The bucket policy lets this distribution read ota/assets/* only, so
  # manifests/* and channels/* are not reachable here. Every other path still
  # goes to the brain through the default behaviour above. Guard:
  # tests/guards.tftest.hcl (ota_is_private_and_cloudfront_reads_only_ota).
  ordered_cache_behavior {
    allowed_methods        = ["GET", "HEAD"]
    cache_policy_id        = "658327ea-f89d-4fab-a63d-7e88639e58f6"
    cached_methods         = ["GET", "HEAD"]
    compress               = true
    path_pattern           = "/ota/assets/*"
    smooth_streaming       = false
    target_origin_id       = "logjam-ota"
    trusted_key_groups     = []
    trusted_signers        = []
    viewer_protocol_policy = "redirect-to-https"
    grpc_config {
      enabled = false
    }
  }

  origin {
    connection_attempts = 3
    connection_timeout  = 10
    # The brain's Elastic IP name, unconditionally: with no brain (empty
    # brain_pg_image_tag) this does not plan, which is the point. Guard:
    # prod_runs_on_the_brain.
    domain_name = aws_eip.brain[0].public_dns
    origin_id   = "logjam-brain"
    # Origin-verify (WAF-bypass guard). Only CloudFront knows this token; the API
    # rejects origin fetches whose X-Origin-Verify doesn't match, so a client
    # hitting the brain's address directly (skipping this distribution + its WAF)
    # is refused. Value is the managed random_password in origin_verify.tf. Never
    # exposed to viewers — CloudFront adds it server-side on the origin request.
    custom_header {
      name  = "X-Origin-Verify"
      value = random_password.origin_verify.result
    }
    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_keepalive_timeout = 5
      origin_protocol_policy   = "http-only"
      origin_read_timeout      = 30
      origin_ssl_protocols     = ["SSLv3", "TLSv1", "TLSv1.1", "TLSv1.2"]
    }
  }

  origin {
    connection_attempts      = 3
    connection_timeout       = 10
    domain_name              = "${local.ota_bucket}.s3.ap-southeast-2.amazonaws.com"
    origin_access_control_id = aws_cloudfront_origin_access_control.ota.id
    origin_id                = "logjam-ota"
  }

  restrictions {
    geo_restriction {
      locations        = []
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = "arn:aws:acm:us-east-1:620853681701:certificate/f1924a39-45ff-48fa-b9fa-34ba5cbb5934"
    minimum_protocol_version = "TLSv1.2_2021"
    ssl_support_method       = "sni-only"
  }

  lifecycle {
    prevent_destroy = true
  }
}
