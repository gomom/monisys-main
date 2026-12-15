#!/usr/bin/env bash
# TEST ONLY: stop the test stack and delete its volumes (all test data).
set -euo pipefail
: "${TEST_STACK_DIR:?set TEST_STACK_DIR}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TEST_STACK_DIR="$TEST_STACK_DIR" docker compose -p monisys-test --env-file "$TEST_STACK_DIR/.env" \
  -f "$ROOT/deploy/docker-compose.yml" -f "$ROOT/deploy/test-stack/compose.test.yml" down -v
