# Support Ticket Assistant

Multi-tenant, retrieval-grounded customer support assistant.

| Folder | Contents |
|---|---|
| [backend/](backend/) | Node + Express + TypeScript + Prisma + Postgres/pgvector API: tenants, ingestion, hybrid retrieval, guarded chat, conversations |
| [frontend/](frontend/) | Next.js admin panel: create tenants, upload documents, test retrieval, chat playground with an inspector |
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

Open http://localhost:3000, create a tenant, upload a document, and try the Playground.

## Keys

| Needed for | Setting in `backend/.env` |
|---|---|
| Answers and guardrails (without it every chat escalates to a human) | `ANTHROPIC_API_KEY` |
| Real retrieval quality | `EMBEDDING_PROVIDER=gemini` + `GEMINI_API_KEY` (or `voyage` / `openai`) |
| Nothing: offline development | `EMBEDDING_PROVIDER=local` (word matching only; lower the coverage threshold to about 0.1) |

Ports: backend 4000, panel 3000.
