# Backend Structure

**Purpose:** This document describes the architecture and organization of the backend for the Ananda Library Chatbot
application. It details API endpoints, data storage, authentication mechanisms, and key server-side processes to
facilitate understanding and future development.

---

## 1. Architecture Overview

### System Architecture

```text
┌───────────────────────────────────────────────────────────────────────────────┐
│                                 FRONTEND                                      │
│ ┌─────────────────┐    ┌─────────────────┐    ┌─────────────────────────────┐ │
│ │   Next.js App   │    │ WordPress Plugin│    │     Admin Interface         │ │
│ │                 │    │                 │    │                             │ │
│ │ • Chat UI       │    │ • Chatbot Widget│    │ • Model Stats               │ │
│ │ • Authentication│    │ • JWT Auth      │    │ • Downvotes Review          │ │
│ │ • Answer Pages  │    │ • Site Embed    │    │ • Related Questions Mgmt    │ │
│ └─────────────────┘    └─────────────────┘    └─────────────────────────────┘ │
└───────────────────────────────────────────────────────────────────────────────┘
                                       │
                          ┌─────────────────────────┐
                          │      API GATEWAY        │
                          │                         │
                          │ • JWT Authentication    │
                          │ • Rate Limiting         │
                          │ • CORS & Security       │
                          └─────────────────────────┘
                                       │
┌─────────────────────────────────────────────────────────────────────────────────┐
│                              BACKEND SERVICES                                   │
│                                                                                 │
│ ┌─────────────────┐    ┌─────────────────┐    ┌─────────────────────────────┐   │
│ │   Chat Engine   │    │  Data Ingestion │    │    Analytics & Logging      │   │
│ │                 │    │                 │    │                             │   │
│ │ • LangChain RAG │    │ • PDF Processing│    │ • Chat Logs (Firestore)     │   │
│ │ • OpenAI LLM    │    │ • Web Crawler   │    │ • User Feedback             │   │
│ │ • Streaming     │    │ • Audio/Video   │    │ • Usage Analytics           │   │
│ │ • Geo-Awareness │    │ • Database Sync │    │ • Error Monitoring          │   │
│ └─────────────────┘    └─────────────────┘    └─────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────────────────┘
                                       │
┌────────────────────────────────────────────────────────────────────────────────┐
│                             DATA LAYER                                         │
│                                                                                │
│ ┌─────────────────┐    ┌─────────────────┐    ┌─────────────────────────────┐  │
│ │ Pinecone Vector │    │   Firestore     │    │        Redis Cache          │  │
│ │   Database      │    │   NoSQL DB      │    │                             │  │
│ │                 │    │ • Rate Limits   │    │ • Caching                   │  │
│ │ • Embeddings    │    │ • Chat History  │    │ • Session Storage           │  │
│ │ • Semantic      │    │ • User Data     │    │ • Temporary Data            │  │
│ │   Search        │    │ • Feedback      │    │                             │  │
│ │ • Multi-tenant  │    │ • Analytics     │    │                             │  │
│ └─────────────────┘    └─────────────────┘    └─────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────────────────┘
```

### Technology Stack

- **Framework:** The backend is built primarily using **Next.js**, leveraging both the `pages/api` directory for
  traditional serverless functions and the `app/api` directory (App Router) for edge-compatible routes.
- **Language:** **TypeScript** is the primary language for the Next.js backend logic. **Python** is used for data
  ingestion and processing scripts, including website crawling (`data_ingestion/crawler/website_crawler.py`), PDF
  parsing, audio transcription, and SQL data conversion.
- **Hosting:** Likely deployed on **Vercel** (implied by Next.js usage and edge functions) and potentially uses **AWS
  S3** for media storage and **Firebase** services (Firestore). Four Vercel projects share `web/vercel.json`:
  `ananda-chatbot`, `crystal-chatbot`, `jairam-chatbot`, and `ananda-public-chatbot`. The `ignoreCommand` in that file
  skips non-production builds except for `ananda-chatbot` (`SITE_ID=ananda` or `VERCEL_PROJECT_NAME=ananda-chatbot`).
  Production builds on `main` still run for all four projects.
- **Key Technologies:**
  - **Node.js:** Runtime for the Next.js application.
  - **LangChain:** Framework used for building the core chat logic, orchestrating retrieval, context management, and LLM
    interaction (`makechain.ts`).
  - **OpenAI:** Used for Large Language Model (LLM) inference and text embeddings (via LangChain).
  - **Pinecone:** Vector database used for storing and retrieving document embeddings for the Retrieval-Augmented
    Generation (RAG) process (`pinecone-client.ts`, `config/pinecone.ts`).
  - **Firestore:** NoSQL database used for storing chat logs, user data, votes, cached related questions, rate-limit
    counters, and potentially ingestion queue state (`firestoreUtils.ts`, `services/firebase.ts`,
    `genericRateLimiter.ts`).
  - **Redis:** In-memory data store used for caching and request locks (`redisUtils.ts`). API rate limiting uses
    Firestore (`genericRateLimiter.ts`).
  - **AWS S3:** Object storage used for hosting source audio files and prompt templates with environment separation
    (`awsConfig.ts`, `data_ingestion/utils/s3_utils.py`).
  - **AssemblyAI / Whisper:** Likely used for audio transcription within the Python ingestion scripts.

### Prompt Template Storage

The system supports two storage methods for prompt templates:

**1. Source Tree Storage** (files in codebase):

- **Path**: `web/site-config/prompts/template.txt`
- **Configuration**: `"file": "template-name.txt"` (no `s3:` prefix)
- **Use Case**: Public prompts that don't require privacy protection

**2. S3 Storage** (environment-separated):

- **Development Environment**: `s3://bucket/site-config/dev/prompts/`
- **Production Environment**: `s3://bucket/site-config/prod/prompts/`
- **Legacy Path**: `s3://bucket/site-config/prompts/` (maintained for backward compatibility)
- **Configuration**: `"file": "s3:template-name.txt"` (with `s3:` prefix)
- **Use Case**: Private/sensitive prompts requiring environment separation

**Environment Detection Logic** (for S3-stored prompts only):

1. Checks `NODE_ENV` environment variable
2. Falls back to `VERCEL_ENV` for preview deployments (uses prod path)
3. Defaults to 'dev' for safety

**Prompt Management** (`web/scripts/manage-prompts.ts`):

- Provides secure pull/push/edit/promote workflow for S3-stored prompts
- Implements file locking to prevent conflicts
- Automatic testing and rollback on failures
- Interactive confirmation for production changes
- **Note**: Source tree prompts are managed directly via filesystem edits

---

## 2. API Endpoints

API endpoints are defined in `pages/api/` and `app/api/`. Most endpoints are protected and require authentication.

**Core Chat:**

- **`POST /api/chat/v1`** (`app/api/chat/v1/route.ts`)
  - **Purpose:** Main endpoint for handling user chat queries. Implements the RAG pipeline.
  - **Auth:** Requires JWT authentication (validated via `appRouterJwtUtils.ts`).
  - **Logic:** Takes user question, history, and selected namespace. Retrieves relevant context from Pinecone, interacts
    with LLM via LangChain, streams the response, logs interaction to Firestore. On a no-login site the stored
    uuid is the signed visitor cookie. A different body uuid is rejected.
  - **Response:** Streams `StreamingResponseData` containing text chunks, source documents, and related questions.

- **`POST /api/router-measure`** (`app/api/router-measure/route.ts`)
  - **Purpose:** Measure-only tool-decision router. This route does not change the chat answer path.
  - **Auth:** Same JWT wrapper as chat (`withAppRouterJwtAuth`). Same CORS checks. Own rate limit bucket (`genericRateLimiter`, name `router-measure`, 1000 per day per IP). This bucket is not the chat `query` bucket.
  - **Guard:** The route runs only when `VERCEL_ENV` is `preview` or `development`. Any other value, including unset or empty, returns 404 before auth, rate limit, or a model call.
  - **Model:** Allowlist `gpt-4.1-mini` (default) and `gpt-6-luna` through `ChatOpenAI` and `OPENAI_API_KEY`. Temperature 0. JSON response format. `gpt-6-luna` also sets `reasoning_effort` to `none` so temperature is valid. Optional body fields: `promptVersion` (`v1` or `v2`, default `v1`) and `model`. Other values return 400. Response includes `promptVersion` and `model`.
  - **Logic:** No retrieval, no Pinecone, no geocoding. The route does not write measure data to Firestore. Logs counts, latency, `parseOk`, and flag booleans only.

**Authentication & Authorization:**

- **`POST /api/login`** (`pages/api/login.ts`)
  - **Purpose:** Authenticates users based on username/password.
  - **Auth:** Open.
  - **Logic:** Compares provided password with stored hash (`passwordUtils.ts`), generates a JWT (`jwtUtils.ts`), and
    sets it as an HttpOnly cookie.

**Authorization Utilities:**

- **Answers Page Authorization (`answersPageAuth.ts`):**
  - Controls access to the answers list page and `GET /api/answers`.
  - **All sites:** Only privileged callers (valid sudo cookie, or admin/superuser role) or a valid answers
    viewer cookie can access the list.
  - **Viewer password:** `ANSWERS_VIEWER_PASSWORD` is server-only. When unset, viewer access is off. POST
    `/api/answers/viewer` accepts the password in the body only, uses a constant-time compare, rate-limits
    tries, and never logs the password. A match sets a signed `answersViewer` cookie (`httpOnly`, `Secure`,
    `SameSite=strict`, 30-day expiry). Changing the password invalidates old cookies.
  - **Response fields:** Returns visitor fields (`ip`, `uuid`, `history`) only to privileged callers (valid sudo
    cookie, or admin/superuser role). Viewers do not receive those fields.
  - **Writes:** Viewers are read-only. DELETE and other writes stay privileged-only.
  - **Discrete link visibility:** Only shown to highest privilege users (superusers on login sites, sudo users on
    no-login sites).
  - Functions: `isAnswersPageAllowed()`, `shouldShowAnswersPageLink()`, `getAnswersPageErrorMessage()`,
    `canReadAnswerVisitorFields()`.
- **`POST /api/logout`** (`pages/api/logout.ts`)
  - **Purpose:** Logs out the user.
  - **Auth:** Requires valid JWT.
  - **Logic:** Clears the authentication cookie.
- **`GET /api/web-token`** (`pages/api/web-token.ts`)
  - **Purpose:** Generates a short-lived token, likely for embedding the chatbot in external sites.
  - **Auth:** Requires API key/secret validation.
- **`POST /api/get-token`** (`pages/api/get-token.ts`)
  - **Purpose:** Part of a secure token exchange flow, potentially for WordPress integration.
  - **Auth:** Requires specific token validation.
- **`POST /api/sudoCookie`** (`pages/api/sudoCookie.ts`)
  - **Purpose:** Sets or clears an admin "sudo mode" cookie, bypassing certain restrictions.
  - **Auth:** Requires admin-level privileges (checks JWT for admin role).

**Data Interaction & Features:**

- **`POST /api/vote`** (`pages/api/vote.ts`)
  - **Purpose:** Records user upvotes or downvotes on chat answers.
  - **Auth:** Requires JWT authentication (`apiMiddleware.ts` / `jwtUtils.ts`).
  - **Logic:** Updates vote counts in Firestore (`firestoreUtils.ts`).
- **`GET /api/answers`** (`pages/api/answers.ts`)
  - **Purpose:** Retrieves answers for the answers list page.
  - **Auth:** Privileged callers or a valid answers viewer cookie. Other callers receive 403.
  - **Logic:** Fetches data from Firestore (`answersUtils.ts`), validates access via `answersPageAuth.ts`. Returns
    visitor fields (`ip`, `uuid`, `history`) only when the handler passes `includeVisitorFields`.
- **`POST /api/answers/viewer`** (`pages/api/answers/viewer.ts`)
  - **Purpose:** Checks the shared viewer password and sets the answers viewer cookie.
  - **Auth:** Open at the proxy. Handler rate-limits tries and refuses query-string passwords.

**Answers Page Authorization:**

- **`GET /api/answers/link-visibility`** (`pages/api/answers/link-visibility.ts`)
  - **Purpose:** Determines if the discrete answers page link should be shown to the current user.
  - **Auth:** Uses `answersPageAuth.ts` to check user privileges.
  - **Logic:** Returns visibility status based on user role and site configuration.

**Conversation History & Management:**

- **`GET /api/chats`** (`pages/api/chats.ts`)
  - **Purpose:** Retrieves the caller's conversation history with AI-generated titles.
  - **Auth:** Requires a valid JWT. The uuid comes from the signed session (JWT on
    login sites, signed uuid cookie on no-login sites). Query `uuid` is ignored.
  - **Logic:** Fetches conversations for that session uuid from Firestore. Optional
    `convId` filter still requires the same session uuid.
  - **Response:** Array of chats with `convId`, `title`, `question`, `answer`, and
    related display fields. Returns 401 when the caller has no session.
- **`GET /api/conversation/[convId]`** (`pages/api/conversation/[convId].ts`)
  - **Purpose:** Retrieves full conversation history for a specific conversation ID.
  - **Auth:** Requires JWT authentication (owner verification).
  - **Logic:** Fetches all messages in a conversation grouped by `convId`, supports timestamp filtering for sharing.
  - **Response:** Complete conversation thread with all messages and metadata.
- **`GET /api/document/[docId]`** (`pages/api/document/[docId].ts`)
  - **Purpose:** Retrieves a single document so the owner can open the conversation.
  - **Auth:** Requires a valid JWT and a matching session uuid. Anonymous callers
    receive 401. Other users receive 404.
  - **Logic:** Loads the document and returns it only when `uuid` matches the
    session. Public share reads use `/api/share/[docId]`.
  - **Response:** Owner document fields (`convId`, `timestamp`, `question`,
    `answer`, and related display fields). The response does not include `uuid`
    or `history`.

**Star Functionality:**

- **`POST /api/conversations/star`** (`pages/api/conversations/star.ts`)
  - **Purpose:** Stars or unstars entire conversations for quick access.
  - **Auth:** Requires JWT authentication (owner verification).
  - **Logic:** Batch updates all documents in a conversation with `isStarred` field, validates conversation ownership.
  - **Request:** `{ convId: string, action: "star" | "unstar" }`
  - **Response:** Success confirmation with documents updated count.
- **`GET /api/conversations/starred`** (`pages/api/conversations/starred.ts`)
  - **Purpose:** Retrieves user's starred conversations with pagination.
  - **Auth:** Requires JWT authentication.
  - **Logic:** Queries Firestore for conversations with `isStarred: true`, groups by `convId`, supports cursor-based
    pagination.
  - **Query Params:** `limit` (max 100), `cursor` (timestamp for pagination)
  - **Response:** Array of starred conversations with pagination metadata (`hasMore`, `nextCursor`).

- **`POST /api/contact`** (`pages/api/contact.ts`)
  - **Purpose:** Handles contact form submissions.
  - **Auth:** Likely open or uses basic CSRF protection.
  - **Logic:** Sends email or stores contact message.

**User Profile Management:**

- **`GET /api/profile`** (`pages/api/profile.ts`)
  - **Purpose:** Retrieves current user's profile information.
  - **Auth:** Requires JWT authentication.
  - **Logic:** Returns user's email, UUID, role, first name, last name, and email change status.
  - **Response:** User profile data including pending email changes.
- **`PATCH /api/profile`** (`pages/api/profile.ts`)
  - **Purpose:** Updates user profile information and handles activation completion.
  - **Auth:** Requires JWT authentication.
  - **Logic:** Updates first name, last name, or cancels email changes. When a user with `activated_pending_profile`
    status completes their profile, automatically transitions them to `accepted` status, logs activation completion, and
    sends welcome email.
  - **Welcome Email:** Automatically sent when user completes activation (transitions from `activated_pending_profile`
    to `accepted`). Email includes site-specific branding and a button to access the chatbot homepage.
  - **Request:** `{ firstName?: string, lastName?: string, cancelEmailChange?: boolean }`
  - **Response:** Success confirmation.
- **`POST /api/submitNpsSurvey`** (`pages/api/submitNpsSurvey.ts`)
  - **Purpose:** Stores Net Promoter Score survey results.
  - **Auth:** Requires JWT authentication.
  - **Logic:** Writes survey data to Firestore.

**Admin Approver Selection System:**

- **`GET /api/admin/approvers`** (`pages/api/admin/approvers.ts`)
  - **Purpose:** Retrieves admin approver lists from Firestore for self-provisioning flow.
  - **Auth:** Public at the proxy (`alwaysPublicApis`). Handler uses skipAuth: true for self-provisioning
    on login-required sites. Rate-limited. Returns 403 when `siteConfig.requireLogin` is not true.
    The Next.js 16 proxy runs on Node, not Edge. If the proxy or JWT layer returns 401 or 403
    for this path on a login site, it sends a throttled ops alert. Alert failure does not change
    the response.
  - **Logic:** Loads site configuration, queries Firestore for `isApprover` admins, caches results
    for 5 minutes. Sends a throttled ops alert when site config is missing, the database is down,
    the query fails, or Firestore returns zero approvers on a login site (fallback and 404).
  - **Response:** JSON structure with lastUpdated timestamp and regional admin groupings.
- **`POST /api/admin/requestApproval`** (`pages/api/admin/requestApproval.ts`)
  - **Purpose:** Processes self-provisioning approval requests and sends notification emails.
  - **Auth:** Public at the proxy (`alwaysPublicApis`). Handler uses skipAuth: true for self-provisioning
    on login-required sites. Rate-limited. Refuses blacklisted emails. Returns 403 when
    `siteConfig.requireLogin` is not true.
  - **Logic:** Stores pending request in Firestore collection, sends approval request email to selected admin with
    review link, sends confirmation email to requester.
  - **Request:** `{ email: string, name: string, selectedAdmin: { name, email, location } }`
  - **Response:** Success confirmation with request ID.
- **`GET /api/admin/pendingRequests`** (`pages/api/admin/pendingRequests.ts`)
  - **Purpose:** Retrieves pending approval requests for authenticated admin review.
  - **Auth:** Requires JWT authentication and admin privileges.
  - **Logic:** Queries Firestore for pending requests assigned to current admin, supports approve/deny actions with
    optional messages, updates request status and sends notification emails.
  - **Deny fields:** Optional `message` (user-facing; stored as `adminMessage` and included in the denial email) and
    required `privateNote` (admin-only; stored as `adminPrivateNote`, never emailed). Approve still uses optional
    `message` only (welcome text in the activation email).
  - **Denial email attribution:** Uses the processor (`processedBy` / `processedByName`) for “denied by”, “Message
    from”, and the contact email — not the originally assigned admin — so superuser overrides name the person who
    actually acted.
  - **Response:** Array of pending requests with requester details and action capabilities.

**Admin & Maintenance:**

- **`GET /api/firestoreCron`** (`pages/api/firestoreCron.ts`)
  - **Purpose:** Scheduled task endpoint for Firestore maintenance (e.g., data cleanup, aggregation).
  - **Auth:** Requires Cron Secret (`cronAuthUtils.ts`).
- **`POST /api/pruneRateLimits`** (`pages/api/pruneRateLimits.ts`)
  - **Purpose:** Scheduled task endpoint to delete old rate-limit documents in Firestore.
  - **Auth:** Requires Cron Secret.
- **`POST /api/admin/digestSelfProvision`** (`pages/api/admin/digestSelfProvision.ts`)
  - **Purpose:** Daily digest of user activation attempts and completions, including whether each activated user came through an admin invite, admin approval, or a pre-approved domain match.
  - **Auth:** Requires Cron Secret or JWT authentication.
  - **Schedule:** Daily at 1:00 PM UTC (configured in `vercel.json`).
- **`GET /api/admin/model-performance`** (`pages/api/admin/model-performance.ts`)
  - **Purpose:** Returns model performance averages for the last 7 days.
  - **Auth:** Requires admin privileges (JWT or sudo based on site config).
  - **Response:** Per-model averages and standard deviations for TTFB, streaming, total time, and tokens.
- **`POST /api/admin/model-performance-digest`** (`pages/api/admin/model-performance-digest.ts`)
  - **Purpose:** Daily email digest of model performance for the last 24 hours.
  - **Auth:** Requires Cron Secret or JWT authentication.
  - **Schedule:** Daily at 2:15 PM UTC (configured in `vercel.json`).
- **`POST /api/admin/cleanupExpiredInvitations`** (`pages/api/admin/cleanupExpiredInvitations.ts`)
  - **Purpose:** Daily cleanup of expired pending account invitations (older than 14 days).
  - **Auth:** Requires Cron Secret or JWT authentication.
  - **Schedule:** Daily at 2:00 AM UTC (configured in `vercel.json`).
  - **Logic:** Queries Firestore for pending invitations with `inviteExpiresAt <= now`, deletes expired documents,
    writes audit logs, and sends ops alerts with cleanup summary.
- **`GET /api/stats`**, **`GET /api/downvotedAnswers`**, **`POST /api/adminAction`**
  - **Purpose:** Various endpoints for administrative tasks like viewing statistics, managing content.
  - **Auth:** Requires admin-level privileges (JWT validation).
- **`POST /api/cron/download-locations`** (`pages/api/cron/download-locations.ts`)
  - **Purpose:** Daily download and update of location data CSV from external source to S3.
  - **Auth:** Requires Cron Secret or JWT authentication (hybrid auth).
  - **Schedule:** Daily at 3:00 AM UTC (configured in `vercel.json`).
  - **Logic:** Downloads CSV from `LOCATION_DATA_DOWNLOAD_URL` if defined, compares to existing S3 file
    (`site-config/location/${siteId}-locations.csv`), uploads if different. Sends ops alerts on updates or failures.
- **`GET|POST /api/cron/remindLucaS3Backup`** (`pages/api/cron/remindLucaS3Backup.ts`)
  - **Purpose:** Quarterly email reminding the Luca ops list (`OPS_ALERT_EMAIL`) to back up Luca S3 locally.
  - **Auth:** Requires Cron Secret or JWT authentication. The proxy lets vercel.json cron paths through only when Authorization Bearer matches CRON_SECRET (constant-time). The handler still verifies CRON_SECRET. A Bearer header on any other route does not skip login.
  - **Schedule:** 15:00 UTC on 1 January, 1 April, 1 July, and 1 October (`vercel.json`). Morning Pacific time.
  - **Logic:** Sends only when `SITE_ID` is `ananda`. Other deployments that share this cron return without emailing.
- **`GET|POST /api/cron/nagPendingAccessRequests`** (`pages/api/cron/nagPendingAccessRequests.ts`)
  - **Purpose:** Reminds admins about access requests still pending after three days, then every three days until
    handled.
  - **Auth:** Requires Cron Secret or JWT authentication (hybrid auth).
  - **Schedule:** Daily at 1:20 PM UTC (configured in `vercel.json`).
  - **Logic:** On login-required sites, queries `*_admin_approval_requests` for `status == pending` with
    `createdAt` at least three days old. Sends a NAG email when `lastNaggedAt` is missing or at least three days old,
    then updates `lastNaggedAt` / `nagCount` on the request document.

**Middleware:**

- **Next.js request interceptor (`src/proxy.ts`):** Intercepts requests globally or for specific paths. Handles JWT
  verification for protected pages/routes, cron Bearer checks for vercel.json paths, and public-path allowlisting.
- **API Middleware:** Wrappers applied to API handlers to enforce authentication (JWT validation), CORS policies, rate
  limiting, and error handling.

---

## 3. Database Schema

Data is stored across multiple services:

- **Firestore:**
  - **`chatLogs` (Collection):** Stores records of each chat interaction.
    - `question`: User's query.
    - `answer`: LLM's generated response.
    - `sources`: Array of source document metadata used for the answer.
    - `timestamp`: Time of the interaction.
    - `userId`: Identifier for the user (if logged in).
    - `sessionId`: Identifier for the chat session.
    - `vote`: Number indicating vote status (e.g., 1 for up, -1 for down, 0 for none).
    - `messageId`: Unique ID for the message pair.
    - `namespace`: The Pinecone namespace used.
    - **`convId`**: UUID v4 string that groups messages into conversations. New conversations generate new IDs;
      follow-ups reuse existing IDs.
    - **`title`**: AI-generated conversation title (~4-5 words) stored only on the first message of each conversation.
      Follow-up messages reference the initial title.
    - **`uuid`**: User identifier for cross-device conversation sync and ownership verification.
    - **`isStarred`**: Boolean indicating if the conversation is starred by the user. Applied to all documents in a
      conversation for consistent querying and filtering.
    - (Other potential fields: feedback, model used, etc.)
  - **`answers` (Collection):** Possibly stores standalone answers or references chat logs for voting/retrieval. Schema
    likely overlaps significantly with `chatLogs`.
  - **`votes` (Collection):** Tracks individual votes.
    - `userId`: Voting user.
    - `questionId`/`messageId`: Identifier for the voted item.
    - `voteType`: 'up' or 'down'.
  - **`users` (Collection - Inferred):** Stores user login credentials.
    - `username`: User identifier.
    - `passwordHash`: Hashed password (`bcrypt` used in `passwordUtils.ts`).
    - `roles`: (Potentially) User roles (e.g., 'admin').
  - **`npsSurveys` (Collection):** Stores NPS survey responses.

  - **`modelComparisons`, `modelComparisonVotes` (Collections):** Data related to A/B testing or comparing different LLM
    responses.
  - **`modelPerformance` (Collection):** Environment-prefixed (`dev_model_performance`, `prod_model_performance`)
    records of per-request performance metrics (timings, tokens, model name, site ID, and status).
  - **`ingestQueue` (Collection - Inferred):** Used by Python scripts to manage the data ingestion pipeline for sources
    like websites, PDFs, audio, video, and SQL databases.

- **Pinecone:**
  - **Index(es):** Contains vector embeddings of source documents. Organized by `namespace` (e.g., 'ananda', 'jairam',
    'crystal').
  - **Vectors:** High-dimensional representations of text chunks.
  - **Metadata (`DocMetadata.ts`):** Stored alongside vectors.
    - `source`: Original filename or URL.
    - `pageNumber`: Page number for PDFs.
    - `loc`: Location information (e.g., line numbers).
    - `txtPath`: Path to the text file.
    - `text`: The actual text chunk embedded.
    - `type`: Source type ('pdf', 'audio', 'youtube', 'txt').
    - `title`: Document title.
    - `author`: Document author.
    - `url`: URL source (e.g., from web crawling).
    - `publishedDate`: Publication date.
    - `s3Key`: Path to the audio file in S3 (for audio sources).
    - `startSecond`, `endSecond`: Timestamps for audio/video chunks.
    - `required_access_level`: Numeric access level required to retrieve the vector (defaults to `0`/public).
    - `access_level`: Legacy string access classification retained for compatibility (e.g., `"public"`, `"kriyaban"`).

- **Redis:**
  - Stores cache values and short-lived locks, such as related-question results and chat request idempotency keys
    (`redisUtils.ts`).

- **Firestore rate-limit documents:**
  - The API rate limiter stores counters in `{dev|prod}_rateLimits`. The document ID is `{ip}_{name}`.

- **AWS S3:**
  - Stores raw media files (primarily audio `.mp3`, `.wav`) processed during data ingestion. File paths are stored in
    Pinecone metadata (`s3Key`).

### Access Control Metadata

The system implements **inclusion-based access level filtering**. Each user resolves to an effective numeric access
level, and each Pinecone vector can specify the minimum numeric `required_access_level` needed to retrieve it. A user
can retrieve content when `user.accessLevel >= vector.required_access_level`.

**Metadata Fields:**

- **`required_access_level`**: Numeric Pinecone vector metadata used by retrieval filters.
  - **Default value**: `0` for public content.
  - **Restricted values**: Site-configured values such as `200` for Kriyaban or `600` for Minister.
  - **Filtering behavior**: Missing metadata is treated as public for backwards compatibility.
- **`access_level`**: Legacy string metadata retained for compatibility with older vectors and tooling.
  - Examples: `"public"`, `"kriyaban"`, `"minister"`.

**Site Configuration (`web/site-config/config.json`):**

```json
{
  "ananda": {
    "accessControl": {
      "enabled": true,
      "defaultLevel": 0,
      "superuserLevel": 9999,
      "salesforceOnlyLevels": [600, 700],
      "levels": [{ "key": "public", "label": "Public", "value": 0 }]
    }
  }
}
```

**User Access Sources:**

- **`superuser` role**: Receives the configured `superuserLevel`.
- **Salesforce match**: Optional integration writes `salesforceId`, `salesforceAccessLevel`, and sync metadata.
- **Manual admin assignment**: Admin UI writes `manualAccessLevel` within role-based caps.
- **Default**: Falls back to the site's `defaultLevel`.

**Implementation Components:**

1. **Ingestion Pipeline (`data_ingestion/`):**
   - **Explicit metadata**: New ingestion writes `required_access_level` from source data or explicit CLI flags.
   - **Audio/video**: `transcribe_and_ingest_media.py --required-access-level <number>`.
   - **SQL/database**: `ingest_db_text.py --required-access-level-field <wp_posts_column>`.
   - **Public defaults**: PDF and crawler ingestion write `required_access_level: 0`.

2. **Query Filtering (`web/src/app/api/chat/v1/route.ts`):**
   - **Filter generation**: `buildPineconeAccessFilter()` creates the access clause.
   - **Inclusion logic**: Allows missing `required_access_level` or numeric values less than or equal to the user level.
   - **Legacy compatibility**: Also excludes legacy `access_level` keys above the effective user level.
   - **Site-specific**: Only applies when `siteConfig.accessControl.enabled` is true.

3. **Salesforce Access Sync (`web/src/utils/server/salesforceAccessSync.ts`):**
   - **Manual sync**: `/api/admin/syncUserAccess` refreshes one user's Salesforce-derived access.
   - **Stale-on-access sync**: `/api/salesforce/verifyAccess` refreshes the current user when the last verification is
     missing or older than three days.
   - **Webhook configuration**: `SALESFORCE_ACCESS_LOOKUP_WEBHOOK_URL`, `SALESFORCE_API_KEY`, and
     `SALESFORCE_API_FIELD_NAME`.
   - **Placeholder safety**: Placeholder external IDs such as `NA` or `not_found` are treated as no match.

4. **Migration Support (`bin/tag_access_level_vectors.py`):**
   - **Bulk tagging**: Retroactively tags existing vectors with both `access_level` and `required_access_level`.
   - **Targeting options**: Matches vectors by vector ID prefix or title, source, filename, library, and author
     substrings.
   - **Operator safety**: Prints match counts, a sample vector, and a source breakdown before updating.
   - **Verification**: Re-fetches a sample vector to confirm both metadata fields.

**Filter Structure Example:**

```typescript
{
  $and: [
    { type: { $in: ["audio", "text"] } },
    { library: { $eq: "Treasures" } },
    {
      $or: [
        { required_access_level: { $exists: false } },
        { required_access_level: { $lte: 500 } },
      ],
    },
    { access_level: { $nin: ["minister", "lightbearer", "admin"] } },
  ];
}
```

**Security Considerations:**

- **Server-side enforcement**: Access control is applied in the vector database query.
- **No client-side filtering**: Restricted content should never be returned to the browser.
- **Source-of-truth metadata**: Access metadata is written during ingestion or controlled migration scripts.
- **Site isolation**: Each site can enable and define its own access hierarchy.

**Testing Coverage:**

- **Access utilities**: `web/__tests__/utils/server/accessLevelUtils.test.ts`
- **Retrieval filtering**: `web/__tests__/api/chat/v1/accessLevelFiltering.test.ts`
- **Ingestion metadata**: `data_ingestion/tests/test_ingest_db_text.py`

---

## 4. URL Navigation & Conversation Sharing

The system implements a sophisticated URL navigation pattern that separates conversation ownership from sharing
capabilities:

### URL Patterns

**Owner URLs (Full Conversation Access):**

- **`/chat/[convId]`** - Shows complete ongoing conversation for the owner. This page renders the home chat UI. Do not mask-replace `/` as `/chat/{id}`: `/_next/data/{build}/chat/{id}.json` 404s for getInitialProps-only dynamic pages (Vercel `x-matched-path: /_not-found`).
- **Behavior**: URL remains stable across follow-up messages within the same conversation
- **Access**: Requires authentication and UUID ownership verification
- **Features**: Full conversation history, ability to continue conversation, edit/delete capabilities

**Share URLs (Point-in-Time Sharing):**

- **`/share/[docId]`** - Shows conversation up to a specific message point
- **Behavior**: View-only access showing conversation history up to the shared message timestamp
- **Access**: No authentication required, works for anonymous users
- **Features**: Read-only conversation view, no continuation capability, social sharing optimized

**Legacy Redirects:**

- **`/answers/[answerId]`** - Automatically redirects to `/share/[answerId]` for backward compatibility

### Navigation Flow

1. **New Conversation**: User starts at `/` (home page)
2. **First Answer**: URL changes to `/chat/[convId]` via `window.history.pushState`
3. **Follow-up Messages**: URL remains stable at `/chat/[convId]`
4. **Sharing**: User can generate `/share/[docId]` links for any specific message point
5. **Cross-Device**: Conversation URLs work across devices for authenticated users

### Security & Access Control

**Owner Verification:**

- Server validates JWT token and UUID ownership before serving full conversations
- Non-owners are redirected to share view or denied access based on sharing settings

**Anonymous Sharing:**

- Share URLs work without authentication
- Server-side filtering ensures only content up to shared timestamp is visible
- No URL parameters to prevent tampering with conversation scope

**Privacy Controls:**

- Users can choose conversation privacy levels: public, private (saved), or temporary (not saved)
- Share links respect privacy settings and user permissions

---

## 5. Authentication Flows

- **Standard User Login:**
  1. User submits username/password to `POST /api/login`.
  2. Server validates credentials against Firestore (`users` collection).
  3. If valid, server generates a JWT containing user ID and potentially roles (`jwtUtils.ts`).
  4. JWT is set as an HttpOnly, Secure cookie in the response.
  5. Subsequent requests include this cookie.
- **API Request Verification:**
  1. Requests arrive at protected API endpoints (most endpoints).
  2. Next.js Middleware or API Route Middleware intercepts the request.
  3. Middleware extracts the JWT from the cookie.
  4. JWT signature and expiration are verified using the secret key.
  5. If valid, the request proceeds; otherwise, a 401/403 error is returned.
- **WordPress/Web Integration Token Flow:**
  1. The WordPress plugin calls `POST /api/get-token` with the plugin secret.
  2. The backend returns a short-lived JWT. The widget sends it as `Authorization: Bearer`.
  3. The first-party web app uses `GET /api/web-token` instead. That route also sets a signed
     `uuid` cookie (`HttpOnly; Secure; SameSite=None`) for no-login sites.
  4. The widget does not call `/api/web-token`. Chat issues that cookie on the chat response.
  5. Browsers that block third-party cookies send the signed `X-Visitor-Token` header instead.
- **Cron Job Authentication:**
  1. Scheduled jobs call specific endpoints (`/api/firestoreCron`, `/api/pruneRateLimits`,
     `/api/admin/digestSelfProvision`, `/api/admin/cleanupExpiredInvitations`).
  2. The request must include an `Authorization: Bearer <CRON_SECRET>` header.
  3. The endpoint validates the secret using `cronAuthUtils.ts`.
- **Admin Sudo Mode:**
  1. An admin user calls `POST /api/sudoCookie` (likely triggered from a specific admin UI).
  2. The endpoint verifies the user's JWT confirms they are an admin.
  3. If admin, a separate "sudo mode" cookie is set (`sudoCookieUtils.ts`).
  4. Certain operations might check for this cookie to allow privileged actions.

### Site-Specific Authentication Rules

### Critical Rule: No Sudo on Login-Required Sites

The authentication system behaves differently based on the site's `requireLogin` configuration:

- **Login-Required Sites** (`siteConfig.requireLogin === true`):
  - Examples: `ananda`, `jairam` sites
  - **Admin Authorization**: Always uses JWT `role` field (`admin` or `superuser`)
  - **No Sudo Cookie**: `sudoCookie` checks are completely bypassed
  - **Implementation**: All admin pages and API endpoints use `isAdminPageAllowed()` and role-based checks
  - **Client Components**: Avoid `SudoContext` - derive admin capability from JWT role

- **No-Login Sites** (`siteConfig.requireLogin === false`):
  - Examples: `ananda-public`, `crystal` sites
  - **Admin Authorization**: Uses `sudoCookie` (legacy bless flow)
  - **No JWT Roles**: No user authentication system, so role checks are not applicable
  - **Implementation**: Admin access gated by `getSudoCookie()` validation

**Enforcement Pattern:**

```typescript
// Correct pattern for admin gating
if (siteConfig?.requireLogin) {
  // Use JWT role-based authorization
  const allowed = await isAdminPageAllowed(req, res, siteConfig);
} else {
  // Use sudo cookie for no-login sites
  const sudo = getSudoCookie(req, res);
  const allowed = !!sudo.sudoCookieValue;
}
```

---

## 5. Server-Side Logic

- **Chat Response Generation (`makechain.ts`, `app/api/chat/v1/route.ts`):**
  - Core RAG pipeline implementation using LangChain.
  - Selects appropriate prompt based on namespace (`site-config/prompts/`).
  - Initializes Pinecone vector store connection for the relevant namespace.
  - Uses `ConversationalRetrievalQAChain` which:
    1. Optionally rephrases the question based on history. Non-English questions are restated in
       English for library search and location checks (`englishRetrievalQuery.ts`). Geo intent runs
       on that English restatement first. If the original has non-Latin letters (Devanagari Hindi
       nearest-center questions), the original is also checked so Hindi embedding seeds still bind
       geo tools. Latin-script restatements (Italian "il") stay English-only. The answer prompt
       keeps the original utterance so the model can reply in the user language.
    2. Quote-role (`quotedSpanEmbedding.ts`) is shared by embedding, condense skip, retrieval tools,
       and exact-quote miss wording. A recognized catalog title plus a topic embeds the original
       question. A genuine quoted passage embeds that passage. Length alone is not a passage signal.
       Catalog matching is exact prefix only. The same decision is appended to Active Filters so
       static miss rules cannot treat a quoted title or uncertain text as an exact-passage miss.
       Site/library brand names such as "Ananda Libraries" are not quoted spans, authors, or title scopes.
       Title-scope Pinecone filters stay user-selected; quote-role never applies them automatically.
    3. Performs similarity search in Pinecone to find relevant document chunks.
    4. Injects retrieved context and chat history into the LLM prompt.
    5. Calls the LLM (e.g., OpenAI) to generate an answer.
    6. Streams the answer back to the client.
  - Handles source document formatting and logging.
- **Retrieval tool callbacks (`tools/retrievalTools.ts`, gated by `enableRetrievalTools`):**
  - When enabled (currently `ananda` / Luca and `jairam`) and the answer model is not Anthropic, the answer model is
    bound with two tools: `get_adjacent_chunks` and `search_more_sources`.
  - Common case: model answers from the initial RAG context with no extra latency.
  - If the model calls a retrieval tool, the server emits SSE `status: "retrieving_more_sources"` (client shows
    "Gathering additional sources..."), executes the tool, re-emits `sourceDocs`, and re-invokes the model with
    merged sources in the normal RAG context position (prompt placeholders filled) plus `ToolMessage` payloads.
    A second tool round is allowed only when the previous round returned no docs (max 2 rounds, ~8 added sources).
    If the model sets `complete_list` on `search_more_sources`, the server may allow one extra round and a larger
    added-source budget. Use this flag only when the user asks for a complete list of items. The extra round can
    fetch a full-list source, such as a table of contents, an index, or an overview. The flag cannot exceed the
    existing round cap. After usable docs arrive on a normal query, tools are unbound so the model must answer
    rather than narrate further searching. Plain-text search narration (including glued Grok lines such as
    "FetchingmoreoftheBrindabanaccount…" and adjacent-fetch lines like "Pulling nearby ceremony text…") is discarded
    and recovered with an answer-only turn even when no tool_call was emitted. A TypeScript or JavaScript call of
    `search_more_sources` or `get_adjacent_chunks`, a fenced or raw tool payload (including argument-only JSON), a
    markdown fence that names either tool, or a `<function_call>` / `<parameter>` tag that names either tool is also
    incomplete. Prose that names a tool, including inline backticks, is not incomplete for that reason. The
    answer-only recovery buffers tokens so a leaked tool call never reaches the client. If the follow-up or recovery
    is still incomplete, or if the fetch fails or the round limit is hit, the server sends a plain user-facing note
    instead of leaving the tool call or "fetching more" line as the answer. Tool-call extraction also reads streamed
    `tool_call_chunks`, OpenAI-style `additional_kwargs.tool_calls`, and leaked `search_more_sources` JSON.
  - `get_adjacent_chunks` lists sibling vector IDs by shared prefix
    (`type||library||loc||title||author||`) then `fetch`es neighbors by exact ID; only accepts `sourceId`s already
    in context and re-checks access metadata.
  - `search_more_sources` reuses the request Pinecone filter / `minRetrievalScore` path and dedupes against known
    source IDs. `minRetrievalScore` is skipped only when that live filter has a positive title `$eq` or `$in`
    at the top level or inside `$and`. A title clause only inside `$or` keeps the floor. A title-scope
    display label without a title clause (for example a catalog load failure) keeps the corpus floor. Deictic
    questions ("In this source...") can score below the floor even when the top chunk is the right chapter.
  - Geo tools and retrieval tools may both be bound; Anthropic A/B holdout arms skip retrieval tools (same
    streaming/tool constraints as geo).
  - Drafting and translation requests (`isDraftingOrTranslationQuery` in `draftingIntentDetector.ts`) still
    retrieve. They skip the named-author hard filter, the geo path, and the empty-retrieval lecture.
    Teaching questions keep normal retrieval, including catalog lookups such as "Is there an Italian
    translation of Autobiography of a Yogi?"
- **Data Ingestion (`data_ingestion/`):**
  - A collection of Python scripts responsible for populating the Pinecone vector database.
  - `transcribe_and_ingest_media.py`: Main script orchestrating the process for various media types.
  - **Steps:**
    1. **Source Acquisition:** Fetches files from local paths, S3, or downloads from URLs.
    2. **Preprocessing:** Extracts text from PDFs using pdfplumber, transcribes audio/video.
    3. **Chunking:** Uses spaCy for semantic paragraph-based chunking with dynamic sizing (225-450 word target range)
       which significantly outperforms fixed-size chunking. Adaptive token sizes based on content length with smart
       merging to achieve optimal word counts. Includes fallback to sentence-based chunking for texts without
       paragraphs.
    4. **Metadata Extraction:** Gathers relevant metadata (source, author, title, etc.).
    5. **Embedding:** Generates vector embeddings for text chunks.
    6. **Upserting:** Uploads vectors and associated metadata to the correct Pinecone namespace using document-level
       hashing for efficient bulk operations.
  - **PDF Processing:** Converted from TypeScript (`pdf_to_vector_db.ts`) to Python (`pdf_to_vector_db.py`) with
    improved full-document processing instead of page-by-page to preserve context across page boundaries.
  - **Document Hashing:** Implements centralized document-level hashing (`data_ingestion/utils/document_hash.py`) where
    all chunks from the same document share the same hash, enabling easy bulk operations and deduplication.
  - Uses helper scripts for specific tasks (`youtube_utils.py`, `s3_utils.py`, `pinecone_utils.py`).
  - Manages tasks potentially via a queue (`IngestQueue.py`, `manage_queue.py`).
- **Related Questions Generation:**
  - Takes the user's query and potentially the conversation context.
  - Sends a request to an LLM to generate relevant follow-up questions.
  - Caches results (Firestore/Redis) to reduce LLM calls.
- **Voting:**
  - API endpoints receive vote requests with message/answer IDs.
  - Use Firestore transactions or atomic increments to update vote counts.
  - Record individual votes in separate collections to prevent duplicate actions.
- **Rate Limiting:**
  - Implemented as API middleware (`genericRateLimiter.ts`).
  - Uses Firestore to store counters. The document ID is `{ip}_{name}` in the `{dev|prod}_rateLimits` collection.
  - For each request, the limiter increases the counter and checks the limit.
  - If the count is above the limit, the API returns HTTP 429 Too Many Requests.
  - The `/api/pruneRateLimits` cron job deletes old Firestore rate-limit documents.
  - The chat query limit is `queriesPerUserPerDay` in production. In local development the default limit is that value
    times 10.
  - Local development can set `QUERY_RATE_LIMIT_DEV_MAX` to a positive integer to replace the times-10 default. The
    process ignores this variable in production, in test, and on Vercel.
- **Email System (`outbound.ts`, `userInviteUtils.ts`, `emailTemplates.ts`):**
  - **AWS SES Integration:** All web SES sends go through `outbound.ts`. A Preview with no
    `OUTBOUND_SINK_EMAIL` returns success, but sends no mail.
  - **Activation Emails:** `sendActivationEmail()` sends branded activation links with 14-day expiry.
  - **Welcome Emails:** `sendWelcomeEmail()` automatically sent when users complete profile activation, includes
    site-specific branding and prominent button to access chatbot homepage.
  - **Email Templates:** `generateEmailContent()` creates both HTML and plain text versions with responsive design, site
    logos, and proper action buttons.
  - **Domain Detection:** Automatically uses request domain for email links (supports localhost, production, and Vercel
    preview deployments).
  - **Error Handling:** Email failures are logged but don't block user operations (e.g., profile updates continue even
    if welcome email fails).
- **Configuration Management:**
  - Server loads configuration details from `site-config/config.json`.
  - Prompts specific to different namespaces/personas are loaded from JSON files within `site-config/prompts/`.

### Semantic Location Intent Detection

The system implements an advanced semantic-based location intent detection system that achieves 96.6% accuracy with full
multilingual support. This replaces traditional keyword-based approaches with contrastive learning using OpenAI
embeddings.

**Architecture Components:**

- **Seed Data Management (`web/site-config/location-intent/`):**
  - Site-specific seed files containing positive and negative location intent examples
  - `{site}-seeds.json` format with curated multilingual examples
  - Currently implemented for `ananda-public` with 68 positive and 28 negative seeds
  - **Data Sharing:** The `ananda` site uses the same location intent data as `ananda-public` by copying the embeddings
    file
  - Human-editable JSON files for easy maintenance and updates

- **Embedding Generation (`web/scripts/generate-location-intent-embeddings.ts`):**
  - One-time script to generate semantic embeddings from seed data
  - Uses configurable OpenAI embedding model (currently `text-embedding-3-large` with 3072 dimensions)
  - Batch processing with rate limiting for efficient API usage
  - Outputs embeddings to `web/private/location-intent/{site}-embeddings.json`
  - Includes metadata: model, timestamp, counts, and dimensions

- **Runtime Detection Module (`web/src/utils/server/locationIntentDetector.ts`):**
  - Loads site-specific embeddings into memory cache on initialization
  - Keyword fast path matches English location phrases (`near me`, `nearest`,
    `where is`, `center in`, …) and the three-letter codes `usa` and `uae`.
    Two-letter ISO country codes are not keywords; they collide with function words
    in other languages (Italian `il`/`se`, German `de`, Spanish `es`) and skip library
    search. There is no Spanish or French keyword list. Named-place questions in
    those languages use the embedding path until a separate classifier PR.
  - Country-only nearest/closest returns a directory sample.
    Cap the sample at 8 rows. If the named country has 0 domestic rows, include up to
    8 foreign rows. If the named country has domestic rows, include up to 5 foreign
    rows, then fill remaining slots with domestic rows. Pick foreign rows by distance
    to the country geocode rectangle (`bounds`, else `viewport`). Keep a foreign row
    only if that distance is at most 500 miles (about 800 km). Drop farther foreign
    rows. If fewer rows qualify, return fewer rows. If none qualify, return 0 rows.
    Keep directory order. Do not show miles on country-only results. Do not call them
    nearest. If the named country has 0 domestic rows, the tool may say that no center
    is listed in that country. If it has domestic rows, omit that sentence. A
    geocoding failure or invalid country box uses its own copy and does not say
    that no center is listed. Explicit English "only in" stays country-filtered
    only when `getCanonicalCountryLabel` finds a country in that phrase or in
    `userProvidedLocation`. A non-country phrase such as "evenings" uses the
    normal path and does not geocode.
    There is no hardcoded country-to-country map.
  - Implements contrastive scoring algorithm:
    - Positive similarity threshold: >= 0.37
    - Contrastive threshold: positive similarity must exceed negative by >= 0.05
  - Average latency: ~250ms per query (includes OpenAI API call for query embedding)
  - Graceful fallback if embeddings unavailable

**Integration with RAG Pipeline:**

- **Initialization:** `initializeLocationIntentDetector(siteId)` called during chain setup
- **Detection:** `hasLocationIntentAsync(query)` replaces regex-based detection
- **Drafting suppression:** Write, rewrite, and translate requests return false so the geo path does not bind.
  Catalog lookups and ordinary teaching questions are not drafting.
- **Tool Binding:** Geo-awareness tools conditionally bound to OpenAI model based on semantic detection
- **Multilingual Support:** Works across English, Spanish, German, French, Italian, Portuguese, and Hindi

**Performance Characteristics:**

- **Accuracy:** 96.6% on multilingual test dataset
- **Latency:** ~250ms average (includes OpenAI embedding generation)
- **Scalability:** Site-specific configuration without code changes
- **Reliability:** Contrastive learning prevents false positives on meditation content queries

**File Structure:**

```text
web/
├── site-config/location-intent/
│   └── ananda-public-seeds.json          # Human-editable seed phrases
├── private/location-intent/
│   └── ananda-public-embeddings.json     # Generated embeddings (8MB)
│   └── ananda-embeddings.json            # Shared embeddings (copy of ananda-public)
├── scripts/
│   └── generate-location-intent-embeddings.ts  # Embedding generation script
└── src/utils/server/
    └── locationIntentDetector.ts         # Runtime detection module
```

**Maintenance Workflow:**

1. **Seed Updates:** Edit `{site}-seeds.json` files to add/modify examples
2. **Regeneration:** Run `npm run build:location-intent -- --site {site}` to update embeddings
3. **Data Sharing:** For sites sharing embeddings (like `ananda` using `ananda-public` data), copy the generated
   embeddings file manually
4. **Deployment:** Embeddings are committed to version control and deployed with the application
5. **Monitoring:** Detection accuracy can be monitored through chat logs and user feedback

---

## 5. Utility Scripts & Cron Jobs

The `bin/` directory and parts of `data_ingestion/audio_video/` contain various Python utility scripts for maintenance,
data processing, and analysis.

- **`bin/count_hallucinated_urls.py`**
  - **Purpose:** Analyzes Firestore `chatLogs` (effectively "Answers" based on environment) to identify and count URLs
    present in answer fields that return errors or non-2xx HTTP status codes (e.g., 404 Not Found).
  - **Functionality:**
    - Connects to Firestore.
    - Queries chat logs within specified time intervals.
    - Extracts all URLs from the 'answer' field of each log.
    - Performs HTTP HEAD requests to each unique URL to check its status.
    - Reports counts of invalid/broken URLs, categorized by time interval.
  - **Usage:** Typically run manually or as a scheduled task to monitor the health of URLs provided in chatbot answers.
    `python bin/count_hallucinated_urls.py --site <site_id> -e <environment> --interval <days> [--num-intervals <count>]`
