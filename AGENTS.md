# Recalled Rides (recall-radar) — Agent Context

## Project Overview

Recalled Rides (`https://recalledrides.com`) is a Cloudflare-native web application that aggregates and presents vehicle safety recall data from the U.S. National Highway Traffic Safety Administration (NHTSA). The app transforms bureaucratic government recall notices into plain-English explanations for car owners.

**Core Value Proposition**: Help vehicle owners quickly find and understand safety recalls for their specific make/model/year, with LLM-enriched explanations that are easier to understand than raw NHTSA text.

## Technology Stack

| Layer | Technology |
|-------|------------|
| Runtime | Cloudflare Workers (Node.js compatibility) |
| Web Framework | Hono (lightweight, Express-like) |
| Database | Cloudflare D1 (SQLite) with Drizzle ORM |
| Caching | Cloudflare Cache API (`caches.default`) |
| AI/LLM | Cloudflare Workers AI (`@cf/meta/llama-3.1-8b-instruct-fp8` + `@cf/meta/llama-3.2-3b-instruct` fallback) |
| Orchestration / MCP | Cloudflare Workflows + Durable Objects (`PipelineAgent`, `RecallMcp`) |
| Styling | Custom CSS in `public/styles.css` + extracted inline critical CSS |
| Language | TypeScript (ES modules) |

## Project Structure

```
recall-radar/
├── src/
│   ├── index.ts              # Worker entrypoint, route mounting, MCP mount, cron handler
│   ├── env.d.ts              # Environment bindings declaration (`Env`)
│   ├── routes/
│   │   ├── pages.ts          # SSR page routes (/, /:make, /:make/:model, /:make/:model/:year, etc.)
│   │   ├── api.ts            # Public APIs (/api/search, /api/vehicles, /api/vin-lookup) & Admin API (/api/admin/*)
│   │   ├── alerts.ts         # Recall alert subscriptions & Resend webhooks
│   │   ├── admin.ts          # /admin UI shell
│   │   ├── seo.ts            # SEO routes (/robots.txt, /sitemap.xml, sharded sitemaps, /opensearch.xml)
│   │   ├── og-image.ts       # Dynamic SVG OG image endpoint (/og/:make/:model/:year.svg)
│   │   ├── well-known.ts     # API catalog, MCP server card, agent-skills index, /auth.md
│   │   ├── events.ts         # Lightweight analytics beacons (/api/events)
│   │   └── go.ts             # Affiliate click redirect & tracking (/go/*)
│   ├── db/
│   │   ├── schema.ts         # Drizzle ORM table definitions (14 tables)
│   │   └── migrations/       # SQL migration files
│   ├── workflows/
│   │   ├── ingestion-workflow.ts      # Fetches NHTSA data, populates D1
│   │   ├── enrichment-workflow.ts     # LLM-enriches recall descriptions
│   │   └── alert-digest-workflow.ts   # Weekly email digest sender
│   ├── agents/
│   │   ├── pipeline-agent.ts # Durable Object for pipeline orchestration
│   │   └── recall-mcp.ts     # Read-only MCP server Durable Object
│   ├── lib/
│   │   ├── auth.ts           # Timing-safe Bearer auth helper
│   │   ├── nhtsa-client.ts   # NHTSA/vPIC API client
│   │   ├── enrichment.ts     # LLM enrichment logic (Workers AI)
│   │   ├── severity.ts       # Component-based severity classification
│   │   ├── cache.ts          # Cache API read-through helper
│   │   ├── utils.ts          # Slugify, date parsing, HTML escaping, HTML→Markdown
│   │   └── constants.ts      # Popular makes list, asset version, year ranges
│   └── templates/
│       ├── layout.ts         # HTML shell with nav/footer + critical CSS
│       ├── home.ts           # Homepage template
│       ├── make-page.ts      # Make landing page template
│       ├── model-page.ts     # Model landing page template
│       ├── year-page.ts      # Recall detail page template ("money page")
│       └── components/       # Reusable UI components
├── public/                   # Static assets (styles.css, JS, favicons, _headers)
├── scripts/                  # Build scripts (build-critical-css.mjs)
├── tests/                    # Node.js test suite (node --test)
├── wrangler.jsonc            # Cloudflare Workers configuration
├── drizzle.config.ts         # Drizzle ORM configuration
└── package.json
```

## Build and Development Commands

```bash
# Development server (local Workers runtime)
npm run dev

# Build critical CSS & verify bundle
npm run build:critical
npm run build

# Automated test suite & type checking
npm run typecheck
npm test

# Deploy to production
npm run deploy

# Database migrations
npm run db:generate        # Generate SQL from schema changes
npm run db:migrate:local   # Apply migrations to local D1
npm run db:migrate:remote  # Apply migrations to production D1
npm run db:studio          # Open Drizzle Studio (visual DB admin)

# Cloudflare type generation
npm run cf-typegen         # Generate TypeScript types from wrangler.jsonc
```

## Environment Variables

Create `.dev.vars` for local development (see `.dev.vars.example`):

```
ADMIN_TOKEN=your-secret-token     # Required for admin API access
```

Configure non-secret environment variables in `wrangler.jsonc`:

```json
"vars": {
  "SITE_URL": "https://recalledrides.com",
  "ENVIRONMENT": "production",
  "CONTACT_EMAIL": ""
}
```

**Cloudflare Bindings** (configured in `wrangler.jsonc`):
- `DB` — D1 database for recall data
- `AI` — Workers AI for LLM enrichment
- `INGESTION_WORKFLOW` — Workflow for data ingestion
- `ENRICHMENT_WORKFLOW` — Workflow for LLM enrichment
- `ALERT_DIGEST_WORKFLOW` — Workflow for weekly email digests
- `PIPELINE_AGENT` — Durable Object for pipeline orchestration
- `RECALL_MCP` — Durable Object for read-only MCP server

## Data Model

The database uses 14 tables with cascading deletes where appropriate:

1. **makes** — Vehicle manufacturers (Toyota, Ford, etc.)
2. **models** — Vehicle models (Camry, F-150, etc.)
3. **vehicle_years** — Specific model years & risk grades
4. **recalls** — Individual recall records with `*_raw` + `*_enriched` text
5. **ingestion_logs** — Audit trail for pipeline runs
6. **enrichment_failures**, **affiliate_clicks**, **alert_subscriptions**, **alert_sends**, **alert_digest_runs**, **rate_limits**, **vehicle_lookup_checks**, **vehicle_year_aliases**, **conversion_counts** — Pipeline telemetry, subscriber alerts, canonical alias mapping, and funnel counters.

**Key Design Decisions**:
- `recalls` stores both `*_raw` (NHTSA source) and `*_enriched` (LLM output); re-ingestion clears `enriched_at` only when raw text changes
- `severity_level` is auto-classified at ingestion based on component keywords
- All text fields preserve original data; enrichment is additive

## Architecture Patterns

### Request Flow

```
User Request → Hono Router → Cache API Check → DB Query → Template Render → Cache API Store (200s only) → Response
                                    ↓
                              Cache Hit → Direct Response
```

### Data Pipeline

```
Cron Trigger (Daily 2AM UTC) → IngestionWorkflow → NHTSA API → D1
                                    └─ (final step) → EnrichmentWorkflow → Workers AI → D1
Cron Trigger (Tue 5AM UTC) → AlertDigestWorkflow → Resend → Subscribers
Admin API → PipelineAgent (Durable Object) → Workflow Trigger
```

### Component Severity Classification

Auto-assigned at ingestion based on component keywords:
- **CRITICAL**: ENGINE, FUEL SYSTEM, BRAKE, STEERING, POWER TRAIN
- **HIGH**: AIR BAG, SEAT BELT, SUSPENSION, TIRE, WHEEL
- **MEDIUM**: ELECTRICAL, LIGHTING, VISIBILITY, WINDSHIELD WIPER
- **LOW**: LABEL, SEAT
- **UNKNOWN**: Everything else

## API Endpoints

### Public Pages
- `GET /` — Homepage with make list and vehicle/VIN selector
- `GET /:makeSlug` — Make landing page
- `GET /:makeSlug/:modelSlug` — Model landing page
- `GET /:makeSlug/:modelSlug/:year` — Recall detail page (main value page)
- `GET /recall/:campaignNumber`, `GET /new`, `GET /stats/:makeSlug/:modelSlug`, `GET /:makeSlug/:component-recalls`, `GET /vin-lookup`, `GET /vin/:vin` (`noindex`, `private, no-store`), `GET /symptoms`, `GET /about`, `GET /privacy`, `GET /disclosure`

### SEO & Discovery
- `GET /robots.txt` — Crawler rules
- `GET /sitemap.xml` — XML sitemap index
- `GET /sitemap-makes.xml`, `/sitemap-models.xml`, `/sitemap-stats.xml`, `/sitemap-make-components.xml`, `/sitemap-static.xml`
- `GET /sitemap-years-:page.xml`, `/sitemap-components-:page.xml`, `/sitemap-campaigns-:page.xml` — Paginated sharded sitemaps
- `POST /mcp` — Read-only MCP endpoint

### Admin API (requires Bearer token)
- `POST /api/admin/ingest` — Trigger ingestion workflow
- `GET /api/admin/ingest/:id` — Check ingestion status
- `POST /api/admin/enrich` — Trigger enrichment workflow
- `GET /api/admin/enrich/:id` — Check enrichment status
- `GET /api/admin/status` — Pipeline agent status
- `GET /api/admin/stats` — Database statistics

## Code Style Guidelines

### TypeScript
- Strict mode enabled (`strict: true`)
- ES modules (`"type": "module"`)
- Explicit return types on exported functions
- Zod schemas for external API validation

### Naming Conventions
- Files: kebab-case (`ingestion-workflow.ts`)
- Functions: camelCase (`fetchAllMakes`)
- Components: camelCase template functions returning HTML strings (`recallCard`)
- Database: snake_case columns, camelCase in TypeScript

### SQL Style
- Table names: plural, lowercase (`makes`, `vehicle_years`)
- Index names: `idx_<table>_<columns>`
- Foreign keys with `ON DELETE CASCADE`
- ISO 8601 timestamps stored as TEXT

### Template/HTML Generation
- Template functions return HTML strings (not JSX)
- Always escape dynamic content with `escapeHtml()`
- Custom CSS classes use the `.rr-*` design system tokens in `public/styles.css`

## Testing Strategy

The repository runs automated tests using the Node.js built-in test runner (`npm test`, covering severity classification, VIN validation, risk scoring, slugification, HTML-to-Markdown, sitemap sharding, critical CSS / script byte budgets, security headers, and integrated SSR route rendering against an in-memory SQLite fixture DB) alongside `npm run typecheck` and `npm run build` (which runs `npm run build:critical && wrangler deploy --dry-run`).

## Security Considerations

- Admin API endpoints require `Authorization: Bearer <ADMIN_TOKEN>` header checked via `requireAdminAuth()`
- No CORS configuration (same-origin by default)
- SQL injection prevention via parameterized D1 queries
- XSS prevention via HTML escaping in templates
- Strict security headers (`HSTS`, `CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Permissions-Policy`)
- API keys stored as secrets, not in code

## Deployment Process

1. **Pre-deploy**:
   ```bash
   npm run build:critical
   npm run typecheck
   npm test
   npm run build
   npm run db:generate   # If schema changed
   ```

2. **Apply database migrations** (if needed):
   ```bash
   npm run db:migrate:remote
   ```

3. **Deploy**:
   ```bash
   npm run deploy
   ```

4. **Post-deploy verification**:
   - Trigger test ingestion: `POST /api/admin/ingest` with body `{"mode": "single-make", "targetMake": "HONDA"}`
   - Check status: `GET /api/admin/status`
   - Verify pages render: `/`, `/toyota`, `/toyota/camry`, `/toyota/camry/2020`

## Cron Schedule

Two cron triggers run in `wrangler.jsonc`:
- **Daily at 02:00 UTC (`0 2 * * *`)**: runs delta ingestion (`IngestionWorkflow`); its final step launches `EnrichmentWorkflow`.
- **Weekly on Tuesdays at 05:00 UTC (`0 5 * * 2`)**: runs `AlertDigestWorkflow` to notify active subscribers of newly matched recalls.

## Common Tasks

### Add a New Vehicle Make

Edit `src/lib/constants.ts` and add to `POPULAR_MAKES` array, then trigger ingestion:
```bash
curl -X POST https://recalledrides.com/api/admin/ingest \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"mode": "single-make", "targetMake": "NEWMAKE"}'
```

### Manually Trigger Enrichment

```bash
curl -X POST https://recalledrides.com/api/admin/enrich \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"batchSize": 8, "concurrency": 2}'
```

### Clear Page Cache

Pages are cached in the Cache API (`caches.default`) under synthetic URLs (`https://recalledrides.com/__cache/<key>`). Entries expire via their `Cache-Control` TTL; bump `PAGE_CACHE_VERSION` in `src/routes/pages.ts` (or `SEO_CACHE_VERSION` in `src/routes/seo.ts`) to invalidate everything at once, and bump `ASSET_VERSION` in `src/lib/constants.ts` after changing `public/` assets.

## External Dependencies

- **NHTSA APIs**:
  - vPIC API for make/model/VIN decode data (`vpic.nhtsa.dot.gov`)
  - Recalls API for recall data (`api.nhtsa.gov`)
- **Cloudflare Workers AI**: Primary LLM (`@cf/meta/llama-3.1-8b-instruct-fp8`) with fallback (`@cf/meta/llama-3.2-3b-instruct`)

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Page cache stale | Bump `PAGE_CACHE_VERSION` / `SEO_CACHE_VERSION` and redeploy, or wait for TTL (12-24 hours) |
| CSS/JS asset stale | Bump `ASSET_VERSION` in `src/lib/constants.ts` and run `npm run build:critical` if `@critical` changed |
| Workflow stuck | Check Workflow instance in Cloudflare dashboard; retry failed steps |
| LLM enrichment failing | Check Workers AI availability |
| Database timeouts | Check indexes; use `EXPLAIN QUERY PLAN` for slow queries |
| Build errors | Run `npm run cf-typegen` to refresh Workers types |

## File Change Checklist

When modifying these files, also update:
- `src/db/schema.ts` → Run `npm run db:generate`
- `wrangler.jsonc` → Run `npm run cf-typegen`
- `public/styles.css` → Run `npm run build:critical` and bump `ASSET_VERSION`
- Template changes → Bump `PAGE_CACHE_VERSION` so cached pages regenerate
- New routes → Add to sitemap generation in `src/routes/seo.ts`
