# Project Memory - Essential Lessons Learned

## Critical Bug Patterns to Avoid

### HTML Processing Issues

- **Issue**: Inline tags like `<em>`, `<strong>`, `<span>` incorrectly treated as paragraph boundaries
- **Fix**: Use `soup.get_text()` without separator parameter, handle block vs inline elements separately
- **Location**: `data_ingestion/utils/text_processing.py`

### Python @patch Decorator Paths When Refactoring

- **Issue**: `@patch` decorators need path updates when modules are moved
- **Fix**: Update both import statements AND @patch decorator paths
- **Critical Rule**: Patch where the function is **USED**, not where it's **DEFINED**
- **Example**: If `crawl_loop.py` does `from .browser import _setup_crawler_browser`, patch
  `crawler.crawl_loop._setup_crawler_browser`, NOT `crawler.browser._setup_crawler_browser`
- **Pattern**: `@patch("data_ingestion.audio_video.s3_utils.*")` → `@patch("data_ingestion.utils.s3_utils.*")`

### Python Relative Imports for Both Module and Direct Execution

- **Issue**: Relative imports (`from .config import ...`) fail when running script directly
- **Fix**: Use try/except to support both execution modes:

```python
try:
    from .config import load_config  # Module execution
except ImportError:
    from config import load_config  # type: ignore  # Direct execution
```

- **Apply to**: All modules with relative imports when refactoring to submodules

### Environment Variables Don't Persist

- **Issue**: Environment variables don't persist across terminal sessions
- **Fix**: Always source `.env.ananda` and set variables in same shell session before running scripts
- **Critical**: Check which embedding models you're actually comparing

### Package-lock.json Changes

- **Issue**: Root `npm install` adds unnecessary platform-specific packages
- **Fix**: Always discard with `git checkout package-lock.json` - they're optional dependencies

## Performance and Architecture Decisions

### Chunking Strategy - PROVEN OPTIMAL

- **Current**: 600 tokens, 20% overlap with spaCy sentence-boundary chunking
- **Result**: 70%+ target range compliance (225-450 words)
- **Don't change**: All evaluations show current system is optimal

### Audio/Video Chunking Strategy

- **Rule**: Keep timestamp alignment **word-based** (derive `start_time`/`end_time` from Whisper word timestamps) to
  avoid drift.
- **Tuning**: You can increase chunk size for retrieval quality without affecting timestamp correctness by changing the
  **word-count target**, not by mapping text chunks back onto words.

### Embedding Models

- **Production**: text-embedding-3-large (3072D) - current production embedding model
- **Index naming**: Production indexes use a date and a model tag. Read the live name from `PINECONE_INDEX_NAME`
  (set per site in Vercel). Do not write a specific production index name in docs.
- **Note**: An earlier memory note claiming ada-002/1536D was production (and that 3-large degrades performance) was incorrect; do not reintroduce it

### Rate Limiting Implementation

- **Tool**: Redis-based with exponential backoff
- **Location**: `web/src/utils/server/genericRateLimiter.ts`
- **Cleanup**: Use cron job to prune old entries

## Development Workflow

### Interrupted work

- If the user interrupts a task, bookmark what was unfinished and resume it when the interruption is over, without waiting to be asked.
- The bookmark is the unfinished task, the next concrete step, and any file already edited for it.

### Agent mode

- When the session is in agent mode and the topic is an active problem, implement the code changes you recommend. Do not stop at advice unless the user says they want to discuss and not implement yet.

### Vivek 404 source links

- Vivek (`ananda-public`) is instructed to cite **only** Resource Links from `web/site-config/prompts/ananda-public-base.txt`. A 404 source is often a **stale hardcoded whitelist URL**, not a Pinecone/crawler orphan.
- Keep Resource Links as durable hubs. Example responses must reuse those hubs (or GETHUMAN / geo-tool websites), not article slugs, `-reviews` pages, or dated event paths.
- Weekly `reconcile_orphaned_vectors.py` (same name/timer; do not rename) also probes prompt HTTP(S) URLs and emails 404s plus URLs outside Resource Links. The ananda-public run checks both Vivek (`ananda-public-base.txt`) and Luca (`ananda-base.txt`). Skip `notion.so` (login-walled wiki links, fine for Luca users) and `maps.google.com`. The crawler image must copy `web/site-config/prompts/`.
- Confirm with `bin/search_chatbot_content.py --site ananda-public --term "<slug>" -e prod --firestore-only` and grep the public prompt. Then check the live crawler DB / Pinecone for the current permalink (slug and `/meditation-support/` vs `/free-meditation-support/`).
- Production crawler SQLite lives on the Lightsail VM (`ubuntu@44.253.199.146`, `/srv/ananda-crawler/db/crawler_queue_ananda-public.db`). The old `download-database-from-efs.sh` was removed with Fargate; copy with `sqlite3 ".backup"` then `scp`.

### Vercel CLI (Ananda production)

- Use the shell alias **`vercel-ananda`** (all lowercase) for Ananda Web Services deployments — not `--scope
  vercel-ananda` (that slug does not exist as a team scope).
- `vercel-ananda` is a bash alias that injects the Ananda team token; plain `vercel` uses personal credentials and
  cannot access `ananda-web-services-projects/ananda-chatbot`.
- Inspect failed builds: `vercel-ananda inspect <deployment-url> --logs`

### Local Next dev (`web`)

- `npm run dev` with no site argument lists sites in `web/scripts/dev.js`; **Enter** defaults to Luca (`ananda`), which is always option **1**.

### Live semantic query suites (`test:queries:*`)

- Always run against **localhost**. `.env.ananda` / `.env.ananda-public` already set `NEXT_PUBLIC_BASE_URL=http://localhost:3000`.
- Restart the local Next server with the **matching site selected** first: Luca suite (`test:queries:ananda`) needs `ananda`; Vivek suite (`test:queries:ananda-public`) needs `ananda-public`.
- Do **not** point these suites at production (`vivek.ananda.org`, `luca.ananda.org`). Wrong host or wrong local site yields JWT 401 / site-mismatch errors.

### Next.js 16 Upgrade Note

- This repo currently uses a custom `webpack` config in `web/next.config.mjs`
- When running Next.js 16, keep `next build` and `next dev` explicit with `--webpack` unless the app is intentionally migrated to Turbopack
- The request interceptor is `web/src/proxy.ts` (Next 16 does not load `web/middleware.ts`). On `requireLogin: true` sites, logged-out `GET /api/chats` and `GET /api/document/` return 401. `GET /api/share/{id}` and `/share/{id}` stay public.
- Python tooling is standardized on Python 3.11 with `uv` at the repo root.
- Prefix Python commands in this project with `uv run` by default, including CLI scripts and test commands.
- `uv.lock` is the source of truth; exported `requirements.txt` files are compatibility artifacts generated by `bin/export-python-requirements.sh`.
- The repo enforces a 7-day dependency cooldown with `exclude-newer = "7 days"` for Python and `.npmrc` `min-release-age=7` for Node.
- The 7-day dependency cooldown is a hard security rule. Do not add package-specific `exclude-newer` exceptions or bypass the cooldown to pull newer releases early, even for security fixes; handle those with temporary audit ignores until the fix ages past seven days.
- Downvote-to-Notion routing supports two modes: prefer `NOTION_DOWNVOTE_TASK_DATABASE_ID` for board row creation
  (status hard-set to `To Do`), and use `NOTION_DOWNVOTE_PARENT_PAGE_ID` only as fallback page-under-parent mode.
- Downvote admin UI is being simplified toward a single triage flow (no legacy adminAction buttons), with explicit
  action labels and `classified` as the default review queue filter.
- Kanban reuse rule: when routing a single event to Notion, only reuse an existing cluster task if that task status is
  active (`To Do` or `Doing`); otherwise create a new task for reopened/new work.
- Notion workflow lane detection should support custom property names and `status`/`select`/`multi_select` types, and
  route new items by option name `To Do`.
- Downvote Notion task examples should include direct links back to the original shared answer page (`/share/<answerDocId>`).
- Downvote queue filtering reads `feedbackTriageStatus` from the answer mirror doc, so any operator/digest status change
  must update both event `triageStatus` and answer `feedbackTriageStatus`.
- Respect existing Notion board ordering; do not inject custom placement/order properties from app code.
- Downvote review cards should keep stable height/scroll context after action (dim content instead of collapsing), while
  leaving decision/link/action controls visible.
- Processed downvote cards should use strong preattentive cues (full-card tinted background, clear colored badge, stronger
  border/ring), not just subtle opacity changes.
- `dev_chatLogs` is primary dev conversation history (questions + answers), not disposable downvote test data; do not
  recommend wiping it as part of routine dev reset/cleanup.
- For stale dev downvote cleanup, prefer targeted clearing of orphaned downvote fields in `dev_chatLogs` (no
  `feedbackEventId` or missing linked event) rather than deleting chat history.
- The downvote admin UI should keep operator tools focused; hide low-value maintenance controls like `Sync status mirrors`
  from the main page when not actively needed.
- Downvote digest is intended as a low-volume weekly ops summary: cron should run once a week, look back 7 days, and
  use the same active-task reuse rules as per-item routing.

### Memory Management (Critical)

- **Always read** `@self.md` and `@project.md` first
- **Always update** memory after fixing mistakes
- **Only store** general, reusable lessons (not request-specific details)
- **Cursor env build config**: Use `.cursor/Dockerfile` explicitly in `.cursor/environment.json` (avoid ambiguous `Dockerfile`
  path)
- **Large Pinecone analysis scripts**: Stream batches into disk-backed SQLite and summarize from the DB; do not accumulate
  full ID lists, metadata rows, or prefix/title maps in memory

### Testing Requirements

- **Frontend**: `cd web && npm run test:all`
- **Python**: `uv run python -m pytest data_ingestion/tests/`
- **CI Python support**: Standardized on Python 3.11
- **Python dependency security audit**: Run `./bin/run-pip-audit.sh` from repo root to audit all maintained requirements
  files (`requirements.txt`, `reranking/requirements.txt`, `data_ingestion/crawler/requirements.txt`,
  `wordpress/analytics/requirements.txt`)
- **If pip-audit is not found locally**: run with `PATH="$HOME/.local/bin:$PATH" ./bin/run-pip-audit.sh`
- **Cloud env preference**: Ensure startup environment exports `~/.local/bin` in PATH and preinstalls `uv`
- **Dependency lockfile validation**: after Python dependency edits, run `uv lock`, `bin/export-python-requirements.sh`,
  and `./bin/run-pip-audit.sh`
- **Aged-in security fixes**: if an allowed upgraded package does not move when running `uv lock`, use
  `uv lock --upgrade-package <name>` before exporting requirements and rerunning `./bin/run-pip-audit.sh`
- **Dependabot uv-group PRs fail export-drift check by design**: dependabot updates `uv.lock` but cannot run
  `bin/export-python-requirements.sh`, so Monorepo CI fails on requirements drift. Fix: check out the dependabot
  branch, merge main, run `uv lock` + `bin/export-python-requirements.sh`, verify with `./bin/run-pip-audit.sh`,
  push to the same branch, then merge. Reject dependabot **pip-group** PRs that rewrite `requirements.in` pins
  (they regenerate exports incompatibly, e.g. numpy downgrades, stripped pip-audit entries, policy-pin violations).
- **uv >=0.12 applies root `default-groups` to workspace member exports**: with
  `tool.uv.default-groups = ["dev"]`, member `uv export --package <member>` includes root pip-audit/pytest
  unless `--no-default-groups` is passed. `bin/export-python-requirements.sh` must keep that flag on
  crawler/reranking/wordpress exports (CI installs latest uv via setup-uv).
- **npm postcss security bumps need root overrides too**: Dependabot may raise `web` postcss while leaving
  root `overrides.postcss` pinned older; `npm ci` then fails with `Missing: postcss@<old> from lock file`.
  Bump the root override in lockstep and re-run `npm ci --workspace @mega-rag-chatbot/web --include-workspace-root`.
- **Dependabot group PRs often mix aged-in and in-cooldown bumps**: reject/hold the whole PR if any included
  package is still inside the 7-day window, even when the same PR also carries good aged-in fixes. Prefer
  targeted `uv lock --upgrade-package <name>` for only the aged-in security fixes, then export + pip-audit.
- **setuptools>=83 requires torch>=2.13.0**: `torch==2.12.1` pins `setuptools<82`, so GHSA-h35f-9h28-mq5c
  (`setuptools` → 83.0.0) cannot land without also bumping torch. Do that with targeted
  `uv lock --upgrade-package torch --upgrade-package setuptools` + export; do not take Dependabot uv-group
  PRs that rewrite `exclude-newer` / leave export drift.
- **brace-expansion dual majors**: patch with parent-scoped npm overrides
  (`minimatch@3` → `brace-expansion@1.1.16`, `minimatch@10` → `brace-expansion@5.0.7`,
  then `5.0.8` once past cooldown — advisory range is `<=5.0.7`). A global
  `brace-expansion@1` override can incorrectly starve the 5.x line.
- **Node cooldown audit noise**: `bin/cooldown_audit.py` skips npm audit nodes whose
  `via` is only string pointers (no advisory object). When npm points a leaf advisory
  at a different package major bump, classify against the affected package's own
  `latest` publish date so absurd parent downgrades (e.g. `jest@25`) cannot fake
  actionable while the real leaf patch is still in cooldown.
- **Cooldown-aware pip-audit exit policy**: `./bin/run-pip-audit.sh` fails only on `actionable` findings with
  severity `>= high`. Findings classified `unknown` severity can appear as “ACTIONABLE” in the digest without
  failing nightly; still triage and patch aged-in fixes from [#94](https://github.com/anandaworldwide/mega-rag-chatbot/issues/94).
- **Never `npm audit fix --force` for uuid under firebase-admin**: audit may suggest downgrading
  `firebase-admin` to `10.3.0`. Prefer a root/web `overrides` pin of transitive `uuid` to **`11.1.1`**
  (dual CJS/ESM + GHSA-w5hq-g745-h8pq patch). **Do not pin to uuid@14** — it is ESM-only and breaks
  `gaxios`'s `require("uuid")` on Vercel (`ERR_REQUIRE_ESM`), while local Node 20 often hides it via
  `--experimental-require-module`. Guardrail: `node scripts/check-cjs-uuid-compat.mjs` / `npm run check:cjs-uuid` in `web/`.
- **nanoid stays on the 3.x CJS line**: GHSA-2v37-7h3g-55p8 / npm 1139427 is `< 3.3.18` (plus a
  4.x/5.x range). Pin the root override to **`3.3.18`**, not `3.3.17` (still vulnerable) and not
  `6.0.1` (audit's `latest`; Postcss/Next `require()` nanoid 3.x).
- **juice newsletter deps**: `juice` requires transitive `mensch` (and `slick` / `escape-goat`). If the
  lockfile omits those package entries, Vercel `processNewsletterBatch` fails with `MODULE_NOT_FOUND`.
  Guardrail: `node scripts/check-juice-deps.mjs` / `npm run check:juice-deps` in `web/` (also in
  Monorepo CI). Do not rely only on API tests that mock `juice`.
- **npm `overrides` for uuid**: set root `"uuid": "11.1.1"` (align with web direct dep). If nested
  `uuid@9` or `uuid@14` remains in the lockfile after adding the override, delete the nested
  `node_modules/*/node_modules/uuid` lock entries and re-run `npm install` so they dedupe to 11.1.1.
- **onnx>=1.22.0 requires typing-extensions>=4.15.0**: when bumping onnx past 1.21, also raise the
  exact `typing_extensions` pin in `pyproject.toml` / `requirements.in` (e.g. `4.14.0` → `4.15.0`).
- **transformers 5.x upgrade is blocked** by `tokenizers==0.21.1` (transformers 5.3+ needs tokenizers>=0.22) and
  `optimum-onnx 0.1.0` (pins transformers<4.58.0). Reranking is dormant code (only `reranking/evaluate_rerankers.py`
  imports transformers, offline, hardcoded trusted model; not deployed on Vercel/crawler Docker). Transformers CVEs
  are tracked in `security/accepted-vulns.yaml` with review dates; upgrading requires a coordinated
  transformers/tokenizers/optimum-onnx bump plus functional reranker verification.
- **Minimum security fix for cryptography**: Keep the pin on the lowest advisory-satisfying major line in
  `pyproject.toml` / `requirements.in` (currently `cryptography>=50.0.0,<51` for GHSA-g6cj / PYSEC-2026-3552). Use
  `uv lock --upgrade-package cryptography` so it does not jump past the allowed upper bound.
- **Root `npm audit fix --package-lock-only`**: May refresh more than the target advisory (e.g. transitive `@babel/*`
  bumps alongside `form-data`). Accept the broader lockfile churn only after `cd web && npm run test:all` passes (verified
  2026-06-20 for `form-data@4.0.6` nightly unblock).
- **Import sweep behavior**: `bin/import_sweep.py requirements.txt` validates only direct dependencies from exported
  requirements and imports each one in a subprocess so crashy native modules are reported cleanly
- **Smoke validation target**: CI should run `uv run --locked python -m pytest -q tests/test_smoke_validation.py --tb=short`
  instead of a keyword selector that can silently match nothing
- **Vercel build tests**: Prefer `babel-jest` (`next/babel`) for the server Jest project as well, to avoid `ts-jest`
  transformer resolution failures during `build-with-api-tests`.
- **Server Jest Babel target**: In CI/Vercel server tests, set `next/babel` preset-env target to Node current in
  `web/jest.config.cjs` to prevent async-generator helper injection (`_wrapAsyncGenerator`) that breaks `jest.mock`
  hoisting.
- **Vercel build command hygiene**: Keep `buildCommand` focused on dev-deps install + build; avoid redundant one-off
  installs like `npm install dotenv` when dotenv is already in `devDependencies`.
- **Vercel env loading**: Server env loaders must not read local `.env.<site>` files when `process.env.VERCEL` is set,
  even if a test/build script temporarily sets `NODE_ENV=development`; Vercel provides platform env vars.
- **Pattern**: Write tests first, add to existing test files when logical
- **Commit-hook failures**: After any fix for a husky/lint-staged/pre-commit test failure, re-run the same
  commit suite yourself before handing back — do not leave the user to discover the next failure on commit.
  Use `./bin/run-jest-for-lint-staged.sh` from the repo root with the changed `web/` source and related
  `__tests__/` paths (or the files named in the git-error log). Prefer this over only running a single
  narrowly named Jest file when the hook pulls in related suites.

### CLI Argument Patterns

- **Preference**: Long-form arguments first in argparse
- **Environment**: Use `--site` argument with `pyutil.env_utils.load_env(site_name)`
- **Example**: `parser.add_argument("--video", "-v", ...)` not `("-v", "--video", ...)`
- **Pinecone ops scripts**: Prefer `--vector-id-prefix` style selectors over broad title substring matching when the ID
  structure can target the document set directly
- **Parallel batch work**: Long Pinecone scans and similar batch jobs should use threads or other parallel processing
  where the API allows it. Default to 8 workers on this laptop. Keep Pinecone metadata writes on the existing
  ~5 updates/sec limiter; parallelize the read/scan side, not the rate-limited writes.
- **Pinecone debug caching**: Cache only listed vector IDs locally for repeated runs; do not cache full mutable metadata
- **Ingestion access metadata**: Do not infer required content access from file paths or folders. Audio/video ingestion stores
  an explicit `--required-access-level` value on queue items from `manage_queue.py`; processing reads it from the queue.
  SQL/database ingestion reads an explicitly named source field, and missing values default to public `0`.
- **Site and Environment Pattern**:
  - Always add `--site` argument (required) for loading `.env.[site]` files
  - Add `-e` or `--env` argument with `choices=['dev', 'prod']` and `default='prod'` (or 'dev' if appropriate)
  - Call `load_env(args.site)` from `pyutil.env_utils` after parsing arguments
  - Load environment variables from `.env.[site]` file (searches current directory and up to 3 levels up)
  - Example:

    ```python
    from pyutil.env_utils import load_env

    parser.add_argument("--site", required=True, help="Site ID for environment variables")
    parser.add_argument("-e", "--env", choices=['dev', 'prod'], default='prod', help="Environment")
    args = parser.parse_args()
    load_env(args.site)  # Loads .env.[site] file
    ```

### Python ingestion scripts: run from repo root

- **Rule**: Run `data_ingestion/` Python scripts from the **monorepo root** with `uv run python data_ingestion/...`, not
  from inside `data_ingestion/`. Many scripts import `data_ingestion.*` and `pyutil.*`; running from `data_ingestion/`
  causes `ModuleNotFoundError: No module named 'data_ingestion'`.
- **Applies to**: `pdf_to_vector_db.py`, `sql_to_vector_db/ingest_db_text.py`, imports from `sql_to_pdf/db_to_pdfs.py`,
  and similar top-level ingestion entrypoints.
- **Wrong** (from `data_ingestion/`):

  ```bash
  cd data_ingestion
  uv run python pdf_to_vector_db.py --site jairam --file-path media/pdf-docs/exhibit-j-only ...
  ```

- **Correct** (from repo root):

  ```bash
  cd /path/to/mega-rag-chatbot
  uv run python data_ingestion/pdf_to_vector_db.py \
    --site jairam \
    --file-path data_ingestion/media/pdf-docs/exhibit-j-only \
    --library-name "Free Joe Hunt" \
    --keep-data
  ```

- **Note**: `data_ingestion/README.md` examples that `cd data_ingestion` first are stale for these imports; prefer root
  invocation until those docs are updated.

### Running Cron Jobs from Command Line

- **Authentication**: Cron endpoints use `withJwtOrCronAuth` which checks User-Agent header
- **Required Headers**: Must set `User-Agent: vercel-cron/1.0` AND `Authorization: Bearer $CRON_SECRET` to use
  CRON_SECRET auth
- **Pattern**: Without User-Agent header, request falls back to JWT authentication instead
- **Example**:
  `curl -X POST http://localhost:3000/api/cron/processOnboardingEmails -H "Authorization: Bearer $CRON_SECRET" -H "User-Agent: vercel-cron/1.0"`
- **Location**: `web/src/utils/server/cronAuthUtils.ts` - checks `userAgent.startsWith("vercel-cron/")`

## Security and Deployment

### JWT Authentication

- **Implementation**: HttpOnly cookies with proper sameSite/secure flags
- **Location**: `web/src/utils/server/jwtUtils.ts`
- **App Router API routes**: Wrap POST/GET handlers with `withAppRouterJwtAuth` from `appRouterJwtUtils.ts` (same pattern as `/api/chat/v1`); client-side calls must use `fetchWithAuth` so the Bearer token is sent
- **Conv-scoped write endpoints**: Resolve UUID via `getSecureUUIDFromAppRequest` and verify ownership with `conversationBelongsToUuid(convId, uuid)` before persisting
- **Critical**: Always hash passwords with bcrypt

### CORS and Headers

- **Security headers**: CSP, HSTS, X-Frame-Options required
- **WordPress integration**: Use signed tokens for cross-site communication
- **WordPress plugin network retry**: `chatbot-auth.js` `fetchWithAuth` (chat/vote/NPS) uses the same
  `retryOnNetworkError` exponential backoff as token fetch; skips retry on `AbortError` (Stop button)
- **WordPress chat POST retry safety**: Only retry POST when `idempotencyKey` is set; chat sends matching
  `clientRequestId` body field; backend dedupes in-flight requests via Redis lock on `/api/chat/v1`
- **Secret rotation runbook**: Use `docs/secret-rotation.md` as the canonical checklist; rotating backend
  `SECURE_TOKEN` also requires updating WordPress `CHATBOT_BACKEND_SECURE_TOKEN` or derived `WP_API_SECRET`.

### Crawler production deployment (dedicated VM)

- Production crawler public egress IP (as of 2026-07): **`44.253.199.146`** (`ubuntu@44.253.199.146`). Private log IP
  `172.26.3.13` is internal only — Cloudflare allowlists need the public IP.
- Crawler `User-Agent`: **`Ananda Chatbot Crawler`** (`data_ingestion/crawler/config.py`). Weekly orphan reconcile uses
  `ananda-orphan-reconcile/1.0 (+crawler maintenance)`.
- After Cloudflare proxy/WAF is enabled on ananda.org, allowlist that IP (and optionally the UA) or crawls get HTTP 403
  and are marked permanent failures.
- Production runs on a **single Linux VM** (for example AWS Lightsail) with Docker, **`DATA_DIR`** on persistent disk,
  and **systemd** timers for bounded `docker run` crawls — not ECS/Fargate.
- **Lightsail / low RAM**: besides SSH key setup, add **host swap** (swapfile); a 2 GB instance overloaded quickly
  without it once the crawler container ran. Details: `data_ingestion/crawler/deploy/vm/README.md` (swap section).
- **Deploy / “build for production”**: on the server, `git pull`, then `docker build` from
  `data_ingestion/crawler` per [CLOUD-DEPLOYMENT.md](mdc:data_ingestion/crawler/CLOUD-DEPLOYMENT.md); restart the oneshot
  service or wait for the timer.
- **Rebuild on 2 GB Lightsail**: `sudo systemctl stop ananda-crawler.timer` before `docker build` so uv/Playwright
  and a live crawl do not OOM together. After the new `ananda-crawler:latest` is tagged, `sudo systemctl start
  ananda-crawler.timer`. The timer is `Persistent=true` and may immediately catch up a missed hourly slot.
- **Playwright base image**: bump the Dockerfile `FROM mcr.microsoft.com/playwright/python:…` tag when `uv.lock` upgrades
  the `playwright` package so bundled browsers match the Python driver.
- For server runbooks, include `git pull` immediately after the initial `cd` into the repo so the host is updated before
  rebuild/restart.
- **Orphan reconcile timer**: Installing `ananda-crawler-orphan-reconcile.service` alone does not schedule weekly runs;
  you must also copy `ananda-crawler-orphan-reconcile.timer` and run
  `sudo systemctl enable --now ananda-crawler-orphan-reconcile.timer`. Put `SuccessExitStatus=2` in the `[Service]` section
  (not `[Unit]`).

### SQLite on network filesystems (legacy EFS note)

- If you ever mount queue state over NFS/EFS again: **always use WAL mode**, `busy_timeout=60000`,
  `synchronous=NORMAL`, and long connection timeouts. Prefer **local disk** on the crawler VM for SQLite.

### AWS Cost Reporting

- Cost Explorer should be queried via `--region us-east-1`, then filtered to the workload region via the `REGION`
  dimension (e.g., `us-west-1`).

## User Preferences

### Personal Cursor skills (extracted from this repo)

- Live in `~/.cursor/skills/`: `package-security-cleanup`, `bug-hunt`, `user-memory`, `one-test-at-a-time`, `deslop`.
- Project-local duplicates removed (`.cursor/skills/deslop`, `.cursor/commands/package-security-cleanup`, `.cursor/rules/bug-hunt.mdc`, `.cursor/rules/user-memory.mdc`, and the one-test-at-a-time block from `testing-quality.mdc`).

### Code Style

- **Imports at the top of the file.** Do not import inside a function or halfway through a block unless a cycle or a deferred heavy import makes that necessary.
- **Progress meters:** A script that lists, copies, embeds, or otherwise processes many records must show a progress meter with a count. Use `tqdm`. A silent multi-minute loop is not acceptable.
- **TypeScript over JavaScript** - always
- **OOP over functional** - user preference
- **Testing approach**: TDD with failing → passing pattern; prefer one-test-at-a-time skill when expanding suites
- **Documentation**: Update relevant docs with changes
- **Downvote feedback identity**: Feedback/downvote flows should default to identified submissions, with an explicit
  anonymous opt-out available to the user
- **Ops email subject naming**: Use site shortname (e.g., Luca, Vivek), not long site name/site ID
- **Crawler daily digest subject order**: Put error count first so inbox preview surfaces errors immediately
- **Provisioning digest wording**: For pre-approved-domain activations, say `matched pre-approved domain` without repeating the domain, since it is already visible in the email address

### Dependencies

- **Web versions take priority** - align all shared dependencies to `web/package.json`
- **Monorepo**: No local packages, duplicate utilities if needed
- **Version constraints**: `numpy<2.0` important for Python tests

## Site Configuration

- **Multi-site support**: ananda, crystal, jairam, ananda-public
- **Environment files**: `.env.[site]` pattern
- **Pinecone namespaces**: One per site
- **Config location**: `site-config/config.json`
- **Feature rollout preference**: New user-facing features should be gated by site config and enabled only for the intended site(s), not assumed global
- **Per-site toggles belong in config**: Do **not** hardcode site ID sets/constants (e.g. `Set(["ananda", "crystal"])`) for per-site feature rollout. Add an `enable*` flag to [`web/site-config/config.json`](web/site-config/config.json), extend `SiteConfig` in [`web/src/types/siteConfig.ts`](web/src/types/siteConfig.ts), and read it from `siteConfig` at runtime. Example: `enableApplySuggestions` for the Apply follow-up pill lane.
- **Task wizard removed**: Luca class/talk/research deliverables are inferred in `ananda-base.txt` (clarify slots, then produce). Do not reintroduce `taskMode`, `enabledTasks`, task JSON wizards, `TaskFollowupChips`, or `/api/generateFollowups`. Do not gate retrieval tools, TTFB, or suggestion pills on `taskMode`. Old Firestore `taskMode`/`taskFollowups` fields may still exist; ignore them so historical threads use normal follow-ups.
- **Retrieval tool callbacks**: `enableRetrievalTools` (ananda/Luca and jairam) binds `get_adjacent_chunks` +
  `search_more_sources` on non-Anthropic answer models via the geo-style tool loop in `makechain.ts`.
  Status UX: SSE `status: "retrieving_more_sources"` → client "Gathering additional sources..." (not a token).
  Adjacent defaults are ±1 (passage continuity only); prefer not expanding into the rest of a chapter.
- **Planning rule**: For major features, explicitly ask the user whether rollout should be global or site-configurable before implementing. If it is unclear whether a toggle should live in config vs code, **ask the user** rather than defaulting to hardcoded site lists.
- **Site complexity**: `ananda` / Luca is the deep, feature-rich site; the other sites are intentionally simpler
- **Luca vs Vivek framing**: When describing Luca, emphasize devotees/members on the spiritual path—not private library
  access or membership tiers. Any regular devotee is welcome (discipleship not required). Vivek serves public visitors
  with introductory information on ananda.org.
- **Luca technique how-to redirects** (same spirit as Vivek’s absolute ban on teaching techniques): never teach steps for
  Energization, Hong-Sau, Aum, Kriya, or Maha Mudra. Kriya/Maha Mudra → `https://www.ananda.org/kriyaban/`; other
  non-initiation techniques → `https://www.ananda.org/contact-us/` and/or Ask the Experts (`https://www.ananda.org/ask/`).
  When matching library sources are listed, invite the user to open them directly (do not summarize technique steps);
  omit that sentence if no sources are listed. Login/access help for the Kriyaban site remains allowed; teaching
  practice is not.
- **New chat behavior**: `New Chat` should reset all answer-scope filters globally (collection, libraries, media types, title/source scope, and similar retrieval filters); if persistence is desired later, implement it as explicit user settings/preferences rather than hidden carry-over chat state
- **Title catalog artifacts**: S3 title-scope artifacts are shared between development and production per site; do not split them by env prefix
- **Title catalog lookup.json**: Every entry must include per-prefix `availability` (libraries, mediaTypes,
  collectionsWithVectors); the chat API validates on load and returns a structured `filterConflict` SSE payload before
  retrieval when user filters exclude the selected source
- **Title-scoped prompt behavior**: When `activeFiltersSummary` includes a source scope, phrase it as `Only [source]`
  and instruct the model to name that selected source directly on misses (for example, "`Bhagavad Gita` does not contain
  direct teachings from Lahiri Mahasaya on this point") instead of drifting into "broader teachings" or "related texts"
- **Title-scope semantic coverage**: When extending Luca's live semantic suite for source scope, include a scoped hit, a
  scoped miss that explicitly names the selected source, and an ambiguous scope-input case that returns suggestions
- **Source-focus UX**: Source focus is persistent until cleared. Keep the colored book icon, but also show the active
  source explicitly in the composer. Post-answer source shortcuts should be hierarchy-aware so users can choose broader
  or narrower levels (for example, book instead of chapter) from the rendered source card
- **AWS CLI (mandatory for this repo)**: **Always** pass `--profile ananda` on AWS CLI commands for this project’s
  infrastructure (and verify with `aws sts get-caller-identity --profile ananda`). The default / `personal` profile is a
  different account; never assume default credentials target Ananda.
- **Vercel CLI (mandatory for Luca/Ananda)**: Use the lowercase `vercel-ananda` shell alias for Ananda Vercel access.
  Scope project commands to `ananda-web-services-projects/ananda-chatbot`, for example
  `vercel-ananda list ananda-chatbot --scope ananda-web-services-projects --no-color`. If the alias fails because the
  global `vercel` binary is missing, shim it in that shell with `vercel() { npm exec --yes vercel -- "$@"; };` before
  running `vercel-ananda ...`. Never write the token into commands or memory.
- **System prompts**: Located in `web/site-config/prompts/[site]-base.txt`
- **UUID identification**: All users have UUIDs (JWT token for login-required, cookies for non-login sites)
- **UUID utility**: Use `getSecureUUID()` for API endpoints that work with both authenticated and non-authenticated
  users
- **Email blacklist rollout**: Login-required sites can disable S3-backed email blacklist enforcement with
  `enableEmailBlacklist: false`; do not assume every login site needs blacklist S3 reads.
- **Blacklist suppresses outbound campaigns**: Blacklisted emails must not receive any non-transactional/promotional
  email — newsletters, onboarding, re-engagement, special day, NPS survey. Enforce by calling
  `isEmailBlacklisted(email, siteId)` (web/src/utils/server/blacklist.ts) at the per-user iteration in each cron handler
  alongside the existing `isSubscribedToCategory` check. For newsletters, also filter at queue-build
  (`sendNewsletter.ts`) and add a defense-in-depth check at batch-send (`processNewsletterBatch.ts`) that marks the
  queue item `status: "skipped_blacklisted"` so it is not retried and is excluded from sent/failed counters. The
  blacklist S3 list is cached in-process, so per-user calls are O(1) Set lookups.

## Authentication and Onboarding (Decisions)

- Admin-only onboarding via Add User; no public signup for Ananda and Jairam sites
- Roles: `user`, `admin`, `superuser` (only superuser can grant/revoke admin)
- Bootstrap first admins via environment-gated route/script
- Activation links: magic link, single-use, 14-day expiry; resend allowed; no per-admin daily cap
- Basic entitlements: access to completely unrestricted Pinecone content; site-scoped entitlements and logins
- User-facing administrator lists should include admin email addresses, not just names/locations, so users can contact the
  appropriate person directly.
- Phase I: Implement auth, add/resend, activation, audit logging; no Salesforce dependency
- Phase II: Salesforce enrichment is stale-on-access, not scheduled batch cron: accepted Luca users are re-verified only
  when they access the app and `lastSalesforceSyncAt` is missing or older than 3 days. Keep this out of shared
  chat/search access resolution so normal backend calls only read stored Firestore access state. Salesforce remains the
  source of truth for matched users; no local entitlement overrides.
- Salesforce webhook auth uses dynamic request-body auth: read `SALESFORCE_API_FIELD_NAME` for the payload field name
  and `SALESFORCE_API_KEY` for its value; never log the API key.
- Duplicate handling: per (email, site) — create if none; resend if pending; no-op if already active
- Bootstrap vetted list: env var `ADMIN_BOOTSTRAP_SUPERUSERS` with comma-separated emails (typically 1–2 superusers)
- Admin audit tracking: User detail page shows which admin added/approved each user and when (from audit log)

## UI and Templates

- Use shadcn/ui for admin UI (forms, lists, buttons)
- Start with SES email templates; consider SendGrid later for richer templates/analytics
- Activation page headline should use site-config long name directly (`siteConfig.name`), not site-specific hardcoded
  text

## Entitlements (Interim)

- Extended entitlements initial set: `kriyaban`, `minister` (final list TBD by user)

## Answer Feedback Prompt

- Soft non-modal "How did we do?" thumbs strip after the **first** streamed answer of a conversation
- Gated by `enableAnswerFeedbackPrompt` only (ananda/Luca); keeps existing bar thumbs after dismiss (`showVoting` is unused in config)
- While the prompt is visible for a message, bar thumbs are hidden for that message (`hideVoteButtons`)
- Trigger on `docId` receipt (often after stream `done`) as well as on `done`
- Dismiss on vote, X, or loading an existing conversation; resets on New Chat
- Server `loadSiteConfig` overlays live + bundled `web/site-config/config.json` onto `SITE_CONFIG` so new flags apply on SSR and client navigations (stale next.config env alone is not enough)
- UI: content-width centered pill (`w-fit` / `inline-flex`), `rounded-2xl`; one-shot shimmer via IntersectionObserver when it first scrolls into view (`answer-feedback-shimmer` in `globals.css`)
- Stream docId tracking uses `savedDocIdRef` (cleared synchronously on each new query/chat) so `done` cannot stamp a prior answer's docId onto the next message and consume the prompt slot

## Model Routing / A/B Test

- **Production default (graduated):** Luca (`ananda`) and Jairam use `modelName: "grok-4.5"` with
  `enableClaudeAbTest: false` — 100% Grok including temporary sessions. PhotoWise stays on `gpt-4o`;
  Vivek on `gpt-4.1-mini`; Crystal on `gpt-4o-mini`.
- **Vercel ops after graduation:** Confirm `XAI_API_KEY` on Luca and Jairam projects; unset leftover
  `AB_TEST_FORCE_MODEL` / `CLAUDE_AB_TEST_FORCE_MODEL` and unused `AB_TEST_*_PERCENT`; redeploy so
  bundled `SITE_CONFIG` picks up the new `modelName`.
- **Legacy silent 3-arm A/B** (code still in `claudeAbTest.ts`; only if `enableClaudeAbTest` is re-enabled):
  sticky per conversation among control (`siteConfig.modelName`), primary treatment `grok-4.5` (xAI), and
  tiny `claude-fable-5` holdout. **Defaults when AB_TEST_* unset: control 62% / Grok 30% / Fable 8%.**
  Override with `AB_TEST_CONTROL_PERCENT`, `AB_TEST_GROK_PERCENT`, `AB_TEST_FABLE_HOLDOUT_PERCENT`
  (if any is set, unset siblings are 0 then normalize — e.g. GROK=0 alone → 100% control;
  GROK=30 alone → 100% Grok. Set all three for exact shares).
  Band order is control → Grok → Fable (`pickArmFromWeights`). Legacy `CLAUDE_AB_TEST_PERCENT` is ignored
  for weights (left over `=0` no longer kills treatment).
- **Development** (when A/B enabled): always assigns `grok-4.5` and ignores force env, sticky history, and
  production weights.
- **Force / smoke** (production only, when A/B enabled): `AB_TEST_FORCE_MODEL` or
  `CLAUDE_AB_TEST_FORCE_MODEL`. Do not leave force-model in `.env.*` for day-to-day local work.
- **Keys**: Grok needs `XAI_API_KEY`; Fable holdout needs `ANTHROPIC_API_KEY`. Grok reasoning effort defaults
  to `low` for TTFB (`GROK_REASONING_EFFORT`; override to `medium`/`high` if needed).
- **TTFB measurement**: Chat logs a grep-friendly `[TTFB_METRICS] {...}` JSON line with splits
  (`geoIntentMs`, `promptLoadMs`, `rephraseMs`, `retrievalMs`, `answerModelWaitMs`, tool rounds, prompt size
  estimates, provider cached/reasoning tokens). Join keys: `requestId` (last `::` segment of `x-vercel-id`),
  `clientRequestId`, `questionHash` (first 12 hex of SHA-256 of trimmed question; never log question text).
  Setup spans: `auth`, `rateLimit`, `access`, `uuid`, `lock`, `titleScope`, `pinecone` (each has
  `{name}StartMs`/`{name}EndMs`/`{name}Ms`). `tokensPerSecond` is provider completion tokens /
  (lastTokenTime - firstTokenTime); blob turns (`isBlobTurn`) are one-chunk answers. Browser TTFB is a
  second line with `source: "browser"` and `browserTtfbMs`. Label runs with `TTFB_EXPERIMENT` (default `baseline`).
  Cache-friendly prompt layout and answer-first retrieval-tool guidance are **always on in code**
  (stable system + variable human; `x-grok-conv-id` via `promptCacheKey` when using xAI; tools still bind). Rollback is a
  code change, not env flags. Over-curb check harness: `web/scripts/retrieval-curb-quality.mjs`.
  Local harness: `web/scripts/ttfb-baseline.mjs`.
  Local `npm run dev` tees Next logs to `web/tmp/dev.log` (10MB rotate + `dev.log.1`) and appends
  metrics to `web/tmp/ttfb-metrics.jsonl` (capped; disable with `TTFB_METRICS_FILE=0`). Prefer those
  files over terminal paste when debugging latency.
- **Provider auth / quota failures** (bad key, credits exhausted, spending limit, 429): chat UI gets a generic
  unavailable message (does not claim Ops email was sent); Ops still gets a throttled `sendOpsAlert` via
  `classifyLlmProviderChatFailure`. Never surface `console.x.ai`, team UUIDs, or raw billing text to users.
- **Provider**: `web/src/utils/server/llmProvider.ts` routes Claude → Anthropic, `grok-*` → OpenAI-compatible
  xAI (`https://api.x.ai/v1`), else OpenAI.
- **Geo tools**: Anthropic primary models use `gpt-4.1-mini` for the entire geo path (tool selection +
  answer) with a short geo prompt + temp 0.3; Grok and OpenAI-primary geo keep the full site template and
  site temperature. Sticky `abTestModel` stays on the conversation arm; per-answer `model` is the actual
  execution model; `isLocationQuery: true` is saved. A/B measurement: only votes where
  `model === abTestModel` (see `isClaudeAbTestComparableAnswer`). Temporary sessions skip A/B assignment
  (arm can't persist). “Searching locations…” is an SSE `status`, not a token, so it does not start TTFB
  (guarded by a route test).
- **Prompts**: Shared model-agnostic grounding / citation / tone hardening in `ananda-base.txt` and
  `jairam-base.txt` (applies to all arms).
- **Removed**: user preferred-model Settings/picker, inline “Try GPT-4.1”, `/compare-models`, and related
  model-comparison APIs/admin model-stats page. Keep `/admin/model-performance` for latency metrics.
- **Vote dashboard**: Superuser page `/admin/vote-stats` (API `/api/admin/vote-stats?days=7|30`) shows
  upvote/downvote counts, A/B arm comparable rates (labels: control / Grok treatment / Fable holdout),
  model mix, recent votes, and downvote events.

## Empty retrieval + system-prompt answers

- When **user-set** filters (`Collection`, `Libraries`, `Media types`, `Source scope`) return no library docs, do
  **not** force a filter-broaden preamble if the answer is fully available from the system prompt (Groups.io, Wiki,
  Music Library, how-to, etc.). Answer directly with `<<NO_SOURCES_USED>>`. Mention filters only when the user needed
  library teachings/quotes that those user-set filters blocked.
- `Author ranking: Automatic` is a score boost, not a hard filter. Never describe it as a focused-author filter or tell
  the user to turn it off. Empty retrieval under Auto with no user-set filters: say nothing matched closely enough.
- `Query-inferred author focus` is a hard `$eq` because the **current question** named an author — not a UI control.
  Named-author detection must use the current user utterance, not the history-rewritten retrieval query. Empty retrieval:
  say you searched that author's material because the question named them; they can name another author or ask to search
  all authors. Do not tell them to turn off a focused-author filter.
- Retrieval-tool search narration ("I'll pull richer sources…", "I don't yet have passages so I'm searching…",
  "Pulling nearby ceremony text…") is not an answer. Detect it, send `retrieving_more_sources` (clears streamed leak),
  and force an answer-only turn even when the model never emitted a tool_call. Adjacent-fetch phrasing counts even
  without source/passage/chunk keywords; do not match a bare `nearby` (geo "nearby centers").

## Answer Regeneration Feature

- **UI removed**: Do not re-add the Recycle Arrow / Material `refresh` regenerate button on `MessageItem`. Users were not using it.
- **Handler kept**: `handleRegenerateAnswer` in `index.tsx` still exists for filter-conflict retry (`pendingConflictRetry`), not as a user-facing control.
- **Behavior**: Replaces the existing answer in-place with streaming updates
- **State**: Uses existing `loading` state to prevent concurrent regenerations

## Suggested Query Shuffle Arrow

- **UI removed**: Do not re-add the Material `autorenew` shuffle button on `SuggestedQueries`. Luca GA4 showed 7 clicks / 6 users in 6 months.
- Clicking a suggested query still reshuffles the remaining chips.

## Search Passages Page

- **Removed**: Do not re-add the header search icon, `/search` page, `/api/search`, `enableSearchPage`, or search-only helpers (`useSearch`, SearchFilters/Results/ResultItem, SearchTypes, `highlightText`).
- Chat RAG retrieval, Answers-page question search, WordPress `/search/` popup detection, crawler skip patterns, and `bin/search_chatbot_content.py` are unrelated and stay.

## Ingestion originals live in S3

- Luca audio, YouTube source lists, Ananda Library dumps, Whisper cache, and `youtube_data_map` are official in S3, not
  on a personal laptop. Publish with `bin/publish_ingest_sources_to_s3.py`. The ingest run ledger syncs live to
  `ingestion/runs/ingestion_runs.jsonl` (disable with `INGESTION_RUN_LOG_S3_SYNC=0`). Processing still runs on a
  developer laptop via the existing CLIs. Runbook: `docs/ingestion-runbook.md`.
- Ananda Library dumps: `ingest_cli.py library`. Default keeps vectors. `--replace-library` requires typing
  `Ananda Library` and is not skipped by `--yes`. Import uses Compose MySQL on `127.0.0.1:3307`, not `.env` `DB_HOST`. Host port 3306 stays free for a local MySQL.
- `ingest_db_text.py` loads `.env.<site>` with the site id as passed (`ananda`), not an uppercased filename.
- Live Pinecone `ananda.org` authors still have a trailing `Month D, YYYY` glued on from the crawler byline
  (`Nayaswami Devi March 10, 2023`). New crawls strip it. Clean with
  `bin/strip_pinecone_byline_dates.py --site ananda-public` (dry-run), then `--apply`. That script uses
  `PINECONE_INDEX_NAME` and refuses `PINECONE_INGEST_INDEX_NAME`. Do not include that cleanup in the shadow-index sequence.

### Treasures kriyaban access (do not guess from “kriya”)

- Most Treasures vectors are `required_access_level` 0. The 200 set is 58 talks. On 2026-09-14 those objects were moved
  to `public/audio/treasures/kriyaban-only/{album}/…` and Pinecone `filename` was patched. Old root album keys and the
  unused `Thumb drive from Krishna 7-2024/Kriyaban Only/` duplicates were deleted. Old shared-answer audio URLs for those
  58 talks 404.
- Canonical albums under `kriyaban-only/`: `Kriya Classes with Swami Kriyananda/`,
  `Kriya Initiations with Swami Kriyananda/`, `Kriyaban Only  Clips/`,
  `Kriyaban Retreats with Swami Kriyananda (1)/`.
- Rebuild ingest: path component `kriyaban-only` / `Kriyaban Only` → 200; everything else in Treasures → 0. Do not infer
  from the word “kriya”. Do not re-publish those four albums at library root or re-upload the thumb-drive `Kriyaban Only`
  tree (that would create a second prefix).

## Data Files and Versioning

### What's New JSON Files

- **Location**: `web/public/data/[site]/whats-new.json`
- **Critical Rule**: Always bump the `version` field when updating entries in whats-new.json files
- **Pattern**: Increment version number (e.g., 3 → 4) whenever adding, removing, or modifying entries
- **Purpose**: Version tracking helps detect when clients need to refresh their cached content

## Geo / location matching

- Country-level questions (e.g. “centers in India”) use deterministic scope detection in
  `web/src/utils/server/tools/locationLogic.ts` and country-filtered center search (`centers.searchMode: "country"` in tool
  JSON). Proximity questions keep Haversine-ranked results. `executeTool` receives `originalQuestion` from makechain so
  scope works when the model omits `userProvidedLocation`.
- Location intent keyword matcher in `web/src/utils/server/locationIntentDetector.ts` (`hasLocationKeywordPatterns`)
  matches ISO alpha-2 country codes via `\b<code>\b` and is gated by an exclusion set (`commonEnglishWords`) for codes
  that collide with English words or domain terms. Always exclude Ananda-specific initials/mantras here:
  `om` (mantra), `sk` (Swami Kriyananda), `py` (Paramahansa Yogananda). Add new exclusions to that set when introducing
  any short initials/abbreviations users will commonly type.
- Biographical/historical place questions (e.g. “How did Yogananda choose Los Angeles?”) are suppressed before semantic
  matching via `hasHistoricalPlaceQuestionPatterns` in `locationIntentDetector.ts`; add negative seeds when regenerating
  embeddings for the same examples.

## Never Do Again

1. Cross-evaluate between different embedding model generations
2. Use textual similarity for RAG evaluation (use embedding-based)
3. Add platform-specific packages to root package-lock.json
4. Hardcode model names in evaluation scripts (use parameters)
5. Move modules without updating ALL @patch decorator paths
6. Update whats-new.json files without bumping the version number
