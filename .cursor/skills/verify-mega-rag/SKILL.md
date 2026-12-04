---
name: verify-mega-rag
description: Drive the Mega RAG Chatbot web app in web/ as a user. Use when you
  need to launch Luca or Vivek locally, check the instance, exercise a mapped
  feature, and store gitignored evidence.
---

# Verify Mega RAG Chatbot

Drive the Next.js chatbot in `web/` as a user. A user sees a browser.

This repo is public.
Never commit library text, retrieval candidates, answers, eval data, JSON
results, screenshots of answers, logs that contain passages, or secrets.

Evidence root: `.verify-mega-rag/` (gitignored). Name that path in every report.

## Safety

- Bind `127.0.0.1` only. Do not use the `0.0.0.0` bind in `web/scripts/dev.js`.
- Never point `NEXT_PUBLIC_BASE_URL` at production.
- Never hard-code admin or test passwords.
- Chat, email, and database writes are dry-run by default.
- Set an explicit flag only when you intend the side effect:
  - `VERIFY_MEGA_RAG_LIVE_CHAT=1` to send a real question
  - `VERIFY_MEGA_RAG_LIVE_LOGIN=1` to submit a real login
  - `VERIFY_MEGA_RAG_SEND_EMAIL=1` to send email
  - `VERIFY_MEGA_RAG_WRITE_DB=1` to write Firestore
- Read `PINECONE_INDEX_NAME` from `.env.<site>`.
  Set `VERIFY_MEGA_RAG_INDEX` to override it for one run.
  Do not hard-code an index name.

## Launch

Do not use `cd web && npm run dev` for this skill. That command binds all
interfaces.

```bash
.cursor/skills/verify-mega-rag/scripts/launch.sh --site SITE --port 3000
```

Use the Luca site id for Luca. Use the public site id for Vivek.

Ready means usable chrome, not only a TCP listen.
The first HTML is a Next.js shell. `#email-input` and `#userInput` appear
after hydrate.

First compile can take several minutes.
Need a `next` binary from `cd web && npm ci`.
Do not run Luca and Vivek against the same `web/.next` tree at the same time.

Teardown: `scripts/cleanup.sh`. Never kill by process name.

## Doctor and drive

```bash
.cursor/skills/verify-mega-rag/scripts/doctor.sh
.cursor/skills/verify-mega-rag/scripts/drive.sh --feature login-logout
```

Do not drive a sick instance.
Prefer the real UI. Do not treat APIs or Jest as the user path.
`test:queries:*` is a paid live call. Point it at the loopback URL only.

Drive ids: `ask-sourced-answer`, `title-scope`, `content-filters`,
`login-logout`, `history-and-sharing`, `logged-out-share`.

Default drive is dry-run. It does not submit chat, login, email, or votes.

`drive.sh` exit codes:

- `0` PASS — the named feature was exercised
- `1` FAIL — a required check failed
- `2` BLOCKED — a precondition stopped the journey
- `3` NOT VERIFIED — the helper did not exercise the feature

A `PASS` line must exercise the feature.
Do not print `PASS` for `BLOCKED` or `NOT VERIFIED`.

## Evidence

Write only under `.verify-mega-rag/runs/<id>/`.
The current pointer is `.verify-mega-rag/current/`.

Capture site, port, PID, base URL, feature id, dry-run flags, HTTP status
codes, `doctor.txt`, and `drive-<feature>.txt`.

Do not capture answer text, source lists, title-scope JSON, `test:queries`
output, or env values.

A login-page screenshot is allowed. An answer screenshot is not.

## Helpers

Run scripts from any cwd. Do not call `scripts/launch.mjs` directly.
Do not call `scripts/mock-luca-proxy.py` except from the self-test.

See `features/README.md` for the feature map.

Run `/maintain-verification-skill` when routes, selectors, or site flags
change.
