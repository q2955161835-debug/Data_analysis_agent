#!/usr/bin/env bash
set -euo pipefail

script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"
repo_root="$(cd "$script_dir/.." && pwd -P)"
server_dir="$repo_root/server"
web_dir="$repo_root/apps/web"
python="$repo_root/.venv/bin/python"

show_missing_dependency() {
  local message="$1"
  local install_command="$2"
  printf '%s\n请先执行：\n%s\n' "$message" "$install_command" >&2
  exit 1
}

stop_tracked_process_tree() {
  local process_id="$1"
  local child_process_id

  # 只递归清理本脚本启动的 PID 后代，绝不按端口或进程名匹配。
  while IFS= read -r child_process_id; do
    [ -n "$child_process_id" ] && stop_tracked_process_tree "$child_process_id"
  done < <(pgrep -P "$process_id" 2>/dev/null || true)

  kill "$process_id" 2>/dev/null || true
}

get_public_api_base() {
  local default_value="http://127.0.0.1:8000"
  local env_file="$repo_root/.env"
  local line value

  [ -f "$env_file" ] || {
    printf '%s\n' "$default_value"
    return
  }

  # Parse only the exact dotenv key needed by the Next.js child process.
  # Blank lines and comments are ignored; a missing or empty key uses the safe default.
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "$line" =~ ^[[:space:]]*NEXT_PUBLIC_API_BASE[[:space:]]*=[[:space:]]*(.*)$ ]]; then
      value="${BASH_REMATCH[1]}"
      value="${value#"${value%%[![:space:]]*}"}"
      value="${value%"${value##*[![:space:]]}"}"
      if [ -z "$value" ]; then
        printf '%s\n' "$default_value"
        return
      fi
      if [[ "$value" == \"*\" || "$value" == \'*\' ]]; then
        value="${value:1:${#value}-2}"
      fi
      printf '%s\n' "$value"
      return
    fi
  done < "$env_file"

  printf '%s\n' "$default_value"
}

server_pid=""
web_pid=""
cleanup() {
  if [ -n "$web_pid" ]; then
    stop_tracked_process_tree "$web_pid"
  fi
  if [ -n "$server_pid" ]; then
    stop_tracked_process_tree "$server_pid"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [ ! -x "$python" ]; then
  show_missing_dependency \
    "未找到仓库根目录的 Python 虚拟环境：$python" \
    "cd '$repo_root' && python3 -m venv .venv && .venv/bin/python -m pip install -e './server[dev]'"
fi

if ! command -v npm >/dev/null 2>&1; then
  show_missing_dependency "未找到 npm；请安装包含 npm 的 Node.js 后重试。" "安装 Node.js LTS 后重新运行脚本"
fi

if [ ! -d "$web_dir/node_modules" ]; then
  show_missing_dependency \
    "未找到前端依赖目录：$web_dir/node_modules" \
    "cd '$web_dir' && npm install"
fi

public_api_base="$(get_public_api_base)"

(
  cd "$server_dir"
  exec "$python" -m uvicorn app.main:app --host 127.0.0.1 --port 8000
) &
server_pid=$!

(
  cd "$web_dir"
  NEXT_PUBLIC_API_BASE="$public_api_base" exec npm run dev
) &
web_pid=$!

printf '后端 PID %s：http://127.0.0.1:8000/api/health\n' "$server_pid"
printf '前端 PID %s：http://127.0.0.1:3000\n' "$web_pid"
printf '前端 NEXT_PUBLIC_API_BASE：%s\n' "$public_api_base"
printf '按 Ctrl+C 停止。脚本只会清理以上两个进程及其子进程。\n'

# Bash 4.3's `wait -n` is not available on every supported environment. Poll both
# tracked PIDs so either service ending terminates this script and triggers cleanup.
while kill -0 "$server_pid" 2>/dev/null && kill -0 "$web_pid" 2>/dev/null; do
  sleep 1
done

if ! kill -0 "$server_pid" 2>/dev/null; then
  if wait "$server_pid"; then
    exit 0
  else
    exit "$?"
  fi
fi

if wait "$web_pid"; then
  exit 0
else
  exit "$?"
fi
