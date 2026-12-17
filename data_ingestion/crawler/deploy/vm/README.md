# Crawler VM (Lightsail / dedicated Linux) — install notes

Paste-ready **systemd** units and helper scripts for production: bounded Docker runs, SQLite backups, daily email report,
failure notification (rough parity with “something failed in the cloud” alerting), and the Ananda family wiki sync every 3 hours  <!-- pragma: allowlist secret -->
(Pacific Time). This repo holds the unit files. A human copies them onto the VM.

All paths below assume host layout from [CLOUD-DEPLOYMENT.md](../CLOUD-DEPLOYMENT.md):

```text
/srv/ananda-crawler/
  db/  logs/  env/  backups/
```

## One-time host setup

### Lightsail / small RAM: add swap (recommended)

Aside from **SSH keys** (key-only login, no password), production setup on a **2 GB** (or similar) Lightsail instance
needed **swap** or the host became overloaded very quickly once Docker + Playwright/Firefox + spaCy workloads ran.

Add a swapfile early (sizes are examples—tune to your bundle):

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Optional: lower swappiness slightly if you prefer RAM first (`vm.swappiness=10` in `sysctl.d`). Reboot once to confirm
swap comes up from `/etc/fstab`.

1. Install Docker and add your admin user to the `docker` group; install **`sqlite3`** for backups (`sudo apt install sqlite3`).
2. Build the image (from repo on the VM): see `CLOUD-DEPLOYMENT.md`.
3. Install scripts to `/usr/local/bin`:

   ```bash
   sudo install -m 0755 deploy/vm/backup-sqlite.sh /usr/local/bin/ananda-crawler-backup-sqlite.sh
   sudo install -m 0755 deploy/vm/ananda-crawler-notify-failure.sh /usr/local/bin/ananda-crawler-notify-failure.sh
   sudo install -m 0755 deploy/vm/ananda-wiki-sync.sh /usr/local/bin/ananda-wiki-sync.sh  # pragma: allowlist secret
   ```

4. Copy systemd units and enable timers (edit files first if your paths or site differ):

   ```bash
   sudo cp deploy/vm/ananda-crawler.service /etc/systemd/system/
   sudo cp deploy/vm/ananda-crawler.timer /etc/systemd/system/
   sudo cp deploy/vm/ananda-crawler-daily-report.service /etc/systemd/system/
   sudo cp deploy/vm/ananda-crawler-daily-report.timer /etc/systemd/system/
   sudo cp deploy/vm/ananda-crawler-orphan-reconcile.service /etc/systemd/system/
   sudo cp deploy/vm/ananda-crawler-orphan-reconcile.timer /etc/systemd/system/
   sudo cp deploy/vm/ananda-crawler-orphan-reconcile-failure-notify.service /etc/systemd/system/
   sudo cp deploy/vm/ananda-crawler-backup.service /etc/systemd/system/
   sudo cp deploy/vm/ananda-crawler-backup.timer /etc/systemd/system/
   sudo cp deploy/vm/ananda-crawler-failure-notify.service /etc/systemd/system/
   sudo cp deploy/vm/ananda-wiki-sync.service /etc/systemd/system/  # pragma: allowlist secret
   sudo cp deploy/vm/ananda-wiki-sync.timer /etc/systemd/system/  # pragma: allowlist secret
   sudo systemctl daemon-reload
   sudo systemctl enable --now ananda-crawler.timer
   sudo systemctl enable --now ananda-crawler-daily-report.timer
   sudo systemctl enable --now ananda-crawler-orphan-reconcile.timer
   sudo systemctl enable --now ananda-crawler-backup.timer
   sudo systemctl enable --now ananda-wiki-sync.timer  # pragma: allowlist secret
   ```

5. **Rebuild the image** after pulling commits that add `notify_systemd_failure.py`, then `sudo systemctl start ananda-crawler.service` once to verify.

## What each unit does

| Unit / script | Role |
|---------------|------|
| `ananda-crawler.service` + `.timer` | Hourly bounded `docker run` crawl (PT window in the timer). |
| `ananda-crawler-daily-report.service` + `.timer` | Daily `daily_report.py` email (queue / activity / wiki sync health; optional CloudWatch section unused on VM). |  <!-- pragma: allowlist secret -->
| `ananda-crawler-orphan-reconcile.service` + `.timer` | Weekly `reconcile_orphaned_vectors.py --apply-if-safe --email-report --max-runtime-seconds 7140` (read-only DB; auto-delete within 5% guard; also liveness-checks system-prompt URLs; 2h systemd timeout; `SuccessExitStatus=2` for guard-blocked / dead-prompt review). |
| `ananda-crawler-orphan-reconcile-failure-notify.service` | Optional manual backup notifier (not wired via `OnFailure` — the script emails all outcomes when `--email-report` is set). |
| `ananda-crawler-backup.service` + `.timer` | Nightly `sqlite3 .backup` into `/srv/ananda-crawler/backups/`; retention via `RETENTION_DAYS` (default 14) in the script. |
| `ananda-crawler-failure-notify.service` | Started when `ananda-crawler.service` fails; runs Docker + `notify_systemd_failure.py` to send ops email. |
| `ananda-wiki-sync.service` + `.timer` | Family wiki sync every 3 hours at minute 30 (PT). TimeoutStartSec=5400. ExecStopPost removes the leftover wiki-sync-run container only on timeout. The wrapper checks `NOTION_WIKI_API_KEY`, takes a flock, then runs Docker. A late run skips. It does not stack. After each run the wrapper writes `wiki-sync-status.json`. |  <!-- pragma: allowlist secret -->

## Family wiki sync every 3 hours

The timer fires every 3 hours at minute 30 in **America/Los_Angeles** (Pacific Time): 00:30, 03:30, 06:30, 09:30, 12:30, 15:30, 18:30, and 21:30 PT. Backup is 03:15 PT. The crawler window starts at 07:00 PT. The daily report is 08:00 PT. `Timezone=America/Los_Angeles` sets that calendar. `Persistent=true` runs a missed fire after boot. `TimeoutStartSec=5400` (90 minutes) stops a long run. `ExecStopPost` runs `docker rm -f` on the leftover `wiki-sync-run` container only when `SERVICE_RESULT=timeout`. A busy-lock exit does not remove a live manual run. The wrapper trap also removes only the container that process started. The lock makes a late run skip. It does not stack.

This repo holds the unit files only. A human installs them on the VM. Rebuild the crawler image after this commit so the image contains `data_ingestion/notion/` and `crawler/bin/sync_notion_wiki.py`. The current image lacks `ingest_cli.py`. That CLI imports audio, YouTube, library, and Crystal at import time, so the unit does not run it.

### Env file and key

The wrapper reads `/srv/ananda-crawler/env/.env.ananda`. Set `NOTION_WIKI_API_KEY` in that file. This is not the crawler file `.env.ananda-public`. A missing file, a missing key, or a blank key prints `NOTION_WIKI_API_KEY is not set. Sync did not start.` and exits before Docker starts. The run does not do a partial sync.  <!-- pragma: allowlist secret -->

Reuse crawler env **names** that match. Put Luca values in `.env.ananda`. `PINECONE_INGEST_INDEX_NAME` in the crawler file is the Vivek index. The wiki write uses the Luca ingest index.  <!-- pragma: allowlist secret -->

| Input | Why the sync needs it | In the crawler env? |
| ----- | --------------------- | ------------------- |
| `/srv/ananda-crawler/env/.env.ananda` | Luca env file for `--env-file` | New. Crawler units use `.env.ananda-public`. |  <!-- pragma: allowlist secret -->
| `NOTION_WIKI_API_KEY` | Notion read token | New. Not in crawler units or crawler README. |
| `PINECONE_INGEST_INDEX_NAME` | Index the sync writes | Name is in the crawler README. Value must be the Luca ingest index, not Vivek. |
| `PINECONE_API_KEY` | Pinecone auth | Name is in the crawler README. |
| `OPENAI_API_KEY` | Embeddings | Name is in the crawler README. |
| `OPENAI_INGEST_EMBEDDINGS_MODEL` | Embedding model | Name is in the crawler README. |
| `OPENAI_INGEST_EMBEDDINGS_DIMENSION` | Embedding size | OpenAIEmbeddings requires it. Crawler tests set it. Crawler README does not list it. Not known from the unit files. |
| `S3_BUCKET_NAME` | Wiki state object `ingestion/state/notion-wiki/ananda.json` | Ingest requires it. Crawler README and units do not list it. New / not known. |  <!-- pragma: allowlist secret -->
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` | S3 API, unless the VM uses an instance profile | `daily_report.py` reads these names for optional CloudWatch. Unit files do not show the env file body. Not known. |
| `wiki_roots.json` | Named Notion roots | The image holds `/app/data_ingestion/notion/wiki_roots.json` after the image rebuild. No extra mount. Rebuild the image after a roots change. |

### Lock and manual run

The wrapper takes a non-blocking flock on `/srv/ananda-crawler/wiki-sync.lock`. A timer run and a manual run cannot overlap. The second run exits. The lock makes a late run skip. It does not stack. Use the wrapper or the systemd unit. Do not run `docker` by hand for this sync.  <!-- pragma: allowlist secret -->

```bash
sudo -u ubuntu /usr/local/bin/ananda-wiki-sync.sh  # pragma: allowlist secret
sudo systemctl start ananda-wiki-sync.service  # pragma: allowlist secret
```

Check the timer and logs:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now ananda-wiki-sync.timer  # pragma: allowlist secret
systemctl list-timers 'ananda-wiki-sync*'  # pragma: allowlist secret
journalctl -u ananda-wiki-sync.service -n 50 --no-pager  # pragma: allowlist secret
```

### Wiki sync status and daily report

After each completed run the wrapper writes `/srv/ananda-crawler/wiki-sync-status.json`. The file stores last success time (UTC ISO-8601), recent failure times, last run status, and a `key_missing` flag. It does not store secrets. A lock skip does not write a new status. The daily report container already uses the `/srv/ananda-crawler:/app/data` mount (`DATA_DIR=/app/data`), so it reads `/app/data/wiki-sync-status.json`. A missing file prints `Wiki sync: not installed` and does not mark the report unhealthy. No success in the last 8 hours, or a missing key on the last run, marks the report UNHEALTHY. The email subject and a top alert block then state the wiki sync reason. Unhealthy reports send on any day.  <!-- pragma: allowlist secret -->

## Backup retention

`ananda-crawler-backup-sqlite.sh` honors:

- `DATA_ROOT` (default `/srv/ananda-crawler`)
- `SITE` (default `ananda-public`)
- `RETENTION_DAYS` (default `14`)

Override in `ananda-crawler-backup.service` with `Environment=` lines if needed.

## systemd version note

`Timezone=` in `[Timer]` requires **systemd 249+** (Ubuntu 22.04+). If your image is older, use `OnCalendar=` in UTC or set the system timezone to `America/Los_Angeles` and omit `Timezone=`.

## Operational checks

```bash
systemctl list-timers 'ananda-crawler*'
systemctl list-timers 'ananda-wiki-sync*'  # pragma: allowlist secret
journalctl -u ananda-crawler.service -n 100 --no-pager
journalctl -u ananda-crawler-daily-report.service -n 50 --no-pager
journalctl -u ananda-crawler-orphan-reconcile.service -n 50 --no-pager
journalctl -u ananda-crawler-backup.service -n 20 --no-pager
journalctl -u ananda-wiki-sync.service -n 50 --no-pager  # pragma: allowlist secret
```
