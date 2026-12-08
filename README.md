# Support Ticket Assistant

Multi-tenant, retrieval-grounded customer support assistant.

| Folder | Contents |
|---|---|
| [backend/](backend/) | Node + Express + TypeScript + Prisma + Postgres/pgvector API: tenants, ingestion, hybrid retrieval, guarded chat, conversations |
| [frontend/](frontend/) | Next.js admin panel: create tenants, upload documents or crawl a website, test retrieval, chat playground with an inspector, widget appearance and install code |
| `backend/widget/` | The embeddable chat widget (a tiny loader plus a panel loaded on first click). Built into `backend/public/` by `npm run widget:build` |
| `Support Ticket Assistant Proof of Concept.docx` | Original POC proposal |

## Quick start

```bash
# terminal 1: backend on http://localhost:4000
cd backend
cp .env.example .env          # add ANTHROPIC_API_KEY and an embedding key (see below)
npm install
npm run db:up
npx prisma migrate deploy && npx prisma generate
npm run dev

# terminal 2: admin panel on http://localhost:3000
cd frontend
cp .env.example .env.local
npm install
npm run dev
```

Open http://localhost:3000, create a tenant, upload a document (or crawl a website from the Knowledge base page; run `npm run worker` in `backend/` for that), and try the Playground.

Tests: `cd backend && npm test`. They need the database from `npm run db:up`.

## Keys

| Needed for | Setting in `backend/.env` |
|---|---|
| Answers and guardrails (without it every chat escalates to a human) | `ANTHROPIC_API_KEY` |
| Real retrieval quality | `EMBEDDING_PROVIDER=gemini` + `GEMINI_API_KEY` (or `voyage` / `openai`) |
| Self-hosted embeddings, no per-token cost | `EMBEDDING_PROVIDER=openai-compatible` with the bundled container: `docker compose --profile embeddings up -d embeddings` (default model `nomic-ai/nomic-embed-text-v1.5`; settings and how to switch models are in `backend/.env.example`) |
| Nothing: offline development | `EMBEDDING_PROVIDER=local` (word matching only; lower the coverage threshold to about 0.1) |

Ports: backend 4000, panel 3000.

## Putting it on a server

- **Processes:** the API (`node dist/server.js`), the worker (`node dist/worker.js`, crawls and embeds), the admin panel (`next start`), Postgres 16 with the `pgvector` extension (0.8.0 or newer), and an embedding server if you self-host embeddings. Anthropic's API is called for answers, so no GPU is needed.
- **Existing Postgres:** create a separate database, run `CREATE EXTENSION vector` and `pgcrypto` in it, create the non-superuser `app_rw` role (see `backend/docker/postgres/init/01-roles.sql`), and use it in `DATABASE_URL`. `DIRECT_URL` (an owner role) is only for `prisma migrate deploy`. Never run the app as a superuser: it would bypass the row-level security that keeps tenants apart.
- **Behind a proxy:** set `TRUST_PROXY_HOPS`, `PANEL_PROXY_SECRET` and `PANEL_ALLOWED_ORIGINS` (see the two `.env.example` files), and `PUBLIC_BASE_URL`, `PANEL_URL` to the real addresses.
- **Production settings:** `NODE_ENV=production`, real S3 instead of MinIO, a `SECRETS_ENCRYPTION_KEY` you keep safe (losing it makes stored tenant keys unreadable), `CRAWL_ALLOW_PRIVATE_HOSTS=false`, and a pinned embeddings image tag instead of `cpu-latest`. Keep Postgres and the embedding server off the public internet.
- **Sizing:** about 4 vCPU and 8 GB RAM free is enough to start with everything on one machine. Embedding is the CPU-heavy part and mostly happens during crawls.

