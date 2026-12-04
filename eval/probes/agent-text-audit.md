# Agent text audit

This audit covers agent-facing text only.
People docs stay in `docs/` unless this table says otherwise.

Byte sizes are whole-file sizes on `main` at `34188ba` (before) and
this branch (after). Deleted files show after size 0.

## Byte sizes

| File | Before | After |
| --- | ---: | ---: |
| `AGENTS.md` | 2076 | 338 |
| `.cursor/rules/api-backend.mdc` | 7534 | 0 |
| `.cursor/rules/data-ingestion.mdc` | 363 | 163 |
| `.cursor/rules/frontend-ui.mdc` | 11922 | 528 |
| `.cursor/rules/javascript-typescript.mdc` | 904 | 0 |
| `.cursor/rules/md-rules.mdc` | 309 | 0 |
| `.cursor/rules/php.mdc` | 480 | 169 |
| `.cursor/rules/project-overview.mdc` | 2257 | 0 |
| `.cursor/rules/python.mdc` | 258 | 0 |
| `.cursor/rules/security-deployment.mdc` | 9580 | 441 |
| `.cursor/rules/testing-quality.mdc` | 9542 | 0 |
| `.cursor/rules/todo.mdc` | 596 | 388 |
| `.cursor/skills/verify-mega-rag/SKILL.md` | 11708 | 3388 |
| `.cursor/skills/verify-mega-rag/features/README.md` | 986 | 927 |
| `.cursor/skills/verify-mega-rag/features/ask-sourced-answer.md` | 2376 | 1777 |
| `.cursor/skills/verify-mega-rag/features/content-filters.md` | 1902 | 1523 |
| `.cursor/skills/verify-mega-rag/features/history-and-sharing.md` | 2636 | 2042 |
| `.cursor/skills/verify-mega-rag/features/logged-out-share.md` | 2692 | 1969 |
| `.cursor/skills/verify-mega-rag/features/login-logout.md` | 2195 | 1822 |
| `.cursor/skills/verify-mega-rag/features/title-scope.md` | 1774 | 1672 |
| `docs/PRD.md` | 21803 | 21801 |
| `docs/file-structure.md` | 7802 | 957 |
| `docs/backend-structure.md` | 55721 | 55721 |
| `docs/frontend-guidelines.md` | 9477 | 9477 |
| `docs/data-ingestion.md` | 17238 | 17238 |
| `docs/tech-stack.md` | 9433 | 9420 |
| `docs/SECURITY-README.md` | 60546 | 60546 |
| `docs/TESTS-README.md` | 14889 | 14888 |
| **In-scope total** | **268999** | **207195** |

Net change: 61804 bytes removed from the in-scope set.

New check files (not agent prose):

| File | After |
| --- | ---: |
| `tests/ingest_site_cli.py` | checker |
| `tests/test_ingest_site_cli.py` | tests |
| `tests/agent_text_hygiene.py` | checker |
| `tests/test_agent_text_hygiene.py` | tests |
| `tests/no_hardcoded_secrets.py` | checker |
| `tests/test_no_hardcoded_secrets.py` | tests |

## Claim table

Class key:

- (a) restates code, types, package scripts, or a check that already exists
- (b) a machine can check it now
- (c) a judgment call

| File | Claim | Class | Action | Check |
| --- | --- | --- | --- | --- |
| `AGENTS.md` | Purpose blurb | a | delete | none |
| `AGENTS.md` | Next.js 14 app in `web/` | a, stale | delete | `tests/agent_text_hygiene.py` |
| `AGENTS.md` | API routes, ingestion, WordPress, site-config snapshot | a | delete | filesystem |
| `AGENTS.md` | Read-first docs list | a | delete from agent path | people docs stay |
| `AGENTS.md` | Workspace layout list | a | delete | filesystem |
| `AGENTS.md` | Change only what the task needs | c | keep | none |
| `AGENTS.md` | Prefer TypeScript and OOP | c | delete | `tsc` / ESLint |
| `AGENTS.md` | Do not run `npm run dev` | c | keep | none |
| `AGENTS.md` | Use `trash`, not `rm -rf` | c | keep | none |
| `AGENTS.md` | Do not run `npm install` at repo root | a, stale | delete | root workspaces already install from root |
| `AGENTS.md` | Python 3.11 and uv 0.13.7 | a | delete | `pyproject.toml` and CI |
| `AGENTS.md` | Use `uv lock` / `uv sync`, not `pip-compile` | a, stale wording | delete | CI export check; hygiene bans `pip-compile` |
| `AGENTS.md` | Ingest CLIs need `--site` and `load_env` | b | delete prose | `tests/ingest_site_cli.py` |
| `AGENTS.md` | Prefer long-form CLI flags | c | move to path-scoped rule | `.cursor/rules/data-ingestion.mdc` |
| `AGENTS.md` | Frontend and Python test commands | c | keep | none |
| `AGENTS.md` | Update tests after behavior change | c | keep | none |
| `AGENTS.md` | Follow security docs; no hardcoded secrets | a / c | drop doc pointer; keep secret rule in always-on security | `tests/no_hardcoded_secrets.py` |
| `project-overview.mdc` | Path map for app, pages, components, hooks, utils, tests | a | delete file | filesystem |
| `project-overview.mdc` | Path map for ingestion scripts | a | delete file | filesystem |
| `project-overview.mdc` | Path map for site-config, next config, pyproject | a | delete file | filesystem |
| `project-overview.mdc` | WordPress plugin paths | a | delete file | filesystem |
| `project-overview.mdc` | Site list and env file pattern | a | delete file | `site-config/config.json` |
| `security-deployment.mdc` | Multi-layer security blurb | a | delete | existing security tests |
| `security-deployment.mdc` | Pointers to SECURITY-README, SECURITY-TODO, user-auth-TODO | a, stale | delete | `docs/user-auth-TODO.md` is missing |
| `security-deployment.mdc` | JWT file map including `web/middleware.ts` | a, stale | delete | `web/src/proxy.ts`; hygiene bans old path |
| `security-deployment.mdc` | Password 8+ mixed case, numbers, symbols | a, stale | delete | `passwordUtils.ts` has no symbol rule |
| `security-deployment.mdc` | Cookie flags example | a | delete | existing cookie tests |
| `security-deployment.mdc` | Rate limiter file map and RATE_LIMITS sample | a | delete | `genericRateLimiter.ts` |
| `security-deployment.mdc` | Sample `validateChatInput` | a | delete | chat validators in code |
| `security-deployment.mdc` | Env var catalog | a | delete | `.env.example` |
| `security-deployment.mdc` | CORS sample and header list | a | delete | proxy / Next config |
| `security-deployment.mdc` | Firestore and Pinecone security restatement | a | delete | code and existing tests |
| `security-deployment.mdc` | WordPress plugin security restatement | a | delete | do not touch `wordpress/` |
| `security-deployment.mdc` | Vercel, backup, GDPR, ISO, SOC2, incident playbook | a | delete | not enforced here |
| `security-deployment.mdc` | Do not weaken auth, rate limits, or validation | c | keep | none |
| `security-deployment.mdc` | Secrets belong in env | c | keep short | `tests/no_hardcoded_secrets.py` |
| `security-deployment.mdc` | Keep auth cookies HttpOnly | c | keep | none |
| `security-deployment.mdc` | Do not send traffic to production hosts | c | keep | skill launch/doctor |
| `security-deployment.mdc` | Do not change WordPress plugin auth unless named | c | keep | none |
| `api-backend.mdc` | Chat, auth, and data API path map | a | delete file | filesystem |
| `api-backend.mdc` | JWT, password, rate limit, Firestore, Pinecone, Redis maps | a | delete file | filesystem |
| `api-backend.mdc` | Error JSON sample and logging wish list | a | delete file | existing API tests |
| `api-backend.mdc` | WordPress plugin path map | a | delete file | filesystem |
| `data-ingestion.mdc` | Chunk 300-500 tokens, 20% overlap, 225-450 words | a, stale | delete | code default is 250 tokens / 50 overlap |
| `data-ingestion.mdc` | Clean, hash, upsert, pytest | a | delete | ingestion code and pytest |
| `data-ingestion.mdc` | Long-form CLI flags first | c | keep | none |
| `frontend-ui.mdc` | Next.js 14 stack blurb | a, stale | delete | `web/package.json` |
| `frontend-ui.mdc` | Component path map and PascalCase sample | a | delete | filesystem / ESLint |
| `frontend-ui.mdc` | `cn`/`clsx` example vs "no cn helper" | a | delete | no `clsx` dependency |
| `frontend-ui.mdc` | Use `fetchWithTokenRefresh` | a, stale | delete | helper is `fetchWithAuth` |
| `frontend-ui.mdc` | JWT mock test sample | a | delete | existing Jest tests |
| `frontend-ui.mdc` | Use `fetchWithAuth` for protected `/api/` calls | c | keep | none; live code still has raw `fetch` |
| `frontend-ui.mdc` | Accessible names, labels, icon buttons, autocomplete | c | keep | none |
| `javascript-typescript.mdc` | `function`, no semicolons, interfaces, RORO | a / stale | delete file | ESLint; codebase uses semicolons |
| `javascript-typescript.mdc` | `next-safe-action`, RSC, Tailwind | a, stale | delete file | unused / restates stack |
| `javascript-typescript.mdc` | Update tests; run `test:all` | a | delete file | kept in `AGENTS.md` |
| `md-rules.mdc` | 120 character line limit | a, stale | delete file | MD013 is off in `.markdownlint.json` |
| `md-rules.mdc` | No duplicate headings (MD024) | b | delete file | `tests/agent_text_hygiene.py` |
| `md-rules.mdc` | Ordered list prefixes (MD029) | b | delete file | `tests/agent_text_hygiene.py` |
| `md-rules.mdc` | Fenced code language (MD040) | b | delete file | `tests/agent_text_hygiene.py` |
| `php.mdc` | PHP 8, PSR-12, PHPUnit, PSR-7 | a | delete | not enforced in this PR |
| `php.mdc` | Increment cache-bust version | c | keep | none; do not edit `wordpress/` here |
| `python.mdc` | Python 3.10+, Poetry/Rye, 90% coverage | a, stale | delete file | `pyproject.toml` uses 3.11 and uv; Ruff in CI |
| `python.mdc` | Typing, PEP 8, Ruff, pytest | a | delete file | Ruff and pytest already run |
| `testing-quality.mdc` | Test layout, samples, coverage, CI checklist | a | delete file | `web/__tests__/` and `data_ingestion/tests/` |
| `todo.mdc` | Egg / chick / chicken status flow | c | keep | none |
| `SKILL.md` | Luca/Vivek site names and production hosts | c | keep short | launch/doctor scripts |
| `SKILL.md` | Do not commit library text or secrets | c | keep | blocked-files + secrets check |
| `SKILL.md` | Bind 127.0.0.1; no production URL | a / c | keep the flag names; drop script restatement | `launch.sh`, `doctor.sh` |
| `SKILL.md` | Dry-run flags for chat, login, email, DB | c | keep | none |
| `SKILL.md` | Launch, doctor, drive, cleanup commands | c | keep | scripts |
| `SKILL.md` | Doctor CSP / 401 / redirect details | a | delete | `doctor.sh` |
| `SKILL.md` | Node 24, `next` binary, no local DB migrate | a | delete | `web/package.json` |
| `SKILL.md` | Selector catalog duplicated in features | a | delete from skill; keep in feature files | feature maps |
| `SKILL.md` | `test:queries:*` is paid | c | keep | none |
| `SKILL.md` | Evidence rules and screenshot policy | c | keep | none |
| `SKILL.md` | Drive exit codes and PASS meaning | c | keep | `drive.sh` |
| feature files | User handles, gotchas, dry-run limits | c | keep short | none |
| feature files | Jest suite paths and paid query commands | a | delete | package scripts |
| `docs/PRD.md` | Product goals and FR list | a | stop agent read-first; keep for people | none |
| `docs/PRD.md` | Root `middleware.ts` in FR5.2 | a, stale | fix path to `web/src/proxy.ts` | hygiene on agent text |
| `docs/file-structure.md` | Root `app/`, `pages/`, `middleware.ts` map | a, stale | replace with short current map | filesystem |
| `docs/backend-structure.md` | API and data architecture | a | stop agent read-first; keep for people | none |
| `docs/frontend-guidelines.md` | Tailwind, a11y, history UI | a / c | stop agent read-first; a11y kept in frontend rule | none |
| `docs/data-ingestion.md` | Pipeline overview and 250-token chunk diagram | a | stop agent read-first; keep for people | splitter defaults |
| `docs/tech-stack.md` | Next.js 14, Python 3.9+, Express, Yarn, pyenv | a, stale | fix versions; drop Express/Yarn/pyenv | `web/package.json`, `pyproject.toml` |
| `docs/SECURITY-README.md` | JWT, cookies, cron, plugin auth write-up | a | stop agent read-first; keep for people | existing security tests |
| `docs/TESTS-README.md` | Jest layout and embedding eval | a | stop agent read-first; keep for people | none |
| `docs/TESTS-README.md` | Root `__tests__/middleware.test.ts` | a, stale | point at `web/__tests__/middleware.test.ts` | none |

## Counts

| Class | Claims |
| ---: | ---: |
| (a) | 72 |
| (b) | 5 |
| (c) | 28 |
| Stale | 16 |

Stale claims (not true now):

1. Next.js 14 — app is Next.js 16.
2. `web/middleware.ts` — proxy is `web/src/proxy.ts`.
3. `docs/user-auth-TODO.md` — file is missing.
4. `fetchWithTokenRefresh` as the token helper — export is `fetchWithAuth`.
5. Poetry/Rye — repo uses uv.
6. Python 3.10+ / 3.9+ — repo uses Python 3.11.
7. `pip-compile` as the current lock flow — CI uses uv export.
8. Do not `npm install` at repo root — root workspaces expect root install.
9. Password must include a symbol — `validatePasswordStrength` does not require one.
10. Express as the API server — Next.js API routes, no Express import.
11. Yarn as a package tool — npm.
12. pyenv as Python tooling — uv.
13. Ingest chunks of 300-500 tokens — default is 250 tokens with 50 overlap.
14. Markdown 120-character limit — MD013 is disabled.
15. `next-safe-action` — not used.
16. Semicolon-free TypeScript — the TypeScript tree uses semicolons.

## New checks

| Check | Replaces | Fail message names |
| --- | --- | --- |
| `tests/ingest_site_cli.py` | `--site` + `load_env` rule | `load_env(args.site)` |
| `tests/agent_text_hygiene.py` | markdownlint MD024/MD029/MD040 and stale agent facts | replacement path or tag |
| `tests/no_hardcoded_secrets.py` | "do not hardcode secrets" for live key material | environment variables |

CI runs the three test modules in `.github/workflows/monorepo-ci.yml`.

## People docs (inventory only)

These files are not agent-facing. This audit does not delete them.

| File | Bytes |
| --- | ---: |
| `docs/API-SECURITY-AUDIT.md` | 11614 |
| `docs/API-SECURITY-CHECKLIST.md` | 7875 |
| `docs/AUDIT-LOG-TTL-SETUP.md` | 1883 |
| `docs/GETTING-STARTED.md` | 9415 |
| `docs/SECURITY-TODO.md` | 7899 |
| `docs/TROUBLESHOOTING.md` | 6745 |
| `docs/app-flow.md` | 17633 |
| `docs/author-scope-benchmark.md` | 3709 |
| `docs/chunking-strategy.md` | 17746 |
| `docs/commit-hooks.md` | 6746 |
| `docs/country-only-zero-row-proposal.md` | 7942 |
| `docs/demo-mode.md` | 1789 |
| `docs/deployment-guide.md` | 4366 |
| `docs/downvote-feedback-workflow.md` | 5089 |
| `docs/email-tracking-reporting.md` | 7394 |
| `docs/ingestion-runbook.md` | 32047 |
| `docs/login-bootstrap-guide.md` | 6257 |
| `docs/prompt-management.md` | 8013 |
| `docs/python-utilities.md` | 15143 |
| `docs/secret-rotation.md` | 8483 |
| `docs/title-scope-ingestion-guide.md` | 5504 |
| **People-only total** | **193292** |
