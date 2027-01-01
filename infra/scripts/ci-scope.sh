#!/usr/bin/env bash
# Which heavy CI jobs a pull request needs, so a docs change does not stand up
# Postgres, MiniStack and the API. ci.yml, rollback-compat.yml, terraform-ci.yml,
# setup-smoke.yml and mobile-emulator.yml each run it in a `changes` job. Writes
# `<area>=true|false` for every area to $GITHUB_OUTPUT (stdout when unset);
# ci.yml's `changes` job passes them on, and each scoped job runs unless its
# area is `false`.
#
#   ci-scope.sh scope <base> <head>
#   ci-scope.sh all              # every area true: pushes, schedule, dispatch
#   ci-scope.sh --self-test
#
# Only heavy jobs are scoped. The quick ones (lint, unit, format, gitleaks)
# always run: several read files outside their package (ADRs, issue forms), so
# scoping them would need a map of every file a test opens.
#
# Fails OPEN, like image-build-scope.sh: a diff that cannot be read runs
# everything, and so does a change to this script or to ci.yml. ci.yml's `if:`
# compares to 'false', so a failed `changes` job (no output) runs the job too.
#
# paths_for is the one declaration of what each area depends on: its own
# package, everything it imports, and every file its tests read.
#
# Mutations that turn the self-test red: dropping a path from an area's
# paths_for fails the case that names it (each case says which file it reads:
# "mobile: shared source", "api_integration: the Expo push stub it starts",
# "brain_e2e: the role script it reuses", ...); removing the ci.yml rule fails
# "any area: ci.yml"; dropping --no-renames fails "a rename out of an area".
# A test that reads a file outside its package (join(__dirname, "../../docs/x.md"))
# that the area does not list fails "every file its tests read is in paths_for".
# A scoped job in any workflow whose `if:` is not the fail-open expression, or
# a `changes` output wired to another area's value, fails that workflow's
# checks.
set -uo pipefail

AREAS="api_integration mobile migrations topo_e2e rollback_compat terraform setup_smoke brain_postgres brain_e2e"

# A change to the gate itself runs the whole gate.
ALWAYS='^(\.github/workflows/ci\.yml|infra/scripts/ci-scope\.sh)$'

paths_for() {
  case "$1" in
    # The live-API suite, the topo status guard against its Postgres (it
    # imports topo's top-level modules), the Playwright smoke spec and the Expo
    # push stub the job starts, the simulated regions' boxes the master stub
    # reads, and the map cache vite.config.ts imports.
    api_integration) echo '^(api/|shared/|frontend/|infra/scripts/expo-push-stub\.mjs$|scripts/(sim-regions/boxes\.json|master-cache\.(mjs|d\.mts))$|topo/([^/]+\.py|requirements[^/]*\.txt|tests/(test_status_guard_db|_native_stub)\.py)$)' ;;
    # legalLinks.test.ts checks the documents the consent screen links to, and
    # otaHotfix.test.ts reads the four OTA workflows. The emulator smoke check
    # (mobile-emulator.yml) and the action that builds its APK are part of the
    # area they gate.
    mobile) echo '^(mobile/|shared/|frontend/public/|\.github/actions/build-dev-apk/|\.github/workflows/(mobile-emulator|ota-hotfix|ota-plan|ota-preview|ota-rollback)\.yml$)' ;;
    # Both migration jobs: migrations on an empty DB, and origin/main's seed
    # upgraded to this commit (the head's seed never runs there), where the
    # snapshot scrub is then run over it (snapshot-scrub.sql and its canary).
    migrations) echo '^(api/(prisma/|prisma\.config\.ts|package(-lock)?\.json)|scripts/(migration-upgrade-test\.sh|snapshot-scrub))' ;;
    # The worker image (image-build-scope.sh holds what it is built from), the
    # job's stubs and checks, its sample input, the task definition whose env
    # worker.env mirrors, and the settings the job submits (the worker
    # re-validates them in Python), and the API files that launch the worker
    # through RunTask: the helper, the route and the ECS client. lib/env.ts is
    # left out: its ECS_SUBNETS parsing has a unit test, and most env changes
    # are for other variables. The schema and migrations, because the worker
    # reads and writes the job, user and notification tables with raw SQL. And
    # the topo tests that skip without GDAL, which this job runs in the image
    # (check-required-checks.py requires each to be named here), with the
    # shared sources they read.
    topo_e2e) echo "$(bash -c "source '$(dirname "${BASH_SOURCE[0]}")/image-build-scope.sh'; image_paths_for worker")|^(topo/build_lidar_blocks\.py$|topo/tests/e2e/|topo/tests/(_native_stub|test_area_export|test_build_lidar_blocks|test_coverage|test_footprint_coverage|test_reprojection|test_sharpen_units|test_tile_compose|test_world_contours)\\.py$|shared/src/(areaExport|sharpen|coverage|regions)\\.ts$|scripts/sample-data\\.|infra/terraform/envs/prod/ecs\\.tf$|shared/src/topoSettings\\.ts$|api/prisma/(schema\\.prisma|migrations/)|api/src/(lib/ecsRunTask|routes/topoJobs|services/awsClients)\\.ts$)" ;;
    # A migration, run under the live release (rollback-compat.yml).
    rollback_compat) echo '^(api/prisma/migrations/|\.github/workflows/rollback-compat\.yml$)' ;;
    # Static Terraform checks and the plan-comment tests (terraform-ci.yml).
    # infra/brain/ because envs/prod/tests reads the host files the brain's
    # user data embeds (its size and secret guards); postgres/ and tests/ there
    # run it needlessly, which costs seconds.
    # infra/lambda/brain-watchdog/ because the plan zips it (source_code_hash).
    terraform) echo '^(infra/terraform/|infra/brain/|infra/lambda/brain-watchdog/|infra/scripts/plan-summary|infra/scripts/__fixtures__/|\.github/workflows/terraform-ci\.yml$)' ;;
    # What `make setup` reads on a fresh machine (setup-smoke.yml).
    setup_smoke) echo '^(mise\.toml|Makefile|docs/dev-setup\.md|\.github/workflows/setup-smoke\.yml)$|(^|/)package-lock\.json$|^topo/requirements[^/]*\.txt$' ;;
    # The Postgres image's build context and tests, and the Compose file that
    # builds it for local dev.
    brain_postgres) echo '^(infra/brain/postgres/|docker-compose\.yml$)' ;;
    # The host's scripts and Compose files, and what the test builds or reads
    # from elsewhere: the API image's Dockerfile and migrations, the role script and
    # the script that builds the release pointers it feeds the agent.
    brain_e2e) echo '^(infra/brain/|api/(Dockerfile|prisma/|prisma\.config\.ts)|scripts/bootstrap-app-db-role\.sql$|infra/scripts/brain-release\.sh$)' ;;
    *) return 1 ;;
  esac
}

emit() {
  echo "$1=$2" >> "${GITHUB_OUTPUT:-/dev/stdout}"
  [ -n "${GITHUB_OUTPUT:-}" ] && echo "==> $1=$2"
  return 0
}

# decide <rc of the diff> <changed files, one per line>
decide() {
  local rc=$1 files=$2 area
  if [ "$rc" != 0 ]; then
    echo "::warning::could not read the diff, running every job (fail open). Said: $files"
    all; return
  fi
  if grep -qE "$ALWAYS" <<<"$files"; then all; return; fi
  for area in $AREAS; do
    if grep -qE "$(paths_for "$area")" <<<"$files"; then emit "$area" true; else emit "$area" false; fi
  done
}

all() {
  local area
  for area in $AREAS; do emit "$area" true; done
}

# Every tracked file a test reads from outside its own folder, through
# join(__dirname | import.meta.dirname, "..", ...) or new URL("..", import.meta.url):
# one path per line, resolved from the repo root. A directory whose file names
# are variables expands to the tracked files named by a string literal in the
# test, else to every file in it. A read through another variable
# (join(SRC, "..")) is not seen; this is the check on what the tests spell out.
test_reads() {
  python3 - "$@" <<'PY'
import os, re, subprocess, sys
tracked = subprocess.run(["git", "ls-files"], capture_output=True, text=True, check=True).stdout.split("\n")
under = lambda d: [t for t in tracked if t == d or t.startswith(d.rstrip("/") + "/")]
JOIN = re.compile(r'(?:join|resolve)\(\s*(?:__dirname|import\.meta\.dirname)\s*((?:,\s*"[^"\n]*")+)')
URL = re.compile(r'new URL\(\s*"([^"\n]*)"\s*,\s*import\.meta\.url')
found = set()
for root in sys.argv[1:]:
    for f in under(root):
        if not re.search(r"\.(test|spec)\.tsx?$", f):
            continue
        lines = open(f).read().split("\n")
        text = "\n".join(l for l in lines if not l.lstrip().startswith(("//", "*")))
        names = set(re.findall(r'"([\w.-]+\.[a-z]+)"', text))
        rels = [m.group(1) for m in URL.finditer(text)]
        rels += ["/".join(re.findall(r'"([^"\n]*)"', m.group(1))) for m in JOIN.finditer(text)]
        for rel in rels:
            path = os.path.normpath(os.path.join(os.path.dirname(f), rel))
            files = under(path) if path != "." and not path.startswith("..") else []
            found.update([path] if path in tracked else [t for t in files if os.path.basename(t) in names] or files)
print("\n".join(sorted(found)))
PY
}

self_test() {
  local fails=0 tmp got
  tmp=$(mktemp)
  # check <description> <area> <expected> <rc> <files>
  check() {
    local desc=$1 area=$2 want=$3; shift 3
    : > "$tmp"
    GITHUB_OUTPUT=$tmp decide "$@" > /dev/null
    got=$(sed -n "s/^$area=//p" "$tmp")
    if [ "$got" = "$want" ]; then echo "ok   — $desc"; else echo "FAIL — $desc: want $want, got '$got'"; fails=1; fi
  }

  check "api_integration: api source"                     api_integration true  0 'api/src/routes/places.ts'
  check "api_integration: shared source"                  api_integration true  0 'shared/src/sync.ts'
  check "api_integration: Logjam Web (Playwright smoke)"  api_integration true  0 'frontend/src/main.tsx'
  check "api_integration: the Expo push stub it starts"   api_integration true  0 'infra/scripts/expo-push-stub.mjs'
  check "api_integration: the simulated regions' boxes the e2e stub reads" api_integration true 0 'scripts/sim-regions/boxes.json'
  check "api_integration: the map cache vite.config.ts imports" api_integration true 0 'scripts/master-cache.mjs'
  check "api_integration: the map cache's types" api_integration true 0 'scripts/master-cache.d.mts'
  check "api_integration: topo module the guard imports"  api_integration true  0 'topo/worker.py'
  check "api_integration: the guard test"                 api_integration true  0 'topo/tests/test_status_guard_db.py'
  check "api_integration: topo requirements"              api_integration true  0 'topo/requirements.txt'
  check "api_integration: other topo test"                api_integration false 0 'topo/tests/test_labels.py'
  check "api_integration: topo renderer"                  api_integration false 0 'topo/renderers/a.py'
  check "api_integration: mobile only"                    api_integration false 0 'mobile/src/a.ts'
  check "api_integration: docs only"                      api_integration false 0 $'docs/a.md\nREADME.md'
  check "mobile: source"                                  mobile true  0 'mobile/app.json'
  check "mobile: shared source"                           mobile true  0 'shared/src/a.ts'
  check "mobile: api only"                                mobile false 0 'api/src/a.ts'
  check "mobile: the legal documents it links to"         mobile true  0 'frontend/public/tos.html'
  check "mobile: the emulator smoke workflow"             mobile true  0 '.github/workflows/mobile-emulator.yml'
  check "mobile: the action that builds its APK"          mobile true  0 '.github/actions/build-dev-apk/action.yml'
  check "mobile: the OTA publish workflow it reads"       mobile true  0 '.github/workflows/ota-hotfix.yml'
  check "mobile: the OTA rollback workflow it reads"      mobile true  0 '.github/workflows/ota-rollback.yml'
  check "mobile: the OTA plan workflow it reads"          mobile true  0 '.github/workflows/ota-plan.yml'
  check "mobile: the OTA preview workflow it reads"       mobile true  0 '.github/workflows/ota-preview.yml'
  check "migrations: a migration"                         migrations true  0 'api/prisma/migrations/2026/migration.sql'
  check "migrations: upgrade checks"                      migrations true  0 'api/prisma/upgrade-check/verify.sql'
  check "migrations: the Prisma version"                  migrations true  0 'api/package.json'
  check "migrations: the upgrade script"                  migrations true  0 'scripts/migration-upgrade-test.sh'
  check "migrations: the snapshot scrub"                  migrations true  0 'scripts/snapshot-scrub.sql'
  check "migrations: the snapshot scrub canary"           migrations true  0 'scripts/snapshot-scrub-canary.sh'
  check "migrations: api route"                           migrations false 0 'api/src/routes/a.ts'
  check "topo_e2e: worker source"                         topo_e2e true  0 'topo/pipeline.py'
  check "topo_e2e: worker image Dockerfile"               topo_e2e true  0 'topo/Dockerfile'
  check "topo_e2e: its stub and checks"                   topo_e2e true  0 'topo/tests/e2e/check.py'
  check "topo_e2e: the LiDAR block builder"               topo_e2e true  0 'topo/build_lidar_blocks.py'
  check "topo_e2e: the sample manifest"                   topo_e2e true  0 'scripts/sample-data.sha256'
  check "topo_e2e: the task definition"                   topo_e2e true  0 'infra/terraform/envs/prod/ecs.tf'
  check "topo_e2e: the settings it sends"                 topo_e2e true  0 'shared/src/topoSettings.ts'
  check "topo_e2e: another shared source"                 topo_e2e false 0 'shared/src/sync.ts'
  check "topo_e2e: a topo unit test"                      topo_e2e false 0 'topo/tests/test_labels.py'
  check "topo_e2e: a topo test that needs real GDAL"      topo_e2e true  0 'topo/tests/test_reprojection.py'
  check "topo_e2e: another that needs real GDAL"          topo_e2e true  0 'topo/tests/test_sharpen_units.py'
  check "topo_e2e: the world contours' GDAL test"       topo_e2e true  0 'topo/tests/test_world_contours.py'
  check "topo_e2e: the stub those tests import"          topo_e2e true  0 'topo/tests/_native_stub.py'
  check "topo_e2e: a shared source those tests read"     topo_e2e true  0 'shared/src/areaExport.ts'
  check "topo_e2e: the RunTask helper"                    topo_e2e true  0 'api/src/lib/ecsRunTask.ts'
  check "topo_e2e: the start route"                       topo_e2e true  0 'api/src/routes/topoJobs.ts'
  check "topo_e2e: the ECS client"                       topo_e2e true  0 'api/src/services/awsClients.ts'
  check "topo_e2e: api only"                              topo_e2e false 0 'api/src/routes/media.ts'
  check "topo_e2e: the schema its SQL runs against"       topo_e2e true  0 'api/prisma/schema.prisma'
  check "topo_e2e: a migration"                           topo_e2e true  0 'api/prisma/migrations/2026/migration.sql'
  check "topo_e2e: the seed"                              topo_e2e false 0 'api/prisma/seed.ts'
  check "any area: ci.yml"                                mobile true  0 $'docs/a.md\n.github/workflows/ci.yml'
  check "any area: this script"                           migrations true  0 'infra/scripts/ci-scope.sh'
  check "other workflow is not the gate"                  mobile false 0 '.github/workflows/smoke.yml'
  check "rollback_compat: a migration"                    rollback_compat true  0 'api/prisma/migrations/2026/migration.sql'
  check "rollback_compat: its workflow"                   rollback_compat true  0 '.github/workflows/rollback-compat.yml'
  check "rollback_compat: the schema alone"               rollback_compat false 0 'api/prisma/schema.prisma'
  check "terraform: a root"                               terraform true  0 'infra/terraform/envs/prod/ecs.tf'
  check "terraform: the brain's settings file"            terraform true  0 'infra/terraform/envs/prod/brain.auto.tfvars'
  check "terraform: the plan-summary script"              terraform true  0 'infra/scripts/plan-summary.mjs'
  check "terraform: its workflow"                         terraform true  0 '.github/workflows/terraform-ci.yml'
  check "terraform: another infra script"                 terraform false 0 'infra/scripts/deploy-guard.sh'
  check "terraform: a brain host file its guards read"    terraform true  0 'infra/brain/host/lib.sh'
  check "terraform: the watchdog source the plan zips"    terraform true  0 'infra/lambda/brain-watchdog/handler.py'
  check "setup_smoke: a nested lockfile"                  setup_smoke true  0 'frontend/package-lock.json'
  check "setup_smoke: the root lockfile"                  setup_smoke true  0 'package-lock.json'
  check "setup_smoke: mise.toml"                          setup_smoke true  0 'mise.toml'
  check "setup_smoke: topo requirements"                  setup_smoke true  0 'topo/requirements-test.txt'
  check "setup_smoke: the guide"                          setup_smoke true  0 'docs/dev-setup.md'
  check "setup_smoke: a package.json alone"               setup_smoke false 0 'api/package.json'
  check "brain_postgres: the image's config"             brain_postgres true  0 'infra/brain/postgres/postgresql.conf'
  check "brain_postgres: its tests"                       brain_postgres true  0 'infra/brain/postgres/tests/test.sh'
  check "brain_postgres: the Compose file that builds it" brain_postgres true  0 'docker-compose.yml'
  check "brain_postgres: other infra"                     brain_postgres false 0 'infra/scripts/deploy-guard.sh'
  check "brain_e2e: a host script"                        brain_e2e true  0 'infra/brain/host/boot.sh'
  check "brain_e2e: the Postgres image it builds"         brain_e2e true  0 'infra/brain/postgres/Dockerfile'
  check "brain_e2e: the API image's Dockerfile"           brain_e2e true  0 'api/Dockerfile'
  check "brain_e2e: a migration it runs"                  brain_e2e true  0 'api/prisma/migrations/2026/migration.sql'
  check "brain_e2e: the role script it reuses"            brain_e2e true  0 'scripts/bootstrap-app-db-role.sql'
  check "brain_e2e: the script that builds its release pointers" brain_e2e true  0 'infra/scripts/brain-release.sh'
  check "brain_e2e: api source"                           brain_e2e false 0 'api/src/routes/places.ts'
  check "brain_e2e: other infra"                          brain_e2e false 0 'infra/scripts/deploy-guard.sh'
  check "empty diff"                                      api_integration false 0 ''
  check "diff unreadable"                                 mobile true  128 'fatal: bad revision'

  local wf declared yml all_reads="" bad needs reads outs
  declared=$(tr ' ' '\n' <<<"$AREAS" | sort -u | tr '\n' ' ')
  ok_if() { if [ -z "$2" ]; then echo "ok   — $1"; else echo "FAIL — $1: $2"; fails=1; fi; }

  # Every file a test reads outside its package is in the area that runs the
  # test, so a PR that changes only that file does not skip the job. Each scan
  # must also find the reads we know of, or it has stopped matching.
  # check_reads <area> <floor> <own files, a regex> <test folders...>
  check_reads() {
    local area=$1 floor=$2 own=$3 reads read n bad=""; shift 3
    reads=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && test_reads "$@" | grep -vE "$own")
    n=$(grep -c . <<<"$reads")
    ok_if "$area: the scan of its tests' reads found at least $floor files outside its own" "$([ "$n" -ge "$floor" ] || echo "found $n; has the scan stopped matching?")"
    while IFS= read -r read; do
      [ -n "$read" ] && ! grep -qE "$(paths_for "$area")" <<<"$read" && bad="$bad $read"
    done <<<"$reads"
    ok_if "$area: every file its tests read is in paths_for $area" "${bad:+a test reads$bad: add it to paths_for $area and a case above}"
  }
  check_reads mobile 2 '^mobile/' mobile/src
  check_reads api_integration 5 '^(api/|frontend/e2e/)' api/src/__tests__ frontend/e2e

  # Every workflow that runs this script agrees with AREAS, in all three
  # places a skip could go wrong.
  for wf in "$(dirname "${BASH_SOURCE[0]}")"/../../.github/workflows/*.yml; do
    grep -q 'ci-scope\.sh scope' "$wf" || continue
    local name; name=$(basename "$wf")
    yml=$(grep -oE 'needs\.changes\.outputs\.[a-z0-9_]+' "$wf" | sed 's/.*\.//' | sort -u | tr '\n' ' ')
    all_reads="$all_reads $yml"
    # Each scoped job reads its area through the fail-open expression...
    bad=$(grep -E 'needs\.changes\.outputs\.' "$wf" | grep -vE "^    if: \\$\\{\\{ !cancelled\\(\\) && needs\\.changes\\.outputs\\.[a-z0-9_]+ != 'false' \\}\\}$" || true)
    ok_if "$name: every scoped job's if: fails open" "$bad"
    needs=$(grep -cE '^    needs: changes$' "$wf"); reads=$(grep -cE 'needs\.changes\.outputs\.' "$wf")
    ok_if "$name: every job that needs changes reads an area" "$([ "$needs" = "$reads" ] || echo "$needs jobs need changes, $reads read an area")"
    # ...and the changes job hands each area it reads its own value.
    bad=$(grep -E '^      [a-z0-9_]+: \$\{\{ steps\.scope\.outputs\.' "$wf" | sed -E 's/^ +([a-z0-9_]+): .*outputs\.([a-z0-9_]+) .*/\1 \2/' | awk '$1 != $2' || true)
    outs=$(grep -oE '^      [a-z0-9_]+: \$\{\{ steps\.scope\.outputs\.' "$wf" | sed -E 's/^ +([a-z0-9_]+):.*/\1/' | sort -u | tr '\n' ' ')
    ok_if "$name: the changes job outputs each area it reads, as itself" "$bad$([ "$outs" = "$yml" ] || echo " outputs [$outs], reads [$yml]")"
  done
  # Together the workflows read exactly the declared areas.
  yml=$(tr ' ' '\n' <<<"$all_reads" | grep . | sort -u | tr '\n' ' ')
  ok_if "the workflows read exactly the declared areas" "$([ "$yml" = "$declared" ] || echo "read [$yml], declared [$declared]")"

  # The diff lists both sides of a rename, unquoted, or a file moved out of an
  # area would scope as if it were never there.
  local repo files
  repo=$(mktemp -d)
  (cd "$repo" && git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m base \
    && mkdir -p api/prisma/migrations && echo x > api/prisma/migrations/m.sql && echo y > 'é.md' \
    && git add -A && git -c user.email=t@t -c user.name=t commit -q -m add \
    && git mv api/prisma/migrations/m.sql m.sql && git -c user.email=t@t -c user.name=t commit -q -m move)
  files=$(cd "$repo" && changed_files HEAD~1 HEAD)
  ok_if "a rename out of an area lists its old path" "$(grep -qx 'api/prisma/migrations/m.sql' <<<"$files" || echo "got: $files")"
  files=$(cd "$repo" && changed_files HEAD~2 HEAD~1)
  ok_if "a non-ASCII path is not quoted" "$(grep -qx 'é.md' <<<"$files" || echo "got: $files")"
  rm -rf "$repo"

  rm -f "$tmp"
  return $fails
}

changed_files() { git -c core.quotePath=false diff --name-only --no-renames "$1...$2"; }

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  case "${1:-}" in
    --self-test) self_test ;;
    all) all ;;
    scope)
      FILES=$(changed_files "${2:?base}" "${3:?head}" 2>&1)
      decide "$?" "$FILES"
      ;;
    *) echo "usage: $0 scope <base> <head> | all | --self-test" >&2; exit 2 ;;
  esac
fi
