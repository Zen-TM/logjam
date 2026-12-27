#!/usr/bin/env bash
# Runs signin.yaml with Maestro's logs and artifacts in a temporary directory,
# deleted when it ends: Maestro writes every inputText into its log, the test
# password included, and by default keeps that log under ~/.maestro/tests.
#
#   MAESTRO_TEST_EMAIL=... MAESTRO_TEST_PASSWORD=... mobile/e2e/signin.sh [maestro test options]
set -euo pipefail
: "${MAESTRO_TEST_EMAIL:?a test Cognito user, never a real account}" "${MAESTRO_TEST_PASSWORD:?}"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
maestro test "$(dirname "$0")/signin.yaml" --debug-output "$out" --test-output-dir "$out" "$@"
