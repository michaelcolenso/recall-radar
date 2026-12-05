# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev                  # Local worker dev server (Wrangler)
npm run build:critical       # Extract @critical CSS into src/templates/critical-css.ts
npm test                     # Run Node.js unit and integration test suite
npm run typecheck            # TypeScript type checking
npm run build                # Build critical CSS and run wrangler deploy --dry-run
npm run deploy               # Deploy to Cloudflare Workers

npm run db:generate          # Generate Drizzle migrations from schema changes
npm run db:migrate:local     # Apply migrations to local D1 (Wrangler dev)
npm run db:migrate:remote    # Apply migrations to production D1
npm run db:studio            # Open Drizzle visual DB admin

npm run cf-typegen           # Regenerate TypeScript types from wrangler.jsonc bindings
```

Run `npm run typecheck && npm test && npm run build` before pushing.

## Architecture

Recalled Rides (`recalledrides.com`) is a **Cloudflare-native programmatic SEO application** that aggregates U.S. NHTSA vehicle safety recall data and serves edge-cached, SEO-optimized pages (e.g., `/toyota/camry/2020`).

### Runtime Stack

| Layer               | Technology                                                         |
| ------------------- | ------------------------------------------------------------------ |
| HTTP framework      | Hono v4 on Cloudflare Workers                                      |
| Database            | Cloudflare D1 (SQLite), accessed via Drizzle ORM                   |
| Page cache          | Cloudflare Cache API (`caches.default`, read-through)              |
| Durable pipelines   | Cloudflare Workflows (ingestion, enrichment, alert digests)        |
| Orchestration / MCP | Cloudflare Durable Objects (`PipelineAgent`, `RecallMcp`)          |
| LLM enrichment      | Workers AI (`@cf/meta/llama-3.1-8b-instruct-fp8`, `3.2-3b` fallback) |
| Styling             | Custom CSS in `public/styles.css` + inline extracted critical CSS  |
| Validation          | Zod (all external API responses & admin payloads)                  |

### Data Flow

```
NHTSA vPIC API ──→ IngestionWorkflow ──→ D1 (raw recall data)
                                              │
                                              ▼
                                    EnrichmentWorkflow ──→ Workers AI ──→ D1 (enriched text)
                                              │
D1 ──→ Hono routes ──→ HTML templates ──→ Cache API ──→ HTTP response
```

**Cron schedule** (in `wrangler.jsonc`): Daily 02:00 UTC (`0 2 * * *`) runs delta ingestion, which chains enrichment when complete; Tuesday 05:00 UTC (`0 5 * * 2`) runs `AlertDigestWorkflow`.

### Key Files

| Path                                   | Purpose                                                                           |
| -------------------------------------- | --------------------------------------------------------------------------------- |
| `src/index.ts`                         | Worker entrypoint; mounts routes, `/mcp` handler, and scheduled handler           |
| `src/env.d.ts`                         | Application environment bindings declaration                                      |
| `src/db/schema.ts`                     | Drizzle table definitions (14 tables incl. alerts, click/conversion analytics)    |
| `src/workflows/ingestion-workflow.ts`  | NHTSA API → D1 pipeline (modes: full, delta, single-make, backfill)               |
| `src/workflows/enrichment-workflow.ts` | D1 → Workers AI → D1 LLM enrichment pipeline                                      |
| `src/workflows/alert-digest-workflow.ts` | Weekly email digest workflow via Resend                                         |
| `src/agents/pipeline-agent.ts`         | Durable Object; stateful orchestration, run history, admin RPC                    |
| `src/agents/recall-mcp.ts`             | Public read-only MCP server at `/mcp`                                             |
| `src/routes/pages.ts`                  | SSR public pages with Cache API caching                                           |
| `src/routes/api.ts`                    | Public APIs (`/api/search`, `/api/vehicles`, `/api/vin-lookup`) & `/api/admin/*`  |
| `src/routes/seo.ts`                    | `/sitemap.xml` (sharded sitemap index), child sitemaps, `/robots.txt`             |
| `src/lib/auth.ts`                      | Timing-safe Bearer token validation (`requireAdminAuth`)                          |
| `src/lib/nhtsa-client.ts`              | NHTSA/vPIC API client with Zod schemas & VIN validation                           |
| `src/lib/cache.ts`                     | `getCachedOrRender()` Cache API read-through helper with `shouldCache` predicate  |
| `src/lib/severity.ts`                  | Component string → CRITICAL/HIGH/MEDIUM/LOW/UNKNOWN classifier                    |
| `src/lib/constants.ts`                 | `POPULAR_MAKES` list (30 makes), `ASSET_VERSION`, year range defaults             |
| `src/templates/`                       | Pure TypeScript HTML string generators (no React)                                 |

### Important Conventions

**Upsert idempotency**: All D1 writes use `ON CONFLICT DO UPDATE` — every workflow step is safe to re-run. Never use plain `INSERT`.

**Raw vs. enriched separation**: `recalls` table has `summaryRaw`/`consequenceRaw`/`remedyRaw` (government text, never overwritten by templates) and `summaryEnriched`/`consequenceEnriched`/`remedyEnriched` (additive LLM output; re-ingestion clears `enrichedAt` only when raw text changes). Templates fall back to raw if enriched is null.

**Page caching**: Cacheable page routes use `getCachedOrRender(cacheKey, ttlSeconds, renderFn, shouldCache)` from `src/lib/cache.ts`, backed by the Cache API (`caches.default`), passing `(res) => res.status === 200` so 404 responses are never cached. `/vin/:vin` bypasses edge caching (`Cache-Control: private, no-store`). Cache keys are prefixed by `PAGE_CACHE_VERSION` (`SEO_CACHE_VERSION` for sitemaps).

**Admin auth**: All `/api/admin/*` routes require `Authorization: Bearer {ADMIN_TOKEN}` validated via `requireAdminAuth()`. Store `ADMIN_TOKEN` as a Wrangler secret (or `.dev.vars` locally), never in `wrangler.jsonc`. Optional `CONTACT_EMAIL` adds a `mailto:` link on `/about`.

**Severity classification**: Determined at ingest time from the `Component` field via keyword matching in `src/lib/severity.ts`.

**Delta ingestion**: Skips `vehicle_year` rows ingested within the last 144 hours. Use `mode: "full"` to force re-ingestion of all vehicles.
