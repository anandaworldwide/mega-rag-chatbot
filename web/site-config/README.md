# @site-config

This directory contains configuration files for different sites and their associated chatbots. Each site has its own set
of configurations and prompts.

## Structure

- `config.json`: Main configuration file for all sites
- `prompts/`: Directory containing prompt templates and configurations for each site

## config.json

This file contains site-specific configurations for different chatbots. Each site has its own object with various
settings.

### Configuration Options

- `name`: The name of the chatbot
- `shortname`: A short name for the chatbot
- `tagline`: A brief description or slogan for the chatbot
- `greeting`: The initial greeting message from the chatbot
- `welcome_popup_heading`: Heading for the welcome popup
- `other_visitors_reference`: How to refer to other visitors
- `parent_site_url`: URL of the parent website
- `parent_site_name`: Name of the parent website
- `help_url`: URL for help documentation
- `help_text`: Text to display for the help link
- `collectionConfig`: Configuration for different document collections
- `libraryMappings`: Mappings for different library sources
- `includedLibraries`: Libraries on the site. Each entry is a name string, or an object with `name`, optional
  `weight`, and optional `accessEmailsEnv`. `accessEmailsEnv` names an env var that holds a comma-separated email
  allow list. Emails stay out of git. A library without this field is open to every user. A missing or empty env
  list hides that library.
- `enableGeographicLocationCheck`: Optional boolean. Default is false. When true, the site starts a
  location-vs-metaphor check at the same time as retrieval. Real geographic queries stay on the geo path.
  Metaphorical language (path, nearness, place, inner center) stays on library retrieval. This flag lives in
  site config only. It has no environment variable.
- `enableFollowUpStreaming`: Optional boolean. Default is false. When true, the web client and the
  embed widget send `streamFollowUp: true` on `/api/chat/v1`. The server then streams the follow-up
  answer. This flag lives in site config only. It has no environment variable.
- `listCompletenessNote`: Optional object. Default is off when omitted. Fields are `enabled`,
  `catalogUrl`, and `noteText`. When `enabled` is true and the other fields are set, the server
  appends `noteText` as a final markdown paragraph after an exhaustive list answer that contains
  three or more markdown list items. `catalogUrl` must use `https`. The code replaces
  `{catalogUrl}` in `noteText` with `catalogUrl` when that token is present. The note is skipped
  for an empty answer, an aborted request, a short list, or an answer that already contains
  `catalogUrl`. Site config only. No environment variable.
- `collapseFiltersInAdvancedDrawer`: Optional boolean. Default is false. When true, content filter
  controls sit in an Advanced drawer that starts closed. This flag lives in site config only. It has
  no environment variable.
- `defaultNumSources`: Optional integer. Default is 4 when omitted. The chat API uses this count for
  every question. A client `sourceCount` field is ignored. This flag lives in site config only. It
  has no environment variable.
- `enableSuggestedQueries`: Boolean to enable/disable suggested queries
- `enableMediaTypeSelection`: Boolean to enable/disable media type selection
- `enableAuthorSelection`: Boolean to enable/disable author selection
- `enableAutoAuthorScope`: Boolean (Luca only) to enable automatic per-query author scope with relevance-first
  retrieval and a configurable Master/Swami score boost. When enabled, add an `auto` entry to `collectionConfig` and
  default the UI to that option.
- `authorScopeBlend`: Optional boost factors for auto mode (`masterSwamiBoost`, `broadMasterSwamiBoost`). Auto blend
  runs one broad similarity search, then multiplies Master/Swami document scores by `(1 + δ)` before ranking. Default
  δ is `0.2`; broad follow-up hint uses `0.08`. Deprecated keys `masterSwamiWeight` / `broadMasterSwamiWeight` cause
  startup failure when `enableAutoAuthorScope` is true. See [author-scope-benchmark.md](../../docs/author-scope-benchmark.md)
  for manual regression queries.
- `minRetrievalScore`: Optional cosine similarity floor for chat retrieval (e.g. `0.5` on Luca). Documents below the
  floor are dropped before ranking; if none pass, retrieval continues with empty context and the LLM may still
  answer from the system prompt (e.g. Wiki, Luca identity). Omit the key (or set `0`) to disable the cutoff — every
  cosine score is `>= 0`, so a floor of `0` never rejects anything. Values are clamped to `[0, 1]`; out-of-range
  values log a startup warning. Tune using debug logs (`[RAG] Relevance cutoff: min=…, topScore=…, rejected=…`).
- `authorAliases`: Optional map of lowercase aliases (author first names or nicknames) to canonical Pinecone
  author display names for deterministic named-author detection. Single-token query aliases must live here or in
  `author_mappings.json`. The generated index does not auto-derive first names or surnames from canonical names.
  Do not map shared surnames (e.g. `nayaswami`), work titles (e.g. `gita`), or generic entitlement terms
  (e.g. `lightbearer`) to a single author.

### Auto author scope behavior (Luca)

When `enableAutoAuthorScope` is enabled:

- The **web UI** defaults to `collection: "auto"` and sends that value to `/api/chat/v1`.
- **API clients** (WordPress plugin, direct API calls) that omit `collection` fall back to `"whole_library"` in
  [`web/src/app/api/chat/v1/route.ts`](../src/app/api/chat/v1/route.ts). They do **not** receive auto blend unless they
  explicitly send `"auto"`. This preserves backward compatibility for integrations that never sent a collection field.
- **First message in a conversation** skips the history-aware rephrase/author-scope LLM call (no chat history yet).
  Non-English first messages still get a short English restatement so library search and location checks run on
  English. If the original uses Devanagari or other non-Latin letters, location intent also checks that original
  so a library-flavored rewrite cannot drop a Hindi nearest-center question off the geo path. Scope uses
  deterministic alias matching (manual `authorAliases` plus an auto-generated index from Firestore
  `libraryStats/{site}.authors`) plus the default blend boost when no author is named. Follow-up messages piggyback
  author-scope classification on the rephrase call, which also emits the standalone question in English.
- **Named-author detection uses the current user utterance**, not the history-rewritten standalone question. Rephrase
  often injects Master/Swami names from prior turns; matching on that rewrite would hard-filter authors the user never
  named in this question. The rewritten question is still used for the vector query.
- **Prompt filter labels** (`activeFiltersSummary`):
  - `Author ranking: Automatic` — score boost only; not a hard filter; never tell the user to turn it off.
  - `Query-inferred author focus (not a UI filter)` — preferred source mentions apply a Pinecone author `$eq` or `$in`
    because the current question named an author. If that search is empty or the hits share no topic tokens, retrieval
    retries without that author. Strict `only by` / `only from` keeps the author filter. Subject mentions do not lock
    the author. This is not a user-set control; do not say they set a focused-author filter. This line does **not**
    replace a user-set `Collection` line; both appear when a restrictive collection is also active. Partial-word matches
    inside author names, and synonym-only matches, are not treated as semantic certainty.
  - User-set `Collection` / `Libraries` / `Media types` / `Source scope` — the only lines that may produce "broaden or
    turn off that filter."
- **Author metadata required for the Pinecone author filter**: Named-author `$eq` / `$in` only matches vectors that
  store an `author` field. Video pages that have no author metadata cannot be returned by that filter, even when the
  page is about that person. Preferred retry without the author filter can still surface those pages.
- **Named-author detection at scale**: When auto author scope is active, chat loads a cached author index from Firestore
  `libraryStats/{site}.authors` (1h in-process cache, fail-fast timeout). The generated index uses full canonical
  Pinecone author names plus explicit `author_mappings.json` variants. It does not auto-derive first names or surnames.
  Manual `authorAliases` in config still override generated tokens. The index refreshes weekly via GitHub Actions
  (`.github/workflows/library-stats.yml` running `bin/vector_db_stats.py --site ananda --env prod --write-firestore`).
- `accessRequestReminders`: Optional reminder schedule for pending access-request emails. Site config only.
  No environment variable. `firstDelayHours` is the wait before reminder 1 (default 24). `secondDelayHours`
  is the wait before reminder 2 (default 72). `maxCount` is the cap on reminders (default 2). Reminder 1
  goes to the assigned admin. Reminder 2 goes to the assigned admin and copies site superusers. After
  `maxCount` the job stops. Login-required sites inherit the defaults when this object is absent.
- `accessControl`: Optional site-specific access hierarchy. When enabled, `levels` defines numeric access values,
  `defaultLevel` defines public/default access, `superuserLevel` defines the highest local role level, and
  `salesforceOnlyLevels` can reserve levels for Salesforce-derived access.
- `downvoteFeedbackHint`: Optional short line next to the downvote comment field. The default is
  "Your comments help us fix search results." A site can set its own wording in `config.json`.
- `loginImage`: Image to display on the login screen
- `happyPathCheck`: Optional login happy-path check. Set `enabled` to `true` for a login site to run the scheduled check. Put the production URL in `productionBaseUrl`, extra production host names in `productionHosts`, the automated-test requester name in `requesterName`, and the full name of the expected approver in `expectedApproverName`. An enabled site needs `expectedApproverName`. Optional `testEmail` uses the generic default when it is absent. Other sites stay off unless this object has `enabled: true`.
- `footer.links`: Optional footer links. Each item has `label`, optional `url`, and optional `icon`. Put `{year}` in a
  `label` to insert the current calendar year at render time. Example: `Copyright © {year} Example`. The renderer
  replaces every `{year}` token with `new Date().getFullYear()`. Labels without `{year}` stay unchanged. The helper
  runs the same way on the server and the client. A year change between SSR and hydration is rare; the year text
  node uses `suppressHydrationWarning` in that case.

## Prompts

Each site has its own prompt configuration in the `prompts/` directory:

- `ananda.json`: Configuration for Luca, the Ananda chatbot
- `ananda-public.json`: Configuration for Vivek, the Ananda.org chatbot
- `jairam.json`: Configuration for Free Joe Hunt chatbot
- `crystal.json`: Configuration for Crystal Clarity chatbot

### Prompt Structure

Each prompt configuration consists of:

1. `variables`: Site-specific variables used in the prompts
2. `templates`: Templates for different parts of the prompt, including the base template

The base template for each site is stored in a separate text file (e.g., `ananda-base.txt`, `jairam-base.txt`,
`crystal-prompt.txt`).

## Usage

To add a new site or modify an existing one:

1. Add or modify the site configuration in `config.json`
2. Create or update the corresponding prompt configuration in `prompts/`
3. If needed, create a new base template file for the site's prompts

Ensure that all necessary fields are filled out in both the `config.json` and the prompt configuration files.
