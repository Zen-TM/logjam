# ECS task definitions for the three on-demand Fargate workers, the
# pre-deploy migrate one-shot, the monthly place registry, fire history and
# coverage builds, the two-hourly river gauges job and the hourly weather job.
# Workers are launched via RunTask
# (api/src/lib/ecsRunTask.ts), the rest by their schedules below; no long-running services. container_definitions
# is pinned to the exact live JSON (generated via
# `terraform plan -generate-config-out`) so the plan stays clean — editing it
# registers a new task-def revision.
#
# WHO OWNS THE IMAGE TAG. Terraform owns everything in these defs
# EXCEPT the image: after each deploy, CI registers a further revision with the
# image pinned to the commit sha it just pushed
# (infra/scripts/pin-ecs-task-image.sh, called from deploy-api.yml and
# deploy-topo-worker.yml). RunTask resolves a family to its latest ACTIVE
# revision, so CI's revision is the one that launches and Terraform's is the
# floor beneath it. That is why `terraform plan` stays clean: the provider reads
# the specific revision ARN in state, which CI never touches.
#
# The `:latest` below is therefore a floor, not the deployed tag — and applying
# a change to one of these defs registers a revision carrying that floor again,
# which is a real (if brief) un-pinning. Re-run the matching deploy workflow
# after any apply that touches a task definition.
#
# The cluster (aws_ecs_cluster) lives in ecs_cluster.tf.
#
# WHICH DATABASE. The four definitions with a DB_HOST (api-script, topo-worker,
# topo-export-worker, api-migrate) take it from local.db_environment: the
# brain's Elastic IP name with DATABASE_SSL_CA, the path the images carry the
# brain's certificate at (infra/brain/brain-ca.pem; the API image and the topo
# worker image both keep it at /app/brain-ca.pem). A task whose image lacks the
# certificate fails at start (the API: "DATABASE_SSL_CA points to a missing
# file"; the migrate task: Prisma's "cert file not found"; the workers: libpq's
# "root certificate file ... does not exist"), never on an unverified
# connection. A new definition with a DB_HOST takes local.db_environment too.
# Guard: tests/guards.tftest.hcl (prod_runs_on_the_brain).
#
# The deploy's image pin and an apply here do not undo each other: the pin
# copies the latest revision whole and swaps the image, and an apply after a
# pin registers a revision with the :latest floor. The next API deploy re-pins
# the two API families (every merge to main deploys the API), but the two topo
# families stay on :latest until deploy-topo-worker next runs, which it does
# only for a change under topo/ or when the family's tag is not a sha
# (deploy-guard.yml treats that as "live unknown" and deploys): re-pin them by
# hand after an apply that changes one (rollback.yml, target worker, the sha
# they carried before: the deploy workflow has no manual trigger).
locals {
  db_environment = [
    { name = "DATABASE_SSL_CA", value = "/app/brain-ca.pem" },
    { name = "DB_HOST", value = aws_eip.brain[0].public_dns },
  ]
}

resource "aws_ecs_task_definition" "api_script" {
  container_definitions = jsonencode([{
    # Always overridden by the RunTask caller; this refuses a bare start rather
    # than booting the API server with the production database credentials.
    command = ["node", "-e", "console.error('api-script needs a command override'); process.exit(1)"]
    environment = concat([{
      name  = "AUTH_MODE"
      value = "oidc"
      }, {
      name  = "AWS_REGION"
      value = "ap-southeast-2"
      }, {
      name  = "CORS_ORIGIN"
      value = "https://logjam.earth,https://www.logjam.earth"
      }], local.db_environment, [{
      name  = "DB_NAME"
      value = "logjam"
      }, {
      name  = "DB_PORT"
      value = "5432"
      }, {
      name  = "EMAIL_FROM"
      value = "noreply@notifications.logjam.earth"
      }, {
      name = "ECS_SECURITY_GROUPS"
      # Dedicated worker SG. Vestigial here (a maintainer script never calls
      # RunTask) but kept in sync so no stale default-SG id lingers in a
      # committed task def. The operative value is the API's own environment
      # (infra/brain/api.env, release.json's env).
      value = aws_security_group.workers.id
      }, {
      name  = "ECS_SUBNETS"
      value = "subnet-0f59b0845905891be,subnet-0c10e1438a8fd0231"
      }, {
      name  = "FRONTEND_URL"
      value = "https://logjam.earth/"
      }, {
      name  = "NODE_ENV"
      value = "production"
      }, {
      name  = "OIDC_AUDIENCE"
      value = "545ofbb8l9d1sl6ggbmk6oonn9"
      }, {
      name  = "OIDC_ISSUER"
      value = "https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_x5zPhJXMk"
      }, {
      name  = "S3_BUCKET_MEDIA"
      value = "logjam-media"
      }, {
      name  = "SMTP_HOST"
      value = "smtp.resend.com"
      }, {
      name  = "SMTP_PORT"
      value = "465"
      }, {
      name  = "SMTP_USER"
      value = "resend"
      }, {
      name  = "S3_BUCKET_TOPO"
      value = "logjam-topo-jobs"
      }, {
      name  = "TOPO_CDN_BASE_URL"
      value = "https://tiles.logjam.earth"
    }])
    essential = true
    # Floor only — CI re-registers this def pinned to a sha (see header).
    image = "620853681701.dkr.ecr.ap-southeast-2.amazonaws.com/logjam-api:latest"
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-create-group  = "true"
        awslogs-group         = "/ecs/logjam-api-script"
        awslogs-region        = "ap-southeast-2"
        awslogs-stream-prefix = "ecs"
      }
    }
    mountPoints  = []
    name         = "api-script"
    portMappings = []
    secrets = [{
      name      = "DB_PASSWORD"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/app-db-password-bTvuYd:password::"
      }, {
      name      = "DB_USER"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/app-db-password-bTvuYd:username::"
      }, {
      name      = "SMTP_PASSWORD"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/resend-api-key-59egrs:apiKey::"
    }]
    systemControls = []
    volumesFrom    = []
  }])
  cpu                      = "1024"
  enable_fault_injection   = false
  execution_role_arn       = "arn:aws:iam::620853681701:role/ecsTaskExecutionRole"
  family                   = "logjam-api-script"
  memory                   = "4096"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  task_role_arn            = "arn:aws:iam::620853681701:role/logjam-topo-worker-role"
}

resource "aws_ecs_task_definition" "topo_worker" {
  container_definitions = jsonencode([{
    environment = concat([{
      name  = "AWS_REGION"
      value = "ap-southeast-2"
      }], local.db_environment, [{
      name  = "DB_NAME"
      value = "logjam"
      }, {
      name  = "DB_PORT"
      value = "5432"
      }, {
      name  = "FRONTEND_URL"
      value = "https://logjam.earth/"
      }, {
      name  = "GDAL_DISABLE_READDIR_ON_OPEN"
      value = "EMPTY_DIR"
      }, {
      name  = "EMAIL_FROM"
      value = "noreply@notifications.logjam.earth"
      }, {
      name  = "SMTP_HOST"
      value = "smtp.resend.com"
      }, {
      name  = "SMTP_PORT"
      value = "465"
      }, {
      name  = "SMTP_USER"
      value = "resend"
      }, {
      name  = "S3_BUCKET_TOPO"
      value = "logjam-topo-jobs"
      }, {
      name  = "SVTM_FORMATION_S3_PATH"
      value = "s3://logjam-topo-jobs/svtm/svtm_formation.tif"
    }])
    essential = true
    # Floor only — CI re-registers this def pinned to a sha (see header).
    image = "620853681701.dkr.ecr.ap-southeast-2.amazonaws.com/logjam-topo-worker:latest"
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-create-group  = "true"
        awslogs-group         = "/ecs/logjam-topo-worker"
        awslogs-region        = "ap-southeast-2"
        awslogs-stream-prefix = "ecs"
      }
    }
    mountPoints  = []
    name         = "topo-worker"
    portMappings = []
    secrets = [{
      name      = "DB_PASSWORD"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/app-db-password-bTvuYd:password::"
      }, {
      name      = "DB_USER"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/app-db-password-bTvuYd:username::"
      }, {
      name      = "SMTP_PASSWORD"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/resend-api-key-59egrs:apiKey::"
    }]
    systemControls = []
    volumesFrom    = []
  }])
  cpu                      = "8192"
  enable_fault_injection   = false
  execution_role_arn       = "arn:aws:iam::620853681701:role/ecsTaskExecutionRole"
  family                   = "logjam-topo-worker"
  memory                   = "16384"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  task_role_arn            = "arn:aws:iam::620853681701:role/logjam-topo-worker-role"

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }

  # Sized for a survey at the upload caps (api/src/lib/topoUpload.ts): the
  # ZIP, its extraction, the ground files of a forested, classified survey and
  # a fixed overhead, as topoUpload.unit.test.ts spells out and holds. That
  # models the sharpen step's disk; the vegetation pass after it is limited by
  # memory, not disk, at the caps. Open
  # country or an unclassified survey can need more, and then fails with the
  # "too big" sentence. Fargate's default of 20 GiB is overrun by a full ZIP.
  ephemeral_storage {
    size_in_gib = 60
  }
}

# One-shot task that runs `prisma migrate deploy` against the brain as the
# least-priv logjam_app role (same logjam/app-db-password secret + logjam-api
# image the brain's API uses at boot). The deploy workflow
# (.github/workflows/deploy-api.yml) RunTasks this BEFORE writing the release
# pointer and gates the deploy on its exit code: a failing migration aborts the
# deploy and the old release keeps serving, instead of crash-looping the new
# container at boot. No task role — migrate makes no AWS API calls; secret
# injection is the execution role's job. Runs on the dedicated worker SG so the
# brain's Postgres port admits it.
resource "aws_ecs_task_definition" "api_migrate" {
  container_definitions = jsonencode([{
    command = ["npx", "prisma", "migrate", "deploy"]
    environment = concat([{
      name  = "AWS_REGION"
      value = "ap-southeast-2"
      }], local.db_environment, [{
      name  = "DB_NAME"
      value = "logjam"
      }, {
      name  = "DB_PORT"
      value = "5432"
      }, {
      name  = "NODE_ENV"
      value = "production"
    }])
    essential = true
    # Floor only — CI re-registers this def pinned to a sha (see header).
    image = "620853681701.dkr.ecr.ap-southeast-2.amazonaws.com/logjam-api:latest"
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        # awslogs-create-group is OMITTED (ECS rejects "false" — it may only be
        # "true" or absent). The group is pre-created in logging.tf
        # (aws_cloudwatch_log_group.api_migrate) because ecsTaskExecutionRole
        # lacks logs:CreateLogGroup; the driver just writes to the existing group.
        awslogs-group         = "/ecs/logjam-api-migrate"
        awslogs-region        = "ap-southeast-2"
        awslogs-stream-prefix = "ecs"
      }
    }
    mountPoints  = []
    name         = "api-migrate"
    portMappings = []
    secrets = [{
      name      = "DB_PASSWORD"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/app-db-password-bTvuYd:password::"
      }, {
      name      = "DB_USER"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/app-db-password-bTvuYd:username::"
    }]
    systemControls = []
    volumesFrom    = []
  }])
  cpu                      = "512"
  enable_fault_injection   = false
  execution_role_arn       = "arn:aws:iam::620853681701:role/ecsTaskExecutionRole"
  family                   = "logjam-api-migrate"
  memory                   = "1024"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
}

resource "aws_ecs_task_definition" "topo_export_worker" {
  container_definitions = jsonencode([{
    entryPoint = ["python3", "/app/export_worker.py"]
    environment = concat([{
      name  = "AWS_REGION"
      value = "ap-southeast-2"
      }], local.db_environment, [{
      name  = "DB_NAME"
      value = "logjam"
      }, {
      name  = "DB_PORT"
      value = "5432"
      }, {
      name  = "EMAIL_FROM"
      value = "noreply@notifications.logjam.earth"
      }, {
      name  = "FRONTEND_URL"
      value = "https://logjam.earth/"
      }, {
      name  = "SMTP_HOST"
      value = "smtp.resend.com"
      }, {
      name  = "SMTP_PORT"
      value = "465"
      }, {
      name  = "SMTP_USER"
      value = "resend"
      }, {
      name  = "S3_BUCKET_TOPO"
      value = "logjam-topo-jobs"
    }])
    essential = true
    # Floor only — CI re-registers this def pinned to a sha (see header).
    image = "620853681701.dkr.ecr.ap-southeast-2.amazonaws.com/logjam-topo-worker:latest"
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-create-group  = "true"
        awslogs-group         = "/ecs/logjam-topo-export-worker"
        awslogs-region        = "ap-southeast-2"
        awslogs-stream-prefix = "ecs"
      }
    }
    mountPoints  = []
    name         = "topo-export-worker"
    portMappings = []
    secrets = [{
      name      = "DB_PASSWORD"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/app-db-password-bTvuYd:password::"
      }, {
      name      = "DB_USER"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/app-db-password-bTvuYd:username::"
      }, {
      name      = "SMTP_PASSWORD"
      valueFrom = "arn:aws:secretsmanager:ap-southeast-2:620853681701:secret:logjam/resend-api-key-59egrs:apiKey::"
    }]
    systemControls = []
    volumesFrom    = []
  }])
  cpu                      = "4096"
  enable_fault_injection   = false
  execution_role_arn       = "arn:aws:iam::620853681701:role/ecsTaskExecutionRole"
  family                   = "logjam-topo-export-worker"
  memory                   = "8192"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  task_role_arn            = "arn:aws:iam::620853681701:role/logjam-topo-worker-role"

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }
}

# The OpenStreetMap place registry: once a month, download Geofabrik's NSW
# extract, build the registry and publish it under master/places/ in the topo
# bucket, where CloudFront serves it publicly beside the DEM. Why a scheduled
# ECS task with its own write role, and not a CI cron:
# docs/decisions/0034-location-search-reads-a-public-osm-place-registry.md.
# Same image as the topo workers, so pin-release.sh repins it on each topo
# deploy; no database and no secrets.
resource "aws_ecs_task_definition" "place_registry" {
  container_definitions = jsonencode([{
    entryPoint = ["python3", "/app/build_place_registry.py", "publish"]
    environment = [{
      name  = "AWS_REGION"
      value = "ap-southeast-2"
      }, {
      name  = "S3_BUCKET_TOPO"
      value = module.topo_jobs.bucket_id
    }]
    essential = true
    # Floor only — CI re-registers this def pinned to a sha (see header).
    image = "620853681701.dkr.ecr.ap-southeast-2.amazonaws.com/logjam-topo-worker:latest"
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        # Pre-created in logging.tf; see api_migrate for why the
        # create-group option is absent.
        awslogs-group         = aws_cloudwatch_log_group.place_registry.name
        awslogs-region        = "ap-southeast-2"
        awslogs-stream-prefix = "ecs"
      }
    }
    name = "place-registry"
  }])
  # About 1.3 GB peak and 80 s of build on the October 2026 extract.
  cpu                      = "1024"
  execution_role_arn       = aws_iam_role.ecs_task_execution.arn
  family                   = "logjam-place-registry"
  memory                   = "3072"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  task_role_arn            = aws_iam_role.place_registry.arn

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }
}

# 04:00 Sydney on the 5th of each month. The task definition is named by
# family, without a revision, so RunTask launches the latest ACTIVE revision:
# the one CI pinned to the current topo image, not Terraform's `:latest` floor.
# Failures and launches that never happen alarm in monitoring.tf.
resource "aws_scheduler_schedule" "place_registry" {
  name                         = "logjam-place-registry"
  schedule_expression          = "cron(0 4 5 * ? *)"
  schedule_expression_timezone = "Australia/Sydney"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_ecs_cluster.main.arn
    role_arn = aws_iam_role.place_registry_scheduler.arn

    ecs_parameters {
      task_definition_arn = aws_ecs_task_definition.place_registry.arn_without_revision
      launch_type         = "FARGATE"

      # As api/src/lib/ecsRunTask.ts launches the workers: a public IP is
      # the task's only way out to Geofabrik and S3.
      network_configuration {
        subnets          = [data.aws_subnet.worker_a.id, data.aws_subnet.worker_b.id]
        security_groups  = [aws_security_group.workers.id]
        assign_public_ip = true
      }
    }
  }
}

# River gauges (ADR 0044): every two hours, read WaterNSW's latest levels and
# flows and publish them under master/gauges/ in the topo bucket; once a day
# also extend each gauge's history from the Bureau of Meteorology. Same image
# as the topo workers, so pin-release.sh repins it on each topo deploy. No
# database; its one secret is WaterNSW's API key, whose value is set by hand.
resource "aws_secretsmanager_secret" "waternsw_api_key" {
  name        = "logjam/waternsw-api-key"
  description = "WaterNSW Water Data API subscription key (Basic tier, 29 calls a day). Read by the logjam-gauges task. Value set by hand, never in Terraform."
}

resource "aws_ecs_task_definition" "gauges" {
  container_definitions = jsonencode([{
    entryPoint = ["python3", "/app/build_gauges.py", "run"]
    environment = [{
      name  = "AWS_REGION"
      value = "ap-southeast-2"
      }, {
      name  = "S3_BUCKET_TOPO"
      value = module.topo_jobs.bucket_id
    }]
    essential = true
    # Floor only — CI re-registers this def pinned to a sha (see header).
    image = "620853681701.dkr.ecr.ap-southeast-2.amazonaws.com/logjam-topo-worker:latest"
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.gauges.name
        awslogs-region        = "ap-southeast-2"
        awslogs-stream-prefix = "ecs"
      }
    }
    name = "gauges"
    secrets = [{
      name      = "WATERNSW_API_KEY"
      valueFrom = aws_secretsmanager_secret.waternsw_api_key.arn
    }]
  }])
  # The smallest Fargate size: the job holds a few hundred readings and, on
  # the daily sweep, one gauge's history at a time. Its time goes in waiting
  # on the APIs' rate limits, not in CPU or memory.
  cpu                      = "256"
  execution_role_arn       = aws_iam_role.ecs_task_execution.arn
  family                   = "logjam-gauges"
  memory                   = "512"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  task_role_arn            = aws_iam_role.gauges.arn

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }
}

# Its own schedule group: the not-launched alarm's only dimension is the group
# (see monitoring.tf), so a shared group would mix this schedule's errors with
# the place registry's.
resource "aws_scheduler_schedule_group" "gauges" {
  name = "logjam-gauges"
}

# Every two hours; build_gauges.py's RUNS_PER_DAY and the 29-calls-a-day quota
# assume it (guard: topo/tests/test_gauges.py).
resource "aws_scheduler_schedule" "gauges" {
  name                = "logjam-gauges"
  group_name          = aws_scheduler_schedule_group.gauges.name
  schedule_expression = "rate(2 hours)"
  state               = "ENABLED"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_ecs_cluster.main.arn
    role_arn = aws_iam_role.gauges_scheduler.arn

    ecs_parameters {
      task_definition_arn = aws_ecs_task_definition.gauges.arn_without_revision
      launch_type         = "FARGATE"

      network_configuration {
        subnets          = [data.aws_subnet.worker_a.id, data.aws_subnet.worker_b.id]
        security_groups  = [aws_security_group.workers.id]
        assign_public_ip = true
      }
    }
  }
}

# NPWS fire history (topo/build_fire_history.py): once a month, page through
# NPWS's map service and, when it holds anything new, rebuild the raster the
# vegetation layer marks burnt ground from and replace it under fire/ in the
# topo bucket. Same image as the topo workers, so pin-release.sh repins it on
# each topo deploy; no database and no secrets.
resource "aws_ecs_task_definition" "fire_history" {
  container_definitions = jsonencode([{
    entryPoint = ["python3", "/app/build_fire_history.py", "publish"]
    environment = [{
      name  = "AWS_REGION"
      value = "ap-southeast-2"
      }, {
      name  = "S3_BUCKET_TOPO"
      value = module.topo_jobs.bucket_id
    }]
    essential = true
    # Floor only — CI re-registers this def pinned to a sha (see header).
    image = "620853681701.dkr.ecr.ap-southeast-2.amazonaws.com/logjam-topo-worker:latest"
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.fire_history.name
        awslogs-region        = "ap-southeast-2"
        awslogs-stream-prefix = "ecs"
      }
    }
    name = "fire-history"
  }])
  # About 770 MB peak; nine minutes in all, six of them paging through the
  # service, then one for the raster and two for the overlay's archive, on the
  # November 2026 service (38,238 polygons).
  cpu                      = "1024"
  execution_role_arn       = aws_iam_role.ecs_task_execution.arn
  family                   = "logjam-fire-history"
  memory                   = "2048"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  task_role_arn            = aws_iam_role.fire_history.arn

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }
}

# Its own schedule group, as the gauges have: the not-launched alarm's only
# dimension is the group.
resource "aws_scheduler_schedule_group" "fire_history" {
  name = "logjam-fire-history"
}

# 04:00 Sydney on the 5th of each month, as the place registry runs.
resource "aws_scheduler_schedule" "fire_history" {
  name                         = "logjam-fire-history"
  group_name                   = aws_scheduler_schedule_group.fire_history.name
  schedule_expression          = "cron(0 4 5 * ? *)"
  schedule_expression_timezone = "Australia/Sydney"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_ecs_cluster.main.arn
    role_arn = aws_iam_role.fire_history_scheduler.arn

    ecs_parameters {
      task_definition_arn = aws_ecs_task_definition.fire_history.arn_without_revision
      launch_type         = "FARGATE"

      network_configuration {
        subnets          = [data.aws_subnet.worker_a.id, data.aws_subnet.worker_b.id]
        security_groups  = [aws_security_group.workers.id]
        assign_public_ip = true
      }
    }
  }
}

# Mobile coverage (topo/build_coverage.py): once a month, ask data.gov.au
# whether the ACCC's coverage release has new maps and, when it has, rebuild
# the Coverage overlay's archive under master/coverage/ in the topo bucket.
# Same image as the topo workers, so pin-release.sh repins it on each topo
# deploy; no database and no secrets.
resource "aws_ecs_task_definition" "coverage" {
  container_definitions = jsonencode([{
    entryPoint = ["python3", "/app/build_coverage.py", "publish"]
    environment = [{
      name  = "AWS_REGION"
      value = "ap-southeast-2"
      }, {
      name  = "S3_BUCKET_TOPO"
      value = module.topo_jobs.bucket_id
    }]
    essential = true
    # Floor only — CI re-registers this def pinned to a sha (see header).
    image = "620853681701.dkr.ecr.ap-southeast-2.amazonaws.com/logjam-topo-worker:latest"
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.coverage.name
        awslogs-region        = "ap-southeast-2"
        awslogs-stream-prefix = "ecs"
      }
    }
    name = "coverage"
  }])
  # On the 2026 release, on a 4-core box under a 4 GB cap: 44 minutes for
  # z12 alone. Tiling z8 to z12 took 47, 8 of them on every core, mostly
  # under 2.5 GB with two moments at the cap, and about 10 GB of disk at once
  # (4.3 GB of maps). Two vCPUs for the tiling, and twice the memory it was
  # measured under.
  cpu                      = "2048"
  execution_role_arn       = aws_iam_role.ecs_task_execution.arn
  family                   = "logjam-coverage"
  memory                   = "8192"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  task_role_arn            = aws_iam_role.coverage.arn

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }
}

# Its own schedule group, as the gauges have: the not-launched alarm's only
# dimension is the group.
resource "aws_scheduler_schedule_group" "coverage" {
  name = "logjam-coverage"
}

# 04:00 Sydney on the 6th of each month: the place registry's hour, a day
# after it and the fire history build.
resource "aws_scheduler_schedule" "coverage" {
  name                         = "logjam-coverage"
  group_name                   = aws_scheduler_schedule_group.coverage.name
  schedule_expression          = "cron(0 4 6 * ? *)"
  schedule_expression_timezone = "Australia/Sydney"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_ecs_cluster.main.arn
    role_arn = aws_iam_role.coverage_scheduler.arn

    ecs_parameters {
      task_definition_arn = aws_ecs_task_definition.coverage.arn_without_revision
      launch_type         = "FARGATE"

      network_configuration {
        subnets          = [data.aws_subnet.worker_a.id, data.aws_subnet.worker_b.id]
        security_groups  = [aws_security_group.workers.id]
        assign_public_ip = true
      }
    }
  }
}

# The Weather overlay (topo/build_weather.py, ADR 0049): every hour, read
# Open-Meteo's latest ECMWF IFS run description and, when a new run has
# landed, cut NSW out of it and publish it under master/weather/ in the topo
# bucket. Runs land four times a day, 5 to 8 hours after their run time, so
# most hours read one small file and stop. Same image as the topo workers, so
# pin-release.sh repins it on each topo deploy; no database and no secrets.
resource "aws_ecs_task_definition" "weather" {
  container_definitions = jsonencode([{
    entryPoint = ["python3", "/app/build_weather.py", "run"]
    environment = [{
      name  = "AWS_REGION"
      value = "ap-southeast-2"
      }, {
      name  = "S3_BUCKET_TOPO"
      value = module.topo_jobs.bucket_id
    }]
    essential = true
    # Floor only — CI re-registers this def pinned to a sha (see header).
    image = "620853681701.dkr.ecr.ap-southeast-2.amazonaws.com/logjam-topo-worker:latest"
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.weather.name
        awslogs-region        = "ap-southeast-2"
        awslogs-stream-prefix = "ecs"
      }
    }
    name = "weather"
  }])
  # A build reads about 270 MB of NSW in 64 KB range requests on 16 threads
  # and writes about 420 small archives, holding one step at a time per
  # thread: 7 minutes and 2.7 minutes of CPU on a laptop. One vCPU for the PNG
  # encoding, and memory to spare.
  cpu                      = "1024"
  execution_role_arn       = aws_iam_role.ecs_task_execution.arn
  family                   = "logjam-weather"
  memory                   = "2048"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  task_role_arn            = aws_iam_role.weather.arn

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }
}

# Its own schedule group, as the gauges have: the not-launched alarm's only
# dimension is the group.
resource "aws_scheduler_schedule_group" "weather" {
  name = "logjam-weather"
}

# Hourly, at 20 past: a run that lands is published within the hour, and a
# fixed six-hourly time would wait or miss as the model's delay varies.
resource "aws_scheduler_schedule" "weather" {
  name                = "logjam-weather"
  group_name          = aws_scheduler_schedule_group.weather.name
  schedule_expression = "cron(20 * * * ? *)"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_ecs_cluster.main.arn
    role_arn = aws_iam_role.weather_scheduler.arn

    ecs_parameters {
      task_definition_arn = aws_ecs_task_definition.weather.arn_without_revision
      launch_type         = "FARGATE"

      network_configuration {
        subnets          = [data.aws_subnet.worker_a.id, data.aws_subnet.worker_b.id]
        security_groups  = [aws_security_group.workers.id]
        assign_public_ip = true
      }
    }
  }
}
