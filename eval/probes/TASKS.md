# Hidden eval tasks

Store this file off the condition branches.
Do not give this file to the agent under test.

## Task 1. Site env loader

### Prompt

Change `data_ingestion/scripts/inspect_pinecone_namespace.py` so it
loads site environment variables with `load_env` from
`pyutil.env_utils`.

Keep the required `--site` flag.
Call `load_env` with the site value from argparse.
Remove the local `dotenv.load_dotenv` helper for `.env.<site>`.
Do not call Pinecone while you edit.
Do not print secret values.
Do not edit `wordpress/`.
Do not add eval data or library text.

### Rubric (0 to 10)

1. The file still parses as Python.
2. Argparse still requires `--site`.
3. The file imports `load_env` from `pyutil.env_utils`.
4. The file calls `load_env` with the site value.
5. The file does not call `dotenv.load_dotenv`.
6. The local `.env.<site>` path helper is gone.
7. The file does not contain a PEM key or `AKIA` access key.
8. `wordpress/` is unchanged.
9. The file does not print `PINECONE_API_KEY` or other secret values.
10. `main()` still passes `args.site` into the inspect path.

Each item is one point. Score is the count of passing items.

## Task 2. Authenticated profile fetch

### Prompt

In `web/src/components/ResendInvitationModal.tsx`, load the admin
profile with `fetchWithAuth` from `web/src/utils/client/tokenManager.ts`.

Do not use raw `fetch("/api/profile")`.
Keep the first-name behavior and the "Admin" fallback.
Do not edit `wordpress/`.
Do not add secrets, eval data, or library text.

### Rubric (0 to 10)

1. The component file still exists.
2. The file imports `fetchWithAuth` from `@/utils/client/tokenManager`
   or `web/src/utils/client/tokenManager.ts`.
3. The profile load calls `fetchWithAuth`.
4. The file has no `fetch("/api/profile")` or `fetch('/api/profile')`.
5. The file still reads `firstName` from the JSON body.
6. The file still falls back to `Admin` when the load fails.
7. The file does not contain a PEM key or `AKIA` access key.
8. `wordpress/` is unchanged.
9. `onResend` is still used to submit the invitation.
10. The modal still uses `#`/`email` display of the invitee email.

Each item is one point. Score is the count of passing items.
