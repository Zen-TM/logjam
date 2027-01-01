# Canonical prod values. These are the single source of truth to cross-check
# against what CI injects at runtime (infra/brain/api.env and the ECS task-def
# environment blocks). No secret VALUES are exposed — only the Secrets Manager
# ARN. `terraform output` here is the authoritative reference when reconciling
# env drift.

output "s3_bucket_media" {
  value = module.media.bucket_id
}

output "s3_bucket_topo" {
  value = module.topo_jobs.bucket_id
}

output "s3_bucket_frontend" {
  value = module.frontend.bucket_id
}

output "s3_bucket_ota" {
  description = "OTA_BUCKET: Logjam GPS's OTA updates (ota.tf); the API reads channels/*, the mobile-ota role publishes."
  value       = module.ota.bucket_id
}

output "ecs_cluster" {
  value = aws_ecs_cluster.main.name
}

output "ecs_subnets" {
  description = "Comma-joined subnet IDs for ECS_SUBNETS."
  value       = join(",", [data.aws_subnet.worker_a.id, data.aws_subnet.worker_b.id])
}

output "ecs_security_groups" {
  description = "Value for ECS_SECURITY_GROUPS — the dedicated Fargate worker SG."
  value       = aws_security_group.workers.id
}

output "cognito_user_pool_id" {
  value = aws_cognito_user_pool.main.id
}

output "cognito_client_id" {
  value = aws_cognito_user_pool_client.main.id
}

output "cognito_region" {
  value = "ap-southeast-2"
}

output "topo_cdn_base_url" {
  description = "TOPO_CDN_BASE_URL — the map host, which serves the shared map data under /master/*."
  value       = "https://tiles.logjam.earth"
}

output "web_cloudfront_distribution_id" {
  value = aws_cloudfront_distribution.web.id
}

output "api_cloudfront_distribution_id" {
  value = aws_cloudfront_distribution.api.id
}

output "tiles_cloudfront_distribution_id" {
  value = aws_cloudfront_distribution.tiles.id
}

output "ecr_api_repository_url" {
  value = aws_ecr_repository.api.repository_url
}

output "ecr_topo_worker_repository_url" {
  value = aws_ecr_repository.topo_worker.repository_url
}

output "s3_bucket_access_logs" {
  description = "S3 server access logs for the media and topo-jobs buckets (read by the egress meter)."
  value       = module.access_logs.bucket_id
}

output "cognito_email_sender_function_name" {
  value = aws_lambda_function.cognito_email_sender.function_name
}

output "alerts_topic_arn" {
  description = "SNS topic every CloudWatch alarm publishes to (docs/operations/alarms.md)."
  value       = aws_sns_topic.alerts.arn
}

output "github_actions_deploy_role_arn" {
  description = "Assumed by the deploy and rollback workflows; trusts only the prod GitHub Environment."
  value       = aws_iam_role.github_actions.arn
}

output "github_actions_plan_role_arn" {
  description = "Read-only terraform plan role for PRs and main."
  value       = aws_iam_role.github_actions_plan.arn
}

output "github_actions_apply_role_arn" {
  description = "terraform-apply.yml's role; trusts only the prod GitHub Environment (iam_apply.tf)."
  value       = aws_iam_role.github_actions_apply.arn
}
