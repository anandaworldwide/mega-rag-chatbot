#!/usr/bin/env bash
# Nightly Ananda family wiki sync on the crawler VM.  # pragma: allowlist secret
# Same work as: ingest_cli.py notion --site ananda  # pragma: allowlist secret
#
# Fail before Docker if NOTION_WIKI_API_KEY is missing or empty.
# flock keeps a timer run and a manual run from overlapping.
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
DOCKER="${DOCKER:-/usr/bin/docker}"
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

mkdir -p "$(dirname "${LOCK_FILE}")"
exec 9>"${LOCK_FILE}"
if ! flock -n 9; then
  echo "Wiki sync already holds the lock at ${LOCK_FILE}." >&2
  exit 1
fi

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "${MISSING_KEY_MSG}" >&2
  echo "Env file is missing: ${ENV_FILE}" >&2
  exit 1
fi

key_value="$(read_env_value NOTION_WIKI_API_KEY "${ENV_FILE}")"
if [[ -z "${key_value}" ]]; then
  echo "${MISSING_KEY_MSG}" >&2
  exit 1
fi
unset key_value

CONTAINER_NAME="ananda-wiki-sync-run"  # pragma: allowlist secret
"${DOCKER}" run --rm --name "${CONTAINER_NAME}" \
  --env-file "${ENV_FILE}" \
  "${IMAGE}" \
  /app/.venv/bin/python /app/crawler/bin/sync_notion_wiki.py --site "${SITE}"
