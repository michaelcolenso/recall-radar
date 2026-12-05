# Recalled Rides

## MCP server

Recalled Rides exposes a public, read-only [Model Context Protocol](https://modelcontextprotocol.io/) server over Streamable HTTP at:

```text
https://recalledrides.com/mcp
```

It provides four tools backed by the same D1 recall database as the website:

- `search_vehicles` — find make/model/year combinations with recalls
- `list_models` — list recalled models for a manufacturer
- `get_vehicle_recalls` — retrieve plain-English recall details for one vehicle
- `get_recall_campaign` — retrieve an NHTSA campaign and its affected vehicles

For local development, run `npm run dev` and configure an MCP client to use
`http://localhost:8787/mcp`. The server is intentionally read-only and does not
expose ingestion, enrichment, alert, or other administrative operations.

Cloudflare-native vehicle recall search. Aggregates NHTSA safety recall data, enriches it with LLM plain-English summaries, and serves thousands of SEO-optimized pages from the edge.

**Stack**: Hono → D1 (SQLite) → Cache API → Workflows (ingestion + enrichment) → Agents SDK (admin orchestration)

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Create your local secrets
cp .dev.vars.example .dev.vars
# Edit .dev.vars and set ADMIN_TOKEN (generate with: openssl rand -hex 16)

# 3. Create D1 database (first time only)
npx wrangler d1 create recall-radar-db
# Copy the database_id into wrangler.jsonc → d1_databases[0].database_id

# 4. Apply database migrations
npm run db:generate
npm run db:migrate:local

# 5. Start dev server
npm run dev
```

Open `http://localhost:8787` and the admin dashboard at `http://localhost:8787/admin`.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Local dev server (Wrangler) |
| `npm run build:critical` | Extract inline `@critical` CSS into `src/templates/critical-css.ts` |
| `npm test` | Run the Node.js unit and integration test suite |
| `npm run typecheck` | TypeScript compilation check |
| `npm run build` | Build critical CSS and run `wrangler deploy --dry-run` |
| `npm run deploy` | Deploy Worker + Workflows + Agent |
| `npm run db:generate` | Generate Drizzle SQL migrations from schema |
| `npm run db:migrate:local` | Apply migrations to local D1 |
| `npm run db:migrate:remote` | Apply migrations to production D1 |
| `npm run db:studio` | Open Drizzle Studio (visual DB admin) |
| `npm run cf-typegen` | Regenerate Workers types from bindings |

## Architecture

```
NHTSA vPIC API ──→ IngestionWorkflow ──→ D1 (raw recall data)
                                              │
                                              ▼
                                    EnrichmentWorkflow ──→ Workers AI ──→ D1 (enriched text)
                                              │
D1 ──→ Hono routes ──→ HTML templates ──→ Cache API ──→ HTTP response
```

| Layer | Technology |
|-------|------------|
| HTTP framework | Hono v4 on Cloudflare Workers |
| Database | Cloudflare D1 (SQLite) + Drizzle ORM |
| Page cache | Cache API (`caches.default`, read-through, unmetered) |
| Ingestion | Cloudflare Workflows (durable, auto-retry) |
| Enrichment | Workers AI (`@cf/meta/llama-3.1-8b-instruct-fp8` with `@cf/meta/llama-3.2-3b-instruct` fallback) |
| Orchestration | Agents SDK (Durable Object + SQLite) |
| Styling | Custom CSS in `public/styles.css` (plus extracted inline critical CSS) |

## Key Files

| Path | Purpose |
|------|---------|
| `src/index.ts` | Worker entrypoint, route mounting, cron handler |
| `src/db/schema.ts` | Drizzle table definitions (14 tables) |
| `src/workflows/ingestion-workflow.ts` | NHTSA API → D1 pipeline |
| `src/workflows/enrichment-workflow.ts` | LLM enrichment pipeline |
| `src/workflows/alert-digest-workflow.ts` | Weekly safety recall alert digest emails |
| `src/agents/pipeline-agent.ts` | Admin DO: orchestration, run history, stats |
| `src/agents/recall-mcp.ts` | Read-only MCP server (`RecallMcp`) |
| `src/routes/pages.ts` | SSR public pages with Cache API caching |
| `src/routes/api.ts` | Public search/VIN/vehicle APIs and admin REST endpoints |
| `src/routes/seo.ts` | Sitemaps (sharded index), `robots.txt`, `opensearch.xml` |
| `src/templates/` | TypeScript HTML generators (no React) |

## Deployment

```bash
# 1. Verify everything compiles and passes tests
npm run typecheck
npm test
npm run build

# 2. Generate and apply database migrations
npm run db:generate
npm run db:migrate:remote

# 3. Set production secrets
npx wrangler secret put ADMIN_TOKEN

# 4. Deploy
npm run deploy
```

### Post-deploy verification

```bash
# Trigger a test ingestion (single make)
curl -X POST https://recalledrides.com/api/admin/ingest \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"mode": "single-make", "targetMake": "TOYOTA", "yearStart": 2023, "yearEnd": 2024}'

# Check status
curl https://recalledrides.com/api/admin/status \
  -H "Authorization: Bearer $ADMIN_TOKEN"

# Verify pages render
curl -s https://recalledrides.com/ | head -20
curl -s https://recalledrides.com/toyota | head -20
curl -s https://recalledrides.com/toyota/camry | head -20
curl -s https://recalledrides.com/toyota/camry/2023 | head -20

# After ingestion completes, trigger enrichment
curl -X POST https://recalledrides.com/api/admin/enrich \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"batchSize": 50}'

# Submit sitemap to Google
curl https://recalledrides.com/sitemap.xml
```

## Cron Schedule

Two scheduled triggers configured in `wrangler.jsonc`:
- **Daily (`0 2 * * *`, 02:00 UTC)**: runs delta ingestion (`IngestionWorkflow`), which kicks off `EnrichmentWorkflow` as its final step.
- **Weekly (`0 5 * * 2`, Tuesday 05:00 UTC)**: runs `AlertDigestWorkflow` to send weekly recall alert emails.

## Conventions

- **Upsert idempotency**: All writes use `ON CONFLICT DO UPDATE` — safe to re-run
- **Raw vs enriched**: `recalls` table keeps government text in `*_raw` columns; LLM output in `*_enriched`. Templates fall back to raw when enriched is null.
- **Page cache keys**: `<PAGE_CACHE_VERSION>:page:<type>:<slug>` pattern (stored in the Cache API under `/__cache/<key>` URLs), TTLs vary by page type
- **Admin auth**: `Authorization: Bearer <ADMIN_TOKEN>` on all `/api/admin/*` routes
- **Severity**: Auto-classified at ingest from component keywords (CRITICAL → LOW)
