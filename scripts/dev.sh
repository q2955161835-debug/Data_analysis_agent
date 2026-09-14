#!/usr/bin/env bash
set -euo pipefail

script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"
repo_root="$(cd "$script_dir/.." && pwd -P)"
dsh_command="$repo_root/node_modules/.bin/dsh"
profile="${DA_HARNESS_PROFILE:-data-analysis}"
python="${DA_PYTHON:-$repo_root/.venv/bin/python}"

if [[ "${1:-}" == "--profile" ]]; then
  if [[ $# -lt 2 ]]; then
    printf '%s\n' 'PROFILE_NAME_REQUIRED' >&2
    exit 2
  fi
  profile="$2"
  shift 2
fi

if [[ ! "$profile" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
  printf '%s\n' 'PROFILE_NAME_INVALID' >&2
  exit 2
fi
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Node.js was not found. Install Node.js >=22.19.0 before starting the Profile.' >&2
  exit 1
fi
if ! node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)"; then
  printf '%s\n' 'Node.js >=22.19.0 is required.' >&2
  exit 1
fi
if ! command -v corepack >/dev/null 2>&1 || ! corepack pnpm --version >/dev/null; then
  printf '%s\n' 'The repository pnpm runtime is unavailable. Enable Corepack first.' >&2
  exit 1
fi
if [[ ! -x "$python" ]]; then
  printf 'Python Worker environment was not found: %s\n' "$python" >&2
  exit 1
fi
if ! "$python" --version >/dev/null 2>&1; then
  printf '%s\n' 'The configured Python interpreter could not be started.' >&2
  exit 1
fi
export DA_PYTHON="$python"
if [[ ! -x "$dsh_command" ]]; then
  printf 'DeepSeek Harness is not installed. Run: cd %q && corepack pnpm install --frozen-lockfile\n' "$repo_root" >&2
  exit 1
fi
if [[ -z "${DSH_HOME:-}" ]]; then
  printf '%s\n' 'DSH_HOME is required. Set it to an explicit non-system path before installing or starting a Profile.' >&2
  exit 1
fi
if [[ "$DSH_HOME" != /* ]]; then
  printf '%s\n' 'DSH_HOME must be an absolute path.' >&2
  exit 2
fi

profiles_root="${DSH_HOME%/}/profiles"
profile_dir="$profiles_root/$profile"
if [[ ! -f "$profile_dir/package.json" ]]; then
  printf "Profile '%s' is not installed under %s. Run scripts/profile-install.mjs first.\n" "$profile" "$profiles_root" >&2
  exit 1
fi

exec "$dsh_command" --profile "$profile" "$@"
