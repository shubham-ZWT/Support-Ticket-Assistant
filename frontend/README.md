# Support Assistant: admin panel

Next.js 16 (App Router) + TypeScript + Tailwind 4. Minimal neutral theme with one accent colour; light and dark follow the OS.

## Run

```bash
# 1. backend (see ../backend/README.md): database up, migrated, `npm run dev` on :4000
# 2. panel
cp .env.example .env.local     # BACKEND_URL only
npm install
npm run dev                    # http://localhost:3000
```

## What it does

| Tab | Purpose |
|---|---|
| **Tenants** (home) | List and create tenants (name, tone, instructions, escalation topics, thresholds) |
| **Knowledge base** | Drag-and-drop `.md` / `.docx` / `.pdf`; preview how a file will be chunked before ingesting; live ingestion status; document list with chunk viewer; retrieval tester (no AI key needed) |
| **Playground** | Chat as a customer. The inspector shows, per reply: outcome, confidence, triage and held-back draft, citations, the searched query (rewritten on follow-ups), coverage vs threshold, ranked chunks, guardrail results, tokens and timings. Includes one-click test scenarios, and agent reply / hand-back to exercise human handoff |
| **Conversations** | Agent view of every conversation: hand-off note, held-back drafts, reply, hand back, close |
| **KB gaps** | Questions the documents could not answer, most frequent first |
| **Settings** | Edit tone / instructions / thresholds (creates a new config version), create API keys for the customer chat endpoint, config history |

## How it talks to the backend

The browser only calls this app's own `/api/*`. `/api/admin/*` is a server-side proxy (`src/app/api/admin/[...path]/route.ts`) that forwards the signed-in user's session to the backend, which decides what that person may do. The session token lives in an HttpOnly cookie and never reaches page scripts; uploads are streamed through, not buffered.

## Access control

Accounts live in the backend (see `../backend/README.md`, "Accounts and access"): super admins run the platform, tenant admins run one workspace, agents answer handed-off conversations. People sign in with email and password and are invited by email.

- First super admin: `cd ../backend && npm run auth:create-super-admin -- you@company.com "Your Name"`, then open the printed link (or the emailed one).
- The menu, the pages and the redirects follow the person's role (`src/lib/sections.ts`, `RoleGuard` in `AppShell`), but that is convenience only: every rule is enforced by the backend.
- `src/proxy.ts` sends visitors with no session cookie to the sign-in page; state-changing requests from another origin are refused.
- Per-visitor rate limits: set the same `PANEL_PROXY_SECRET` here and in the backend, and `PANEL_PROXY_HOPS` to the number of reverse proxies in front of this app. The panel then forwards the visitor's address (counted from the end of `X-Forwarded-For`, never the first entry, which a browser can forge). With the defaults every user appears to come from this server.

## Code structure

- `src/services/`: one axios function per backend call, grouped by domain. Nothing else makes HTTP requests (`src/lib/http.ts` is the shared client and error normaliser).
- `src/queries/`: TanStack Query hooks over the services (queries, mutations, cache invalidation). Query keys are in `src/lib/queryKeys.ts`.
- `src/stores/`: zustand for client state only: who is signed in (`auth.store`), drawer and selected conversation (`ui.store`).

## Layout

```
src/app/                  pages (tenants list, login, tenants/[id]/{knowledge,playground,conversations,gaps,settings}) and API routes
src/components/           ui.tsx (design primitives), kb/, chat/, CreateTenantDialog, Header
src/lib/                  api client, types, formatting, server/auth
```

Change the whole look by editing the colour variables at the top of `src/app/globals.css`.
