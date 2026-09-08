#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ "$(uname -s)" != Linux ]]; then
  echo 'CI_LINUX_REQUIRED' >&2
  exit 2
fi
mkdir -p try/tmp
mkdir -p try/tmp/bin
corepack enable --install-directory "$PWD/try/tmp/bin" pnpm
export PATH="$PWD/try/tmp/bin:$PATH"
export TMPDIR="$PWD/try/tmp"
export TEMP="$TMPDIR" TMP="$TMPDIR"
export MPLCONFIGDIR="$TMPDIR/matplotlib"
export DA_PYTHON="$PWD/.venv/bin/python"
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
if [[ ! -x "$DA_PYTHON" ]]; then
  echo 'CI_PYTHON_ENV_MISSING: create .venv and install python[dev] first' >&2
  exit 2
fi
# No credential discovery, profile start, live-model test or publishing belongs here.
unset DEEPSEEK_API_KEY DSH_HOME DA_HARNESS_HOME
node --version
corepack pnpm --version
"$DA_PYTHON" --version
corepack pnpm build
corepack pnpm typecheck
corepack pnpm test:offline
# In-memory capture also supports WSL mounts whose anonymous files cannot truncate.
corepack pnpm test:python --capture=sys
node scripts/doctor.mjs --offline
node scripts/assert-no-secret-leak.mjs
echo 'LINUX OFFLINE GATES PASSED'
