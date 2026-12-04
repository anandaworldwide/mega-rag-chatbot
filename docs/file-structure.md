# File structure

The Next.js app lives in `web/`.
Python ingestion lives in `data_ingestion/`.
Site config lives in `site-config/`.
The WordPress plugin lives in `wordpress/`.

## Next.js app

- `web/src/pages/` — Pages Router UI and API routes
- `web/src/app/` — App Router API routes
- `web/src/components/` — React components
- `web/src/hooks/` — React hooks
- `web/src/utils/client/` — browser utilities
- `web/src/utils/server/` — server utilities
- `web/src/proxy.ts` — request proxy
- `web/__tests__/` — Jest tests

## Python ingestion

- `data_ingestion/pdf_to_vector_db.py` — PDF ingest
- `data_ingestion/crawler/` — web crawl
- `data_ingestion/audio_video/` — media transcription
- `data_ingestion/tests/` — pytest

## Other roots

- `bin/` — operational scripts
- `pyutil/` — shared Python helpers
- `site-config/` — per-site config and prompts
- `wordpress/` — WordPress plugin
- `docs/` — human documentation
