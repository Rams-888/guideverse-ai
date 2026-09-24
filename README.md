# GuideVerse AI — Starter Scaffold (Step 1 of 4)

This is the shared-foundations scaffold: a monorepo with a backend, an SDK
stub, and a widget stub, all wired together through one working (if very
dumb) end-to-end loop. Nothing here is "done" — the goal is just to prove
the plumbing works before Module A and Module B build in parallel on top
of it.

## What's in here

```
guideverse-ai/
  backend/     Express + Postgres API — the shared contract
  sdk/         Module A: the embeddable capture SDK
  widget/      Module B: the chat widget shell
  docker-compose.yml   Local Postgres + pgvector
```

## 1. Run the database

```bash
docker compose up -d
```

This starts Postgres with the `pgvector` extension and creates the
`pages` and `change_requests` tables from `backend/db/init.sql`.

## 2. Install and run the backend

```bash
npm install
npm run dev:backend
```

Check it's alive:

```bash
curl http://localhost:4000/health
# {"ok":true,"service":"guideverse-backend"}
```

## 3. Point the SDK at your existing app

In your real app (the one you said you already have), add the SDK:

```ts
import { initGuideVerse } from "@guideverse/sdk";

initGuideVerse({ apiUrl: "http://localhost:4000" });
```

For now, since the SDK isn't published to npm yet, just copy
`sdk/src/index.ts` into your app or `npm link` the workspace package.
Load your app, navigate to a page, and confirm it shows up:

```bash
curl http://localhost:4000/api/pages?q=
```

If you see your page's route and title come back, the loop works.

## 4. Try the widget

`widget/src/index.tsx` exports `<GuideVerseWidget apiUrl="http://localhost:4000" />`.
Drop it into any React app (your test app, or a throwaway Vite app) and
type a word from one of your captured page titles — it should show up in
the results list. This confirms Module B can read what Module A wrote.

## What's deliberately NOT built yet

- **Actions detection** in the SDK (buttons/links) — still an empty array
- **Build-time mapper** — SDK only captures pages a user actually visits;
  the mapper (which reads your route config directly) comes in Phase 3
- **Embeddings / vector search** — `/api/pages` does a keyword `ILIKE`
  search today; swap for `ORDER BY embedding <-> $1` once you're
  generating embeddings on ingest
- **Reasoning core** — the widget hits the raw page-search endpoint, not
  an LLM. That's Phase 2.
- **Voice, Report, Log request** — Phase 3–4

## Next step

Once both of you can run this locally and see your real app's pages
flow through to the widget, you're ready to split:

- **Member 1** → open `backend/db/init.sql` and `sdk/src/index.ts`,
  start on action-detection and the build-time mapper
- **Member 2** → open `widget/src/index.tsx`, start swapping the
  keyword search for a real LLM call (pick an embedding model + add
  `pgvector` similarity search, then a basic RAG prompt)

Come back for Phase 2 steps (embeddings + the first real reasoning-core
call) once this is running.
