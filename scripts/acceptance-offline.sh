#!/usr/bin/env bash
set -euo pipefail

run_gate() {
  local name="$1"
  shift
  printf 'GATE %s: RUNNING\n' "$name"
  "$@"
  printf 'GATE %s: PASSED\n' "$name"
}

PYTHON_BIN="${PYTHON_BIN:-./.venv/Scripts/python.exe}"
if [[ ! -x "$PYTHON_BIN" ]]; then
  PYTHON_BIN="${PYTHON_BIN_FALLBACK:-python3}"
fi

run_gate typecheck corepack pnpm typecheck
run_gate core-ts-regression corepack pnpm vitest run packages/profile-data-analysis/tests packages/workspace/tests packages/workflow-core/tests packages/tools/tests tests/integration/delivery-publish.spec.ts
run_gate core-python-regression "$PYTHON_BIN" -m pytest python/tests/capabilities/enterprise/test_service.py python/tests/capabilities/delivery/test_package.py python/tests/capabilities/validation/test_service.py -q
run_gate plugin-golden-path-network-0 corepack pnpm vitest run tests/e2e/offline-plugin-golden-path.spec.ts
run_gate plugin-worker-pipeline "$PYTHON_BIN" -m pytest python/tests/e2e/test_plugin_golden_worker.py -q
run_gate artifact-readability "$PYTHON_BIN" -m pytest python/tests/capabilities/validation/test_files.py -q

printf 'OFFLINE ACCEPTANCE PASSED\n'
