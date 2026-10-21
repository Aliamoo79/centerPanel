#!/usr/bin/env bash
set -Eeuo pipefail

log() {
  printf '[deploy %s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

fail() {
  printf '[deploy %s] ERROR: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >&2
  exit 1
}

on_error() {
  local exit_code=$?
  printf '[deploy %s] ERROR: command failed with exit %s at line %s: %s\n' \
    "$(date '+%Y-%m-%d %H:%M:%S')" "$exit_code" "${BASH_LINENO[0]:-unknown}" "${BASH_COMMAND}" >&2
  exit "$exit_code"
}

trap on_error ERR

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if [[ -f "$ROOT_DIR/.deploy-config" ]]; then
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.deploy-config"
fi
GIT_BRANCH="${GIT_BRANCH:-main}"
SYSTEMD_SERVICE="${SYSTEMD_SERVICE:-centerpanel}"
DEPLOY_NODE_HEAP_MB="${DEPLOY_NODE_HEAP_MB:-512}"

if ! [[ "$DEPLOY_NODE_HEAP_MB" =~ ^[0-9]+$ ]] || (( DEPLOY_NODE_HEAP_MB < 256 || DEPLOY_NODE_HEAP_MB > 1024 )); then
  fail "DEPLOY_NODE_HEAP_MB must be between 256 and 1024 MB"
fi

# Keep builds bounded and avoid parallel npm lifecycle processes competing for RAM.
export NODE_OPTIONS="--max-old-space-size=${DEPLOY_NODE_HEAP_MB}"
export npm_config_jobs=1
export CI="${CI:-1}"

if [[ ! -f "$ROOT_DIR/backend/.env" ]]; then
  fail "backend/.env is missing. Run sudo bash install.sh for the first installation."
fi

BACKUP_DIR="$ROOT_DIR/backups"
mkdir -p "$BACKUP_DIR"
DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ROOT_DIR/backend/.env" | tail -n1 | cut -d= -f2- | tr -d "\"'")"
if [[ "$DATABASE_URL" == file:* ]]; then
  DB_RELATIVE="${DATABASE_URL#file:}"
  DB_FILE="$ROOT_DIR/backend/prisma/${DB_RELATIVE#./}"
  if [[ -f "$DB_FILE" ]]; then
    cp "$DB_FILE" "$BACKUP_DIR/database-before-deploy-$(date +%Y%m%d-%H%M%S).db"
    find "$BACKUP_DIR" -type f -name 'database-before-deploy-*.db' -mtime +30 -delete
  fi
fi

log "[1/6] Pulling latest code..."
git -c safe.directory="$ROOT_DIR" pull --ff-only origin "$GIT_BRANCH"

log "[2/6] Installing backend dependencies (Node heap: ${DEPLOY_NODE_HEAP_MB} MB, npm jobs: 1)..."
npm ci --prefer-offline --no-audit --no-fund --prefix backend --jobs=1

log "[3/6] Preparing database and backend..."
(
  cd backend
  npx prisma generate
  npx prisma migrate deploy
  npm run build
)

log "[4/6] Installing frontend dependencies (npm jobs: 1)..."
npm ci --prefer-offline --no-audit --no-fund --prefix frontend --jobs=1

log "[5/6] Building frontend..."
npm run build --prefix frontend

log "[6/6] Restarting backend..."
if command -v systemctl >/dev/null 2>&1 && systemctl cat "$SYSTEMD_SERVICE" >/dev/null 2>&1; then
  if ! systemctl restart "$SYSTEMD_SERVICE"; then
    printf '[deploy %s] ERROR: systemd restart failed for %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$SYSTEMD_SERVICE" >&2
    systemctl status "$SYSTEMD_SERVICE" --no-pager --full >&2 || true
    journalctl -u "$SYSTEMD_SERVICE" -n 50 --no-pager >&2 || true
    exit 1
  fi
  if ! systemctl is-active --quiet "$SYSTEMD_SERVICE"; then
    printf '[deploy %s] ERROR: %s is not active after restart\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$SYSTEMD_SERVICE" >&2
    systemctl status "$SYSTEMD_SERVICE" --no-pager --full >&2 || true
    journalctl -u "$SYSTEMD_SERVICE" -n 50 --no-pager >&2 || true
    exit 1
  fi
  if ! systemctl reload nginx; then
    printf '[deploy %s] ERROR: nginx reload failed\n' "$(date '+%Y-%m-%d %H:%M:%S')" >&2
    systemctl status nginx --no-pager --full >&2 || true
    journalctl -u nginx -n 50 --no-pager >&2 || true
    exit 1
  fi
elif command -v pm2 >/dev/null 2>&1 && [[ -n "${PM2_APP_NAME:-}" ]]; then
  if ! pm2 restart "$PM2_APP_NAME" --update-env; then
    printf '[deploy %s] ERROR: PM2 restart failed for %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$PM2_APP_NAME" >&2
    pm2 logs "$PM2_APP_NAME" --lines 50 --nostream >&2 || true
    exit 1
  fi
elif command -v pm2 >/dev/null 2>&1 && pm2 jlist | grep -F '"pm_id"' >/dev/null; then
  if ! pm2 restart all --update-env; then
    printf '[deploy %s] ERROR: PM2 restart failed\n' "$(date '+%Y-%m-%d %H:%M:%S')" >&2
    pm2 logs --lines 50 --nostream >&2 || true
    exit 1
  fi
else
  fail "No CenterPanel systemd service or PM2 process was found. Run sudo bash install.sh first."
fi

BACKEND_PORT="$(awk -F= '$1 == "PORT" { value = $2 } END { print value }' "$ROOT_DIR/backend/.env")"
BACKEND_PORT="${BACKEND_PORT:-4000}"
if ! [[ "$BACKEND_PORT" =~ ^[0-9]+$ ]] || (( BACKEND_PORT < 1 || BACKEND_PORT > 65535 )); then
  fail "Invalid backend PORT in backend/.env: $BACKEND_PORT"
fi

log "Checking backend health on 127.0.0.1:${BACKEND_PORT}..."
if ! curl -fsS --max-time 10 "http://127.0.0.1:${BACKEND_PORT}/api/health" >/dev/null; then
  printf '[deploy %s] ERROR: backend health check failed or timed out\n' "$(date '+%Y-%m-%d %H:%M:%S')" >&2
  if command -v systemctl >/dev/null 2>&1 && systemctl cat "$SYSTEMD_SERVICE" >/dev/null 2>&1; then
    systemctl status "$SYSTEMD_SERVICE" --no-pager --full >&2 || true
    journalctl -u "$SYSTEMD_SERVICE" -n 50 --no-pager >&2 || true
  elif command -v pm2 >/dev/null 2>&1; then
    pm2 logs "${PM2_APP_NAME:-all}" --lines 50 --nostream >&2 || true
  fi
  exit 1
fi

log "Deployment completed successfully."
