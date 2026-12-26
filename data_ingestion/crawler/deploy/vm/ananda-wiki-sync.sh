#!/usr/bin/env bash
# Ananda family wiki sync on the crawler VM. Timer: every 3 hours PT.  # pragma: allowlist secret
# Same work as: ingest_cli.py notion --site ananda  # pragma: allowlist secret
#
# Fail before Docker if NOTION_WIKI_API_KEY is missing or empty.
# flock keeps a timer run and a manual run from overlapping.
# After each completed run the wrapper writes wiki-sync-status.json.
# The file stores timestamps and flags only. It does not store secrets.
#
# Manual run (same lock as the systemd unit):
#   sudo -u ubuntu /usr/local/bin/ananda-wiki-sync.sh  # pragma: allowlist secret
#   sudo systemctl start ananda-wiki-sync.service  # pragma: allowlist secret

set -euo pipefail

DATA_ROOT="${DATA_ROOT:-/srv/ananda-crawler}"  # pragma: allowlist secret
SITE="${SITE:-ananda}"  # pragma: allowlist secret
IMAGE="${CRAWLER_IMAGE:-ananda-crawler:latest}"  # pragma: allowlist secret
ENV_FILE="${ENV_FILE:-${DATA_ROOT}/env/.env.${SITE}}"
LOCK_FILE="${LOCK_FILE:-${DATA_ROOT}/wiki-sync.lock}"
STATUS_FILE="${STATUS_FILE:-$(dirname "${LOCK_FILE}")/wiki-sync-status.json}"
DOCKER="${DOCKER:-/usr/bin/docker}"
PYTHON="${PYTHON:-python3}"
MISSING_KEY_MSG="NOTION_WIKI_API_KEY is not set. Sync did not start."

read_env_value() {
  local key="$1"
  local file="$2"
  local line value
  line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${key}=" "${file}" | tail -n 1 || true)"
  if [[ -z "${line}" ]]; then
    printf '%s' ""
    return 0
  fi
  value="${line#*=}"
  value="${value%$'\r'}"
  case "${value}" in
    \"*\") value="${value:1:${#value}-2}" ;;
    \'*\') value="${value:1:${#value}-2}" ;;
  esac
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "${value}"
}

write_wiki_status() {
  local last_run_status="$1"
  local key_missing="$2"
  "${PYTHON}" - "${STATUS_FILE}" "${last_run_status}" "${key_missing}" <<'PY'
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

path = Path(sys.argv[1])
run_status = sys.argv[2]
key_missing = sys.argv[3] == "true"
now = datetime.now(timezone.utc)
now_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
cutoff = now - timedelta(hours=24)

data: dict = {}
if path.exists():
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(loaded, dict):
            data = loaded
    except (OSError, json.JSONDecodeError, TypeError):
        data = {}

last_success = data.get("last_success_at")
if not isinstance(last_success, str) or not last_success.strip():
    last_success = None

raw_failures = data.get("recent_failures") or []
failures = [item for item in raw_failures if isinstance(item, str)]

if run_status == "success":
    last_success = now_iso
    key_missing = False
else:
    failures.append(now_iso)


def parse_iso(value: str) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


kept = []
for item in failures:
    parsed = parse_iso(item)
    if parsed is not None and parsed >= cutoff:
        kept.append(item)

payload = {
    "last_success_at": last_success,
    "recent_failures": kept,
    "last_run_status": run_status,
    "key_missing": key_missing,
}
path.parent.mkdir(parents=True, exist_ok=True)
tmp = path.with_name(path.name + ".tmp")
tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
tmp.replace(path)
PY
}

mkdir -p "$(dirname "${LOCK_FILE}")"
exec 9>"${LOCK_FILE}"
if ! flock -n 9; then
  echo "Wiki sync already holds the lock at ${LOCK_FILE}." >&2
  exit 1
fi

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "${MISSING_KEY_MSG}" >&2
  echo "Env file is missing: ${ENV_FILE}" >&2
  write_wiki_status key_missing true
  exit 1
fi

key_value="$(read_env_value NOTION_WIKI_API_KEY "${ENV_FILE}")"
if [[ -z "${key_value}" ]]; then
  echo "${MISSING_KEY_MSG}" >&2
  write_wiki_status key_missing true
  exit 1
fi
unset key_value

CONTAINER_NAME="ananda-wiki-sync-run"  # pragma: allowlist secret
# Remove only the container this process started. A busy-lock exit must not
# touch a live manual run that already holds the flock.
CONTAINER_STARTED=0
cleanup_own_container() {
  if [[ "${CONTAINER_STARTED}" -eq 1 ]]; then
    "${DOCKER}" rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true
    CONTAINER_STARTED=0
  fi
}
trap cleanup_own_container TERM INT
set +e
"${DOCKER}" run --rm --name "${CONTAINER_NAME}" \
  --env-file "${ENV_FILE}" \
  "${IMAGE}" \
  /app/.venv/bin/python /app/crawler/bin/sync_notion_wiki.py --site "${SITE}" &
docker_pid=$!
CONTAINER_STARTED=1
wait "${docker_pid}"
docker_rc=$?
CONTAINER_STARTED=0
trap - TERM INT
set -e
if [[ "${docker_rc}" -eq 0 ]]; then
  write_wiki_status success false
else
  write_wiki_status failure false
fi
exit "${docker_rc}"
