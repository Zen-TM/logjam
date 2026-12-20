# Repository variables the workflows read: the public URLs smoke.yml probes
# after a deploy or rollback, and that rollback-compat.yml asks for the live
# release. Public URLs, not secrets.
locals {
  actions_variables = {
    PROD_API_URL = "https://api.logjam.earth"
    PROD_WEB_URL = "https://logjam.earth"
  }
}

import {
  for_each = local.actions_variables
  to       = github_actions_variable.this[each.key]
  id       = "${local.repository}:${each.key}"
}

resource "github_actions_variable" "this" {
  for_each      = local.actions_variables
  repository    = github_repository.logjam.name
  variable_name = each.key
  value         = each.value
}

# Not imported: created by the first apply. `report` or `enforce`: whether the
# apply refuses a plan whose values differ from the PR's, or only says so
# (docs/decisions/0026-plan-fingerprint-covers-planned-values.md). Flipping it is a
# reviewed PR. The key for those value fingerprints, PLAN_FINGERPRINT_KEY, is a
# secret set by hand (infra/AGENTS.md).
resource "github_actions_variable" "plan_value_check" {
  repository    = github_repository.logjam.name
  variable_name = "PLAN_VALUE_CHECK"
  value         = "enforce"
}

# What the OTA publish workflows (ota-hotfix.yml, ota-rollback.yml, the preview
# dispatch) read: the bucket and the role the `mobile-ota` Environment
# assumes, the URL its assets are served from (envs/prod/cloudfront.tf), with
# no trailing slash, and the sign-in values an exported bundle embeds, which
# EAS supplied while updates went through it. All public: names, and values
# every build carries. Literals, as this root cannot read prod's outputs; the
# guard compares the bucket and role with the prod root's own names, the asset
# URL with the api distribution's alias and OTA path (envs/prod/cloudfront.tf),
# and the sign-in pair with the OIDC_ISSUER and OIDC_AUDIENCE the prod API
# checks (envs/prod/ecs.tf). Repository variables, not `mobile-ota` ones: the
# apply App's token is refused (403) writing Environment variables, though
# ADR 0025 lists Environments and Variables write for it. Naming the role
# grants nothing, as only a `mobile-ota` run can assume it (guard:
# ota_role_trusts_only_mobile_ota_and_writes_only_ota_keys in
# envs/prod/tests/guards.tftest.hcl). The
# Sentry DSN is a hand-set secret of `mobile-ota` instead (EAS keeps it marked
# sensitive, and variables show in public Actions logs).
# Guard: tests/guards.tftest.hcl (ota_variables_name_the_prod_bucket_and_role).
locals {
  ota_variables = {
    OTA_BUCKET                 = "logjam-ota-620853681701"
    OTA_AWS_ROLE_ARN           = "arn:aws:iam::620853681701:role/logjam-ota-publish"
    OTA_ASSET_BASE_URL         = "https://api.logjam.earth/ota/assets"
    EXPO_PUBLIC_OIDC_ISSUER    = "https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_x5zPhJXMk"
    EXPO_PUBLIC_OIDC_CLIENT_ID = "545ofbb8l9d1sl6ggbmk6oonn9"
  }
}

resource "github_actions_variable" "ota" {
  for_each      = local.ota_variables
  repository    = github_repository.logjam.name
  variable_name = each.key
  value         = each.value
}
