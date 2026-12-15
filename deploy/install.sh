#!/usr/bin/env bash
set -euo pipefail

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
fi

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="/srv/maia/maia-connect"
DATA_DIR="/var/lib/maia-connect"
ENV_DIR="/etc/maia-connect"
ENV_FILE="${ENV_DIR}/maia-connect.env"
SERVICE_USER="maia"

run() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[dry-run] $*"
  else
    "$@"
  fi
}

echo "Maia Connect native Linux installer (dry-run=${DRY_RUN})"
echo "Source: ${SRC_DIR} -> Target: ${APP_DIR}"

if [[ "$DRY_RUN" -eq 0 && "$(id -u)" -ne 0 ]]; then
  echo "Error: run with sudo (or pass --dry-run to preview)." >&2
  exit 1
fi

if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  run useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
fi

run install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$DATA_DIR"
run install -d -m 0750 -o root -g "$SERVICE_USER" "$ENV_DIR"
run install -d -m 0755 -o "$SERVICE_USER" -g "$SERVICE_USER" "$APP_DIR"

run rsync -a --delete \
  --exclude '.git' \
  --exclude 'data/' \
  --exclude '.env' \
  --exclude '.env.*' \
  "${SRC_DIR}/" "${APP_DIR}/"

run chown -R "${SERVICE_USER}:${SERVICE_USER}" "$APP_DIR"

if [[ ! -f "$ENV_FILE" ]]; then
  run install -m 0640 -o root -g "$SERVICE_USER" "${SRC_DIR}/deploy/maia-connect.env.example" "$ENV_FILE"
  echo "Created ${ENV_FILE} — review credentials before switching to WHATSAPP_MODE=whatsapp."
else
  echo "Preserved existing ${ENV_FILE}."
fi

run install -m 0644 "${SRC_DIR}/deploy/maia-connect-api.service" /etc/systemd/system/maia-connect-api.service
run install -m 0644 "${SRC_DIR}/deploy/maia-connect-worker.service" /etc/systemd/system/maia-connect-worker.service
run systemctl daemon-reload
run systemctl enable --now maia-connect-api.service maia-connect-worker.service

echo "Done. Verify with: sudo systemctl status maia-connect-api maia-connect-worker"
