# Support Ticket Assistant

Multi-tenant, retrieval-grounded customer support assistant (Node, Express, TypeScript, Prisma, Postgres + pgvector).

## Quick start

```bash
cp .env.example .env
npm install
npm run db:up          # Postgres + pgvector on network `support_assistant_net`, host port 5433
npx prisma migrate deploy
npx prisma generate
npm run dev            # http://localhost:4000
npm test
```

## Layout

```
src/
  api/          app, routes (health, admin, v1), middleware (auth, errors)
  config/       validated env
  db/           prisma client, withTenant() tenant context
  tenants/      config schema + tenant service (config versions, API keys)
  lib/          logger, errors, crypto
prisma/         schema + migrations (hand-edited: extensions, HNSW/GIN indexes, RLS)
docker/         DB init (non-superuser app role)
tests/          tenant isolation tests
```

## Tenant isolation

- Every tenant-owned table has a `tenant_id` and a Row-Level Security policy.
- The app connects as `app_rw` (non-superuser, so RLS cannot be bypassed). Migrations use the superuser `DIRECT_URL`.
- All tenant data access goes through `withTenant(tenantId, tx => ...)`, which sets a transaction-local `app.tenant_id`. With no context set, queries return no rows.

## Accounts and access

Three roles, one tenant per user:

| Role | Scope |
|---|---|
| `super_admin` | the platform operator: creates, suspends and deletes tenants, opens any tenant, manages all users, reads the audit log |
| `tenant_admin` | one tenant: configuration, widget, API keys, knowledge base, playground, conversations, invites their own team |
| `agent` | one tenant: only conversations that need a person (escalated or closed): read, reply, hand back to the assistant, close |

- Sign in with `POST /auth/login`; send the returned token as `Authorization: Bearer <token>` to `/admin/*`. Sessions are opaque and stored hashed (revocable at once: logout, disabled user, suspended tenant, password change). They end after 8 idle hours or 7 days.
- People are **invited by email** (`POST /admin/users` for a super admin, `POST /admin/tenants/:id/users` for a tenant admin) and set their own password from a single-use link. If SMTP is not configured the response carries the link instead.
- Another tenant's id answers 404, not 403. Row-Level Security underneath is unchanged.
- First super admin: `npm run auth:create-super-admin -- you@company.com "Your Name"` (prints the activation link when email is not configured).
- **Rate limits** (all return 429 with `Retry-After`): sign-in routes per IP; every `/admin` call per IP (before the session is looked up) and per user; playground chat, KB search and uploads per user on a smaller shared budget, because they cost model and embedding calls; the widget API per IP and per API key. IPv6 clients are grouped by /64. Values are `RATE_LIMIT_*` in `.env.example`.
- **Which IP is counted:** the panel's server makes the admin calls, so it passes the visitor's address in `x-client-ip` together with `x-panel-secret` (`PANEL_PROXY_SECRET`, same value on both sides). A request without the right secret has its `x-client-ip` ignored, so it cannot dodge or pin a limit. Without the secret every panel user shares the panel server's address. Widget traffic uses the connection address, honouring `TRUST_PROXY_HOPS`.
- `ADMIN_API_KEY` and the shared panel password are gone. Widget traffic (`/v1/*`) still uses per-tenant API keys.

## Usage, cost and budgets

- **Every paid call is recorded** in `llm_usage` (tenant, conversation, purpose, model, input/output tokens, cost). The pipeline needs no changes to be counted: LLM clients are wrapped by `captureUsage` (`src/usage/collector.ts`) and a chat turn writes what it spent even if it fails part-way. Embeddings are counted too (query and document indexing), as estimates, because providers do not report tokens. No message text is stored.
- **Cost is stored in micro-dollars** (1,000,000 = $1), worked out when the call happens from `src/usage/pricing.ts`, so a later price change never rewrites history. Update that file when Anthropic changes prices; a model with no row is charged the generation model rate and flagged as an estimate.
- **Playground chats** are real spend but not customer traffic: they are marked `is_test`, excluded from customer message counts, shown on their own line, and counted toward the budget.
- **Budgets** (`PUT /admin/tenants/:id/budget`, super admin only): a monthly USD limit per tenant, calendar month in UTC, with a warning threshold (default 80%). Running spend lives in `tenant_spend_monthly`, updated atomically with each call, so the check before every message is one row read. At the limit the assistant pauses: no model is called, the chat is handed to the tenant's team (reason `budget_exhausted`) using their own fallback message. The turn that crosses the line completes, so a tenant can overshoot by one in-flight conversation. Raising or removing the limit lifts the pause at once.
- **Alerts** go out once per month per threshold (80%, then 100%): the operator gets real amounts, the tenant's escalation addresses get percentages only.
- **Who sees what:** `GET /admin/tenants/:id/usage?range=14d|30d|month`. Tenant admins get messages, tokens and "% of budget used", never dollar amounts, the budget figure or per-model prices; agents get nothing; super admins get everything. `GET /admin/usage-overview` (super admin) lists every tenant's spend against its limit. `GET /admin/tenants/:id/models` lists the models in use (chosen by the platform: `GENERATION_MODEL`, `CLASSIFIER_MODEL`, the embedding provider), read-only.

## API (current)

| Route | Auth | Purpose |
|---|---|---|
| `GET /healthz`, `/readyz` | none | liveness / DB readiness |
| `POST /admin/tenants` | session | create tenant + config v1 |
| `GET /admin/tenants`, `/:id` | session | list / read |
| `DELETE /admin/tenants/:id` | session | permanently delete the tenant and all its data; body `{"confirm": "<slug>"}` -> 204 |
| `GET/PUT /admin/tenants/:id/config` | session | current config / new version |
| `GET /admin/tenants/:id/config/versions` | session | history |
| `POST/DELETE /admin/tenants/:id/api-keys` | session | issue (shown once) / revoke |
| `GET /v1/whoami` | `x-api-key` | verify a tenant key |
| `POST /admin/tenants/:id/kb/documents` | session | upload `.md/.docx/.pdf` (multipart field `files`) → 202 + job ids |
| `POST /admin/tenants/:id/kb/preview` | session | parse + chunk one file without storing (tune before ingesting) |
| `GET /admin/tenants/:id/kb/jobs[/:jobId]` | session | ingestion status, stats, warnings, errors |
| `GET /admin/tenants/:id/kb/documents[/:docId/chunks]` | session | documents and their chunks |
| `DELETE /admin/tenants/:id/kb/documents/:docId` | session | remove a document and its chunks |
| `POST /v1/chat` | `x-api-key` | customer chat: `{message, conversation_id?, user_id?}` -> `{conversation_id, action, reply, citations, escalated}` |
| `POST /v1/conversations/:id/contact` | `x-api-key` | after a hand-off the visitor leaves `{email, name?, user_id}` so the client's team can reply |
| `GET /v1/conversations/:id?user_id=` | `x-api-key` | the customer's own transcript (no triage, drafts or guardrail data) |
| `GET /admin/tenants/:id/conversations[?status=]` | session | list conversations with hand-off notes |
| `GET /admin/tenants/:id/conversations/:convId` | session | full detail: guardrails, retrieval and held-back drafts per message |
| `POST .../conversations/:convId/agent-reply` | session | a human agent replies in the thread |
| `POST .../conversations/:convId/resend-handoff` | session | send the hand-off email to the client again |
| `PATCH .../conversations/:convId` | session | `active` returns it to the assistant, `closed` ends it |
| `POST /admin/tenants/:id/chat` | session | same pipeline with triage, draft, guardrail results, retrieval and token usage; pass `conversation_id` to test multi-turn |
| `GET /admin/tenants/:id/gaps` | session | questions the KB could not answer, most frequent first (`PATCH .../gaps/:gapId` to resolve) |
| `POST /admin/tenants/:id/kb/search` | session | run retrieval (`hybrid`/`vector`/`keyword`) and inspect ranks, scores and coverage |

## Ingestion

`file -> parser -> Markdown -> structure-aware chunker -> embeddings -> atomic swap into kb_chunks`

- **Parsers** (`src/ingest/parsers`): all produce Markdown. DOCX via mammoth (tables rebuilt with row/col spans); PDF via pdfjs with layout heuristics (headings from font size, table detection, header/footer removal). Scanned PDFs are rejected (no OCR yet).
- **Chunker** (`src/ingest/chunker.ts`): ~400-token chunks split on headings, then paragraphs/sentences; tables and code are never cut mid-structure; big tables split by rows with the header repeated; ~60-token overlap only when prose is split; tiny subsections fold into their parent.
- **Embeddings** (`src/llm/embeddings`): `EMBEDDING_PROVIDER=voyage|openai|gemini|openai-compatible|local`. The vector column is 1024-dim: a 1024-dim model is used as is, a smaller one (nomic = 768) is zero-padded, a larger one is refused. `openai-compatible` talks to any `/v1/embeddings` server, e.g. the bundled Hugging Face Text Embeddings Inference container (`docker compose --profile embeddings up -d embeddings`, default `nomic-ai/nomic-embed-text-v1.5`; `BAAI/bge-m3` is the stronger drop-in). Models that need prefixes (nomic, e5) use `EMBEDDING_DOCUMENT_PREFIX` / `EMBEDDING_QUERY_PREFIX`. `local` is an offline lexical stand-in for dev/tests only. **Switching models means re-crawling / re-uploading every source**: chunks remember their model and search ignores the rest.
- **Re-sync**: content hash includes chunker version and embedding model, so unchanged files are skipped and tuning triggers re-ingest.

## Retrieval

`question -> embed (query mode) -> [vector top-20 || keyword top-20] -> RRF fusion -> top-K within token budget -> coverage gate`

- **Vector**: pgvector cosine over HNSW, restricted to the tenant and to chunks embedded with the *current* model. Iterative scan is enabled so small tenants still get full results from the shared index.
- **Keyword**: Postgres full-text, terms ORed (a natural-language question would match nothing if ANDed), ranked with `ts_rank_cd`.
- **Fusion**: Reciprocal Rank Fusion (`1/(60+rank)` summed over lists). Rank-based, so no score normalisation.
- **Brand-neutral keyword search** (`src/retrieval/queryShaping.ts`): in a tenant's own knowledge base almost every page repeats the company name, so a question that is mostly that name matches the wrong pages. The tenant's name is removed and the keyword search is run a second time; that list is fused in.
- **Company-facts pages**: questions about who founded/owns/runs the company, contact details or "about us" also search pages whose address contains `about`, `team`, `leadership`, `contact` and similar (`pathSearch`), as an extra fused list. Similarity is always measured against the customer's own question, so the coverage gate means the same thing for every list.
- **Latest / past N pages**: "the latest event", "the past 5 events" are chosen by publish date, not similarity (`src/retrieval/recency.ts`). A list question is answered from the database with no generation (`src/chat/catalogue.ts`).
- **Wider retry**: if the model says the sources do not answer, the search is repeated once with twice the passages and candidates, and the model answers only if that found chunks it had not seen (turn flag `retrieval_widened`).
- **Coverage gate**: uses the raw cosine similarity of the best returned chunk against the tenant's `coverageThreshold`. It never uses the fused score, which is only relative.
- **Calibrate the threshold per embedding model.** Similarity scales differ between models; the default 0.35 is a placeholder. Run the eval harness after changing models.

### Eval harness

```bash
npm run eval -- --tenant <slug|id> --file evals/poc.example.json [--k 5] [--verbose]
```

Reports recall@k and MRR for vector, keyword and hybrid, plus the similarity distributions of answerable vs unanswerable questions and a suggested coverage threshold. Dataset format: see `evals/poc.example.json` (`expect` matches on document / heading / text; `answerable: false` marks questions the KB cannot answer).

## Chat pipeline

```
message -> sanitise + injection flags -> [ classify (Haiku) || retrieve ] -> decision 1
        -> coverage gate -> generate (Sonnet, structured JSON, cited) -> output checks (+1 retry)
        -> grounding judge (Haiku) -> confidence gate -> answer | clarify | escalate
```

- **Models** are set in `.env` (`CLASSIFIER_MODEL`, `GENERATION_MODEL`, `GENERATION_EFFORT`); needs `ANTHROPIC_API_KEY`. Without it the pipeline escalates every message to a human instead of erroring.
- **Actions**: `answer`, `clarify` (one follow-up question), `escalate` (customer gets the tenant fallback; the agent gets triage, the held-back draft and the reasons), `decline` (off-topic / abuse / injection), `smalltalk`, `rejected` (empty or too long).
- **Output guardrails** (deterministic): every citation must name a provided source and its quote must appear verbatim in that source; no internal markup, secrets, or verbatim tenant instructions. Then an LLM grounding judge checks every claim against the cited text. Anything unverified is never sent.
- **Always-escalate topics**: four built-in safety topics (security incident, legal, account takeover, data loss) plus the tenant's own list. A tenant can add topics but never remove the built-in ones.
- **Untrusted input**: customer text and KB text are wrapped in delimiters, stripped of look-alike delimiters, and the prompt states they are data. Prompts contain no secrets.
- **Links**: the app, not the model, attaches page links under an answer (sources, then related pages), and appends a fixed "read more on the page linked below" line after the answer is verified (the grounding judge never sees it). Link requests ("send me the link") reuse the previous answer's links with no model call. Addresses always come from the database.
- **Conversation focus** (`src/chat/focus.ts`): the pages just discussed are passed as `<currently_discussing>` so "that event" resolves; when the model asks a needless clarifying question and one page clearly matches, it answers once over that page. Two clarifying questions in a row hand off to a person.
- **Scope**: each tenant has a `businessDescription` (Settings) and optional widget suggested questions. The classifier knows the assistant already speaks for the company, and a strong retrieval match can overrule an "out of scope" verdict (never for abuse or injection).
- **Truncation**: a draft that stops mid-sentence is retried once, then trimmed to the last finished sentence; the stop reason of every model call is logged and shown in the Playground inspector.
- KB gaps are logged (PII masked) whenever the KB cannot answer.
- Tests run the whole pipeline with a scripted fake LLM (`tests/helpers/fakeLlm.ts`).

## Conversations and memory

- **Start/continue**: omit `conversation_id` to start; send it back on every later message. If `user_id` was given at the start, it must be presented again: a wrong id, a wrong tenant and an unknown id all return the same 404.
- **Follow-ups**: when there is history, a small model rewrites the message into a standalone search query ("what about digital goods?" -> "refund policy for digital goods"). Retrieval, KB-gap logging and coverage use that query. If the rewrite fails the original message is used. Rewrite runs in parallel with the classifier, which also sees recent turns.
- **Memory**: the last 12 turns are sent verbatim. When they overflow, the oldest are folded into a rolling summary (about 150 words), keeping the last 6. History and summary are context only: the generator is told facts must come from freshly retrieved sources, never from earlier turns.
- **Hand-off**: an escalation sets the conversation to `escalated` and stores a hand-off note for the agent (a model-written summary for multi-turn conversations, the triage summary otherwise). While escalated the assistant does not answer; customer messages are recorded and acknowledged. An agent replies via `agent-reply`, then `PATCH status=active` to give the conversation back.
- Closed conversations return 409. Empty or oversized first messages create nothing.
- Retention, concurrent messages in one conversation, and cross-session customer memory are not handled yet.

## Hand-off by email

Website visitors are anonymous and the client's team never logs in here, so a hand-off is an email to the client.

1. The assistant escalates. In the same transaction the conversation becomes `escalated` and a row is written to `notification_outbox`.
2. The visitor is asked for an email (the widget shows a form; API users get `needs_contact: true` and can post to `/v1/conversations/:id/contact` or type the address into the chat). The email is validated, limited to 3 changes per conversation, and never returned to browsers.
3. **One email, with the visitor's address.** The hand-off email is held until the visitor gives their address, then a worker sends it to the client's team (`escalationEmails` in the tenant settings): reason, summary, transcript, a suggested reply, and the visitor's address as `Reply-To`. The team replies from their own inbox and carries on there; those replies are not seen by this system. If the address was already in the message that triggered the hand-off, it goes out immediately. If the visitor never leaves one, it is sent anyway after `CONTACT_WAIT_MINUTES` (default 10), marked "no email left", and an address given later triggers one short "contact received" email. Anything the visitor writes while the email is held is included in it.
4. If the visitor keeps writing after the email went out, the team gets one follow-up email per `FOLLOWUP_EMAIL_MINUTES`, carrying everything new.
5. Failed sends are retried (1, 5, 15, 60 minutes, 5 attempts); a missing recipient list or missing SMTP credentials fails at once. Failures show on the conversation in the panel, and "Resend email" sends it again once fixed.
6. Escalated conversations idle for `ESCALATION_AUTOCLOSE_DAYS` (default 7) are closed automatically. Sending an email does not count as activity.

Setup for Gmail: turn on 2-Step Verification, create an App Password at https://myaccount.google.com/apppasswords, then set `SMTP_USER` (the Gmail address) and `SMTP_PASS` (the app password) in `.env`. Gmail sends as `SMTP_USER` whatever `MAIL_FROM` says, and limits how many messages an account can send per day, so move to a transactional provider (only the `SMTP_*` values change) before real volume.

Playground chats never email the client automatically, so testing cannot reach a real inbox. Use "Resend email" on a test conversation to try the real thing.

## Migrations: read this

`prisma migrate dev` cannot model the HNSW/GIN indexes or the generated `tsv` column and will try to DROP them. Always use `--create-only`, delete those statements from the generated SQL, then apply with `prisma migrate deploy`.

## Embedding the widget

One line before `</body>`; the Install card in the admin panel shows it with the tenant's key. Optional attributes on the same tag, for sites that already have something in that corner:

```html
<script src="https://api.example.com/widget.js" data-key="pk_..." async
        data-position="right"   <!-- left | right, overrides the saved setting -->
        data-offset-x="24"      <!-- pixels away from the side -->
        data-offset-y="90"      <!-- pixels above the bottom; the chat window moves with the button -->
        data-z-index="9999"></script>
```

From the page's own code: `SupportAssistant.setOffset(0, 80)` (for example while a cookie bar shows), `open()`, `close()`, `toggle()`, `destroy()`. The widget is built with `npm run widget:build` (run automatically by `npm run dev` and `npm run build`); `public/` is generated and not committed.

## Roadmap

1. Foundations (done): tenants, config, API keys, RLS
2. Ingestion (done): parse, chunk with overlap, embed, index
3. Hybrid retrieval, coverage gate, eval harness (done)
4. Generation, guardrails, escalation (done)
5. Conversation memory and query rewriting (done)
6. Hardening: reranker, streaming, test chat UI

## Widget logo storage (S3)

Uploaded widget logos live in S3-compatible object storage; the database keeps only the object key.

- **Local:** `docker compose up -d` starts MinIO (S3 API on :9000, console on http://localhost:9001, `minioadmin`/`minioadmin`) and creates the `support-assistant` bucket with `logos/` publicly readable. Copy the `S3_*` block from `.env.example` into `.env`.
- **Live AWS S3:** leave `S3_ENDPOINT` empty, set `S3_FORCE_PATH_STYLE=false`, `S3_REGION`, `S3_BUCKET`, the keys (or use an IAM role and omit them), and `S3_PUBLIC_URL` (the bucket or CloudFront URL). Make only `logos/*` publicly readable. No code change.
- Logos are PNG/JPG/WebP up to 200 KB; the type is checked from the file's bytes. SVG is refused on purpose.

## Tenant-supplied Anthropic keys

A workspace can add its own Anthropic key (Settings in the panel). Answers then run on it; without one the platform key is used.

- **Storage:** AES-256-GCM, bound to the tenant id, in `tenant_llm_keys`. The key is write-only: no route returns it, only `sk-ant-…last4` and a status. Master key: `SECRETS_ENCRYPTION_KEY` (local) or `SECRETS_KMS_KEY_ID` (live, AWS KMS data keys); rows sealed with the env key stay readable after switching to KMS while the env key is still set.
- **If the key fails** (rejected, or out of credit): it is marked invalid, the team is emailed once, and chats go to a person. The platform key is used only if the workspace turned on "use the platform key as a backup".
- **Usage:** every call is tagged `key_source` (`platform` | `own`). The monthly budget, alerts and platform spend count only `platform`; own-key usage is shown separately (estimated at list prices, billed to the tenant by Anthropic).
- Answers use `GENERATION_MODEL` (default `claude-sonnet-4-6`); safety checks use `CLASSIFIER_MODEL` (Haiku).

## Website knowledge base (sitemap crawl)

A tenant enters a sitemap address (Knowledge → Add a website), picks which sub-sitemaps and pages to include, and the
assistant builds its knowledge base from those pages. Each page becomes a document with its URL, kind (post, page,
case_studies, ...), and chunks, so answers can cite and link to the page.

```bash
npm run dev      # the API
npm run worker   # the crawler: a SEPARATE process; the crawl waits until it is running
```

- **The queue is the database** (`crawl_items`): stop and restart the worker at any time and it resumes. A run can be cancelled, and failed pages retried, from the panel.
- **Two loops in the worker:** fetch (polite: one request per second per site by default, robots.txt honoured, `noindex` pages skipped, thin pages under `CRAWL_MIN_WORDS` skipped) and embed (pooled batches). Fetching runs ahead of embedding because the embedding model is the slow part.
- **Change detection:** a page whose extracted text (and chunker version, embedding model) is unchanged is marked `unchanged` and never re-embedded.
- **Safety:** the server fetches addresses customers type, so the fetcher resolves DNS itself and connects only to public addresses (no localhost, private ranges, link-local or cloud-metadata), allows only ports 80/443, re-checks every redirect, caps size and time, and a sitemap may only list pages on its own site. `CRAWL_ALLOW_PRIVATE_HOSTS=true` lifts this for local development ONLY.
- **Time estimates** come from your measured indexing speed (`embedChunksPerSec` of previous runs), not a guess.
- **Logs:** `logs/timings.log` gets `crawl_run_created`, `crawl_item`, `crawl_embed_batch` and `crawl_run_done` lines (fetch/extract/embed milliseconds, chunks per second).

Not built yet: suggesting pages to read in chat answers, scheduled re-syncs, a headless-browser fallback for pages that need JavaScript.
