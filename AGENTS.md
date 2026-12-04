# AGENTS

## Workflow

- Change only the files the task needs.
- Do not run `npm run dev`. The server is already running.
- Do not use `rm -rf`. Use `trash`.

## Tests

- Frontend: `cd web && npm run test:all`
- Python ingestion: `cd data_ingestion && python -m pytest`
- After a behavior change, update tests and run the matching suite.
