# terraform -chdir=infra/terraform/envs/github test   (offline: mocked provider)
#
# The settings the rest of the security model stands on. The apply App can
# change any of them, so a merged edit here is the only thing that can weaken
# them; these make that edit fail CI instead of passing unnoticed. Each assert
# names the mutation that turns it red.

mock_provider "github" {}

# A mocked provider cannot import; overriding the imported resources lets the
# plan run. The asserts read configured values, which overrides leave alone.
override_resource { target = github_repository.logjam }
override_resource { target = github_repository_ruleset.main }
override_resource { target = github_repository_ruleset.mobile_release_tags }
override_resource { target = github_repository_ruleset.mobile_release_branches }
override_resource { target = github_repository_environment.this }
override_resource { target = github_repository_environment_deployment_policy.this }
override_resource { target = github_actions_variable.this }
override_resource { target = github_actions_variable.plan_value_check }
override_resource { target = github_issue_label.this }

run "main_admits_only_green_squashed_prs" {
  command = plan

  # Mutation: adding any bypass actor to the main ruleset lets that actor
  # merge red, or push to main without a PR.
  assert {
    condition     = length(github_repository_ruleset.main.bypass_actors) == 0
    error_message = "The main ruleset must have no bypass actors: approval is bypassed in main-review instead (docs/decisions/0025-github-settings-in-terraform.md)."
  }

  # Mutation: turning either ruleset to evaluate or disabled, or pointing it
  # at another branch, switches off every rule below.
  assert {
    condition = alltrue([
      for rs in [github_repository_ruleset.main, github_repository_ruleset.main_review] :
      rs.enforcement == "active" && rs.conditions[0].ref_name[0].include == tolist(["~DEFAULT_BRANCH"])
    ])
    error_message = "The main and main-review rulesets must be active on the default branch."
  }

  # Mutation: dropping deletion, non_fast_forward or required_linear_history
  # lets main be deleted, rewritten, or merged into with a merge commit.
  assert {
    condition = alltrue([
      github_repository_ruleset.main.rules[0].deletion,
      github_repository_ruleset.main.rules[0].non_fast_forward,
      github_repository_ruleset.main.rules[0].required_linear_history,
    ])
    error_message = "The main ruleset must block deletion and force-pushes, and require linear history."
  }

  # Mutation: removing the pull_request rule lets anyone with write access
  # push to main; allowing merge or rebase drops the DCO sign-offs that
  # squash commits carry (docs/decisions/0021-agpl-and-dco.md).
  assert {
    condition = (
      length(github_repository_ruleset.main.rules[0].pull_request) == 1 &&
      github_repository_ruleset.main.rules[0].pull_request[0].allowed_merge_methods == tolist(["squash"])
    )
    error_message = "Every change to main must arrive by PR, squash-merged."
  }

  # Mutation: removing any of these from the required checks lets a PR merge
  # without it; plan-prod and plan-github are what merging applies. Turning
  # off strict lets a PR merge against a main it was not planned on.
  assert {
    condition = alltrue([
      for c in ["shared", "api", "api-integration", "frontend", "mobile", "topo", "migrations", "migration-upgrade", "infra-scripts", "topo-e2e", "Live release on this schema", "plan-summary", "fmt", "validate", "test-github", "test-prod", "dependency-review", "setup-smoke", "format", "actionlint", "plan-prod", "plan-github", "dco", "api-image", "topo-image", "gitleaks", "pr-closes", "expo-doctor", "brain-e2e-gate", "brain-postgres", "emulator", "ota-plan"] :
      contains([for r in github_repository_ruleset.main.rules[0].required_status_checks[0].required_check : r.context], c)
    ]) && github_repository_ruleset.main.rules[0].required_status_checks[0].strict_required_status_checks_policy
    error_message = "A required check left the main ruleset, or branches no longer need to be up to date. Add checks freely; removing one needs this test changed too."
  }
}

run "review_needs_a_code_owner" {
  command = plan

  # Mutation: turning off code-owner review, or requiring no approval, lets a
  # collaborator's PR merge unreviewed; turning off dismiss-stale lets a push
  # after approval merge unreviewed.
  assert {
    condition = (
      github_repository_ruleset.main_review.rules[0].pull_request[0].require_code_owner_review &&
      github_repository_ruleset.main_review.rules[0].pull_request[0].required_approving_review_count >= 1 &&
      github_repository_ruleset.main_review.rules[0].pull_request[0].dismiss_stale_reviews_on_push
    )
    error_message = "main-review must require a code owner's approval and dismiss it on a new push."
  }
}

run "prod_deploys_from_main_only" {
  command = plan

  # Mutation: widening prod's policy (another branch, protected_branches, or
  # no custom policy) lets a workflow on that branch assume the AWS deploy and
  # apply roles.
  assert {
    condition = (
      github_repository_environment.this["prod"].deployment_branch_policy[0].custom_branch_policies &&
      !github_repository_environment.this["prod"].deployment_branch_policy[0].protected_branches &&
      github_repository_environment_deployment_policy.this["prod"].branch_pattern == "main" &&
      github_repository_environment_deployment_policy.this["prod"].tag_pattern == null
    )
    error_message = "The prod Environment must be deployable from main and nothing else: the AWS roles trust it."
  }
}

run "plan_comments_are_signed_on_main_only" {
  command = plan

  # Mutation: widening terraform-plan-sign's policy (another branch,
  # protected_branches, or no custom policy) lets a workflow on that branch
  # read PLAN_FINGERPRINT_KEY and sign a plan comment for any plan.
  assert {
    condition = (
      github_repository_environment.this["terraform-plan-sign"].deployment_branch_policy[0].custom_branch_policies &&
      !github_repository_environment.this["terraform-plan-sign"].deployment_branch_policy[0].protected_branches &&
      github_repository_environment_deployment_policy.this["terraform-plan-sign"].branch_pattern == "main" &&
      github_repository_environment_deployment_policy.this["terraform-plan-sign"].tag_pattern == null
    )
    error_message = "The terraform-plan-sign Environment must be deployable from main and nothing else: it holds the key that signs plan comments."
  }
}

run "releases_stay_the_maintainers" {
  command = plan

  # Mutation: dropping a rule or the admin-only bypass on either release
  # ruleset, or adding any other bypass actor to the tags', lets a
  # collaborator cut a Logjam GPS release.
  assert {
    condition = alltrue(flatten([
      for rs in [github_repository_ruleset.mobile_release_tags, github_repository_ruleset.mobile_release_branches] : [
        rs.rules[0].creation, rs.rules[0].update, rs.rules[0].deletion,
        rs.bypass_actors[0].actor_id == 5,
      ]
    ])) && length(github_repository_ruleset.mobile_release_tags.bypass_actors) == 1
    error_message = "Only repository admins may create, move or delete mobile-v* tags and release/mobile-v* branches."
  }

  # Mutation: making the second bypass actor on the branches GitHub Actions
  # (Integration 15368), or adding a third, lets any pull-request workflow
  # that asks for a write token push the branch an OTA hotfix publishes from
  # (docs/decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md).
  assert {
    condition = (
      length(github_repository_ruleset.mobile_release_branches.bypass_actors) == 2 &&
      github_repository_ruleset.mobile_release_branches.bypass_actors[1].actor_type == "DeployKey"
    )
    error_message = "Besides admins, only a deploy key (ota-hotfix.yml's, in the mobile-ota Environment) may push release/mobile-v* branches."
  }

  assert {
    condition     = github_repository_environment_deployment_policy.this["mobile-release"].tag_pattern == "mobile-v*"
    error_message = "The mobile-release Environment, which holds EXPO_TOKEN, must be deployable from mobile-v* tags only."
  }
}

run "ota_updates_are_signed_on_main_only" {
  command = plan

  # Mutation: widening mobile-ota's policy (another branch, a tag pattern,
  # protected_branches, or no custom policy) lets a workflow on that ref read
  # the OTA signing key and sign an update every phone would run.
  assert {
    condition = (
      github_repository_environment.this["mobile-ota"].deployment_branch_policy[0].custom_branch_policies &&
      !github_repository_environment.this["mobile-ota"].deployment_branch_policy[0].protected_branches &&
      github_repository_environment_deployment_policy.this["mobile-ota"].branch_pattern == "main" &&
      github_repository_environment_deployment_policy.this["mobile-ota"].tag_pattern == null
    )
    error_message = "The mobile-ota Environment must be deployable from main and nothing else: it holds the OTA signing key (docs/decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md)."
  }
}

run "ota_environment_names_the_prod_bucket_and_role" {
  command = plan

  # Mutation: a bucket or role name that differs from envs/prod/ota.tf (a
  # typo, a rename in one root) makes every OTA publish assume nothing or
  # write to a bucket that is not there; an asset base URL that names another
  # host or path than cloudfront.tf serves the assets from makes every
  # published manifest point phones at files that are not served; a variable
  # on any other Environment would hand its name to workflows that should not
  # publish. Which distribution carries the path is the prod guard
  # ota_is_private_and_cloudfront_reads_only_ota's job. A sign-in issuer
  # or client id that differs from the one prod's API checks (envs/prod/ecs.tf)
  # makes every OTA bundle embed a sign-in that fails on every phone that
  # takes the update. The matches ignore `fmt`'s padding of `=`.
  assert {
    condition = (
      github_actions_environment_variable.ota["OTA_BUCKET"].value == "logjam-ota-620853681701" &&
      github_actions_environment_variable.ota["OTA_AWS_ROLE_ARN"].value == "arn:aws:iam::620853681701:role/logjam-ota-publish" &&
      alltrue([for v in github_actions_environment_variable.ota : v.environment == "mobile-ota"]) &&
      can(regex("(?m)^[ \\t]*ota_bucket[ \\t]*=[ \\t]*\"logjam-ota-\\$\\{local\\.account_id\\}\"[ \\t]*$", file("../prod/ota.tf"))) &&
      can(regex("(?m)^[ \\t]*name[ \\t]*=[ \\t]*\"logjam-ota-publish\"[ \\t]*$", file("../prod/ota.tf"))) &&
      github_actions_environment_variable.ota["OTA_ASSET_BASE_URL"].value == "https://api.logjam.earth/ota/assets" &&
      can(regex("(?s)resource \"aws_cloudfront_distribution\" \"api\" \\{[^\n]*\n[ \\t]*aliases[ \\t]*=[ \\t]*\\[\"api\\.logjam\\.earth\"\\]", file("../prod/cloudfront.tf"))) &&
      can(regex("(?m)^[ \\t]*path_pattern[ \\t]*=[ \\t]*\"/ota/assets/\\*\"[ \\t]*$", file("../prod/cloudfront.tf")))
    )
    error_message = "OTA_BUCKET, OTA_AWS_ROLE_ARN and OTA_ASSET_BASE_URL on mobile-ota must name the bucket and role envs/prod/ota.tf declares, the api distribution's host and the OTA path envs/prod/cloudfront.tf declares."
  }

  assert {
    condition = (
      strcontains(file("../prod/ecs.tf"), "\"${github_actions_environment_variable.ota["EXPO_PUBLIC_OIDC_ISSUER"].value}\"") &&
      strcontains(file("../prod/ecs.tf"), "\"${github_actions_environment_variable.ota["EXPO_PUBLIC_OIDC_CLIENT_ID"].value}\"")
    )
    error_message = "EXPO_PUBLIC_OIDC_ISSUER and EXPO_PUBLIC_OIDC_CLIENT_ID on mobile-ota must equal the OIDC_ISSUER and OIDC_AUDIENCE the prod API checks (envs/prod/ecs.tf): a bundle that embeds another pool's sign-in fails on every phone that takes the update."
  }
}

run "squash_commits_keep_sign_offs" {
  command = plan

  # Mutation: PR_BODY (or BLANK) drops every contributor's Signed-off-by from
  # main (docs/decisions/0021-agpl-and-dco.md).
  assert {
    condition     = github_repository.logjam.squash_merge_commit_message == "COMMIT_MESSAGES"
    error_message = "Squash commits must take the PR's commit messages, which carry the DCO sign-offs."
  }
}

run "security_alerts_stay_on" {
  command = plan

  # Mutation: setting either status to "disabled", or deleting the
  # security_and_analysis block, lets a committed secret go unflagged or a
  # push that adds one through.
  assert {
    condition = (
      github_repository.logjam.security_and_analysis[0].secret_scanning[0].status == "enabled" &&
      github_repository.logjam.security_and_analysis[0].secret_scanning_push_protection[0].status == "enabled"
    )
    error_message = "Secret scanning and push protection must stay enabled."
  }

  # Mutation: enabled = false stops Dependabot alerting on vulnerable
  # dependencies; deleting the resource fails this run on the missing
  # reference.
  assert {
    condition     = github_repository_vulnerability_alerts.logjam.enabled
    error_message = "Dependabot alerts must stay enabled."
  }

  # Mutation: enabled = false leaves alerts piling up with no fix pull
  # requests; deleting the resource fails this run on the missing reference.
  assert {
    condition     = github_repository_dependabot_security_updates.logjam.enabled
    error_message = "Dependabot security updates must stay enabled."
  }
}
