import { Hono } from "hono";
import { getCachedOrRender } from "../lib/cache";
import { slugify, normalizeNhtsaCampaignNumber } from "../lib/utils";
import { FRESH_CAMPAIGNS } from "../lib/fresh-campaigns";

export const seoRoutes = new Hono<{ Bindings: Env }>();

const YEAR_SITEMAP_CHUNK_SIZE = 45000;
const COMPONENT_SITEMAP_CHUNK_SIZE = 45000;
const CAMPAIGN_SITEMAP_CHUNK_SIZE = 45000;
const SEO_CACHE_VERSION = "v10";
const SITEMAP_CACHE_CONTROL = "public, s-maxage=43200, stale-while-revalidate=86400";

// Static (non-DB-driven) pages not covered by the make/model/year/etc. sitemaps.
// Homepage is emitted by sitemap-makes.xml.
const STATIC_SITEMAP_PATHS: Array<{ path: string; priority: string; changefreq: string }> = [
  { path: "/symptoms", priority: "0.6", changefreq: "weekly" },
  { path: "/about", priority: "0.5", changefreq: "monthly" },
  { path: "/new", priority: "0.7", changefreq: "daily" },
  { path: "/vin-lookup", priority: "0.8", changefreq: "monthly" },
  { path: "/privacy", priority: "0.3", changefreq: "yearly" },
  { path: "/disclosure", priority: "0.3", changefreq: "yearly" },
];

interface CountRow {
  count: number;
}

interface MakeSitemapRow {
  slug: string;
  lastmod: string;
}

interface ModelSitemapRow {
  make_slug: string;
  model_slug: string;
  lastmod: string;
}

interface YearSitemapRow {
  make_slug: string;
  model_slug: string;
  year: number;
  lastmod: string;
}

interface ComponentSitemapRow {
  make_slug: string;
  model_slug: string;
  year: number;
  component_name: string;
  lastmod: string;
}

interface CampaignSitemapRow {
  campaign_number: string;
  lastmod: string;
}

interface CachedSitemapResponse {
  xml: string;
  status: 200 | 404;
}

// GET /opensearch.xml — OpenSearch descriptor for browser search engine integration
seoRoutes.get("/opensearch.xml", (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  return c.body(
    `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>Recalled Rides</ShortName>
  <Description>Search vehicle safety recalls from NHTSA data</Description>
  <Url type="text/html" template="${siteUrl}/search?q={searchTerms}"/>
  <InputEncoding>UTF-8</InputEncoding>
  <Image width="16" height="16" type="image/svg+xml">${siteUrl}/favicon.svg</Image>
</OpenSearchDescription>`,
    200,
    { "content-type": "application/xml; charset=utf-8", "cache-control": SITEMAP_CACHE_CONTROL },
  );
});

// GET /robots.txt
seoRoutes.get("/robots.txt", (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  // Sitemap is a non-group record and must be at top-level.
  // Specific crawler blocks ensure Disallow is respected even if a prior
  // generic User-agent: * block exists (e.g. Cloudflare managed content).
  return c.text(
    `Sitemap: ${siteUrl}/sitemap.xml\n\n` +
      `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /go/\nContent-Signal: ai-train=no, search=yes, ai-input=yes\n\n` +
      `User-agent: Googlebot\nAllow: /\nDisallow: /api/\nDisallow: /go/\nContent-Signal: ai-train=no, search=yes, ai-input=yes\n\n` +
      `User-agent: Bingbot\nAllow: /\nDisallow: /api/\nDisallow: /go/\nContent-Signal: ai-train=no, search=yes, ai-input=yes\n\n` +
      `User-agent: AI-Web-Crawler\nAllow: /\nDisallow: /api/\nDisallow: /go/\nContent-Signal: ai-train=no, search=yes, ai-input=yes`,
    200,
    { "content-type": "text/plain; charset=utf-8" },
  );
});

// GET /ads.txt — served only once an AdSense publisher id is configured
seoRoutes.get("/ads.txt", (c) => {
  // Widened: the generated Env types vars as literal "" until values are set.
  const client = c.env.ADSENSE_CLIENT as string;
  if (!client) return c.notFound();
  // ads.txt wants the bare pub-… id, while the loader script uses ca-pub-….
  const pubId = client.replace(/^ca-/, "");
  return c.text(`google.com, ${pubId}, DIRECT, f08c47fec0942fa0`, 200, {
    "content-type": "text/plain; charset=utf-8",
  });
});

// GET /sitemap.xml — Lightweight cached sitemap index (avoids running DB queries on cache hits
// and avoids building a multi-megabyte single urlset that can stall crawler/browser transfers).
seoRoutes.get("/sitemap.xml", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";

  const { value: indexXml, hit: indexHit } = await getCachedOrRender(
    withSeoCacheVersion("sitemap:index"),
    86400,
    async () => {
      const [yearCount, componentCount, campaignCount, statsCount, makeComponentCount] = await Promise.all([
        getYearUrlCount(c.env.DB),
        getComponentUrlCount(c.env.DB),
        getCampaignShardCount(c.env.DB),
        getStatsUrlCount(c.env.DB),
        getMakeComponentUrlCount(c.env.DB),
      ]);

      const now = new Date().toISOString().split("T")[0];
      const parts: string[] = [
        sitemapIndexUrl(`${siteUrl}/sitemap-makes.xml`, now),
        sitemapIndexUrl(`${siteUrl}/sitemap-models.xml`, now),
      ];

      const yearPages = Math.max(1, Math.ceil((yearCount?.count ?? 0) / YEAR_SITEMAP_CHUNK_SIZE));
      for (let i = 1; i <= yearPages; i++) {
        parts.push(sitemapIndexUrl(`${siteUrl}/sitemap-years-${i}.xml`, now));
      }

      const componentPages = Math.max(1, Math.ceil((componentCount?.count ?? 0) / COMPONENT_SITEMAP_CHUNK_SIZE));
      for (let i = 1; i <= componentPages; i++) {
        parts.push(sitemapIndexUrl(`${siteUrl}/sitemap-components-${i}.xml`, now));
      }

      const campaignPages = Math.max(1, Math.ceil((campaignCount?.count ?? 0) / CAMPAIGN_SITEMAP_CHUNK_SIZE));
      for (let i = 1; i <= campaignPages; i++) {
        parts.push(sitemapIndexUrl(`${siteUrl}/sitemap-campaigns-${i}.xml`, now));
      }

      if ((statsCount?.count ?? 0) > 0) {
        parts.push(sitemapIndexUrl(`${siteUrl}/sitemap-stats.xml`, now));
      }

      if ((makeComponentCount?.count ?? 0) > 0) {
        parts.push(sitemapIndexUrl(`${siteUrl}/sitemap-make-components.xml`, now));
      }

      parts.push(sitemapIndexUrl(`${siteUrl}/sitemap-static.xml`, now));

      return wrapSitemapIndex(parts);
    },
  );

  return c.body(indexXml, 200, {
    "content-type": "application/xml; charset=utf-8",
    "cache-control": SITEMAP_CACHE_CONTROL,
    "X-Cache": indexHit ? "HIT" : "MISS",
  });
});

seoRoutes.get("/sitemap-makes.xml", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const { value: xml, hit } = await getCachedOrRender(
    withSeoCacheVersion("sitemap:makes"),
    86400,
    async () => {
      const makesResult = await getMakeRows(c.env.DB);

      const now = new Date().toISOString().split("T")[0];
      const urls = [sitemapUrl(`${siteUrl}/`, now, "1.0", "daily")];
      for (const make of makesResult.results) {
        urls.push(sitemapUrl(`${siteUrl}/${make.slug}`, make.lastmod, "0.8", "weekly"));
      }
      return wrapSitemapUrls(urls);
    },
  );

  return c.body(xml, 200, {
    "content-type": "application/xml; charset=utf-8",
    "cache-control": SITEMAP_CACHE_CONTROL,
    "X-Cache": hit ? "HIT" : "MISS",
  });
});

seoRoutes.get("/sitemap-models.xml", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const { value: xml, hit } = await getCachedOrRender(
    withSeoCacheVersion("sitemap:models"),
    86400,
    async () => {
      const modelsResult = await getModelRows(c.env.DB);

      const urls = modelsResult.results.map((m) =>
        sitemapUrl(`${siteUrl}/${m.make_slug}/${m.model_slug}`, m.lastmod, "0.7", "monthly"),
      );
      return wrapSitemapUrls(urls);
    },
  );

  return c.body(xml, 200, {
    "content-type": "application/xml; charset=utf-8",
    "cache-control": SITEMAP_CACHE_CONTROL,
    "X-Cache": hit ? "HIT" : "MISS",
  });
});

function parseSitemapPageParam(rawParam: string | undefined): number | null {
  const raw = rawParam?.replace(/\.xml$/, "") || "";
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

function sitemapNotFound(c: { text: (text: string, status: 404, headers?: Record<string, string>) => Response }): Response {
  return c.text("Not found", 404, {
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
  });
}

seoRoutes.get("/:sitemapSlug{sitemap-years-.+\\.xml}", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const slug = c.req.param("sitemapSlug");
  const page = parseSitemapPageParam(slug?.slice("sitemap-years-".length));
  if (page === null) return sitemapNotFound(c);

  const offset = (page - 1) * YEAR_SITEMAP_CHUNK_SIZE;

  const { value, hit } = await getCachedOrRender<CachedSitemapResponse>(
    withSeoCacheVersion(`sitemap:years:${page}`),
    86400,
    async () => {
      const yearsResult = await getYearRows(c.env.DB, YEAR_SITEMAP_CHUNK_SIZE, offset);
      if (page > 1 && yearsResult.results.length === 0) {
        return { xml: "", status: 404 };
      }

      const urls = yearsResult.results.map((y) =>
        sitemapUrl(`${siteUrl}/${y.make_slug}/${y.model_slug}/${y.year}`, y.lastmod, "0.9", "weekly"),
      );
      return { xml: wrapSitemapUrls(urls), status: 200 };
    },
    (res) => res.status === 200,
  );

  if (value.status === 404) return sitemapNotFound(c);

  return c.body(value.xml, 200, {
    "content-type": "application/xml; charset=utf-8",
    "cache-control": SITEMAP_CACHE_CONTROL,
    "X-Cache": hit ? "HIT" : "MISS",
  });
});

seoRoutes.get("/:sitemapSlug{sitemap-components-.+\\.xml}", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const slug = c.req.param("sitemapSlug");
  const page = parseSitemapPageParam(slug?.slice("sitemap-components-".length));
  if (page === null) return sitemapNotFound(c);

  const offset = (page - 1) * COMPONENT_SITEMAP_CHUNK_SIZE;

  const { value, hit } = await getCachedOrRender<CachedSitemapResponse>(
    withSeoCacheVersion(`sitemap:components:${page}`),
    86400,
    async () => {
      const componentsResult = await getComponentRows(c.env.DB, COMPONENT_SITEMAP_CHUNK_SIZE, offset);
      if (page > 1 && componentsResult.results.length === 0) {
        return { xml: "", status: 404 };
      }
      // Punctuation-only component names slugify to "" and would emit a broken URL.
      const urls = componentsResult.results.filter((component) => slugify(component.component_name) !== "").map((component) =>
        sitemapUrl(
          `${siteUrl}/${component.make_slug}/${component.model_slug}/${component.year}/${slugify(component.component_name)}`,
          component.lastmod,
          "0.6",
          "monthly",
        ),
      );

      return { xml: wrapSitemapUrls(urls), status: 200 };
    },
    (res) => res.status === 200,
  );

  if (value.status === 404) return sitemapNotFound(c);

  return c.body(value.xml, 200, {
    "content-type": "application/xml; charset=utf-8",
    "cache-control": SITEMAP_CACHE_CONTROL,
    "X-Cache": hit ? "HIT" : "MISS",
  });
});

seoRoutes.get("/:sitemapSlug{sitemap-campaigns-.+\\.xml}", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const slug = c.req.param("sitemapSlug");
  const page = parseSitemapPageParam(slug?.slice("sitemap-campaigns-".length));
  if (page === null) return sitemapNotFound(c);

  const offset = (page - 1) * CAMPAIGN_SITEMAP_CHUNK_SIZE;

  const { value, hit } = await getCachedOrRender<CachedSitemapResponse>(
    withSeoCacheVersion(`sitemap:campaigns:${page}`),
    86400,
    async () => {
      const campaignsResult = await getCampaignRows(c.env.DB, CAMPAIGN_SITEMAP_CHUNK_SIZE, offset);
      if (page > 1 && campaignsResult.results.length === 0) {
        return { xml: "", status: 404 };
      }
      const urls = campaignsResult.results.map((campaign) =>
        sitemapUrl(`${siteUrl}/recall/${campaign.campaign_number}`, campaign.lastmod, "0.5", "monthly"),
      );

      return { xml: wrapSitemapUrls(urls), status: 200 };
    },
    (res) => res.status === 200,
  );

  if (value.status === 404) return sitemapNotFound(c);

  return c.body(value.xml, 200, {
    "content-type": "application/xml; charset=utf-8",
    "cache-control": SITEMAP_CACHE_CONTROL,
    "X-Cache": hit ? "HIT" : "MISS",
  });
});

seoRoutes.get("/sitemap-stats.xml", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const { value: xml, hit } = await getCachedOrRender(
    withSeoCacheVersion("sitemap:stats"),
    86400,
    async () => {
      const statsResult = await getStatsRows(c.env.DB);
      const urls = statsResult.results.map((s) =>
        sitemapUrl(`${siteUrl}/stats/${s.make_slug}/${s.model_slug}`, s.lastmod, "0.6", "weekly"),
      );
      return wrapSitemapUrls(urls);
    },
  );

  return c.body(xml, 200, {
    "content-type": "application/xml; charset=utf-8",
    "cache-control": SITEMAP_CACHE_CONTROL,
    "X-Cache": hit ? "HIT" : "MISS",
  });
});

seoRoutes.get("/sitemap-make-components.xml", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const { value: xml, hit } = await getCachedOrRender(
    withSeoCacheVersion("sitemap:make-components"),
    86400,
    async () => {
      const mcResult = await getMakeComponentRows(c.env.DB);
      const urls = mcResult.results.filter((mc) => slugify(mc.component_name) !== "").map((mc) =>
        sitemapUrl(`${siteUrl}/${mc.make_slug}/${slugify(mc.component_name)}-recalls`, mc.lastmod, "0.6", "monthly"),
      );
      return wrapSitemapUrls(urls);
    },
  );

  return c.body(xml, 200, {
    "content-type": "application/xml; charset=utf-8",
    "cache-control": SITEMAP_CACHE_CONTROL,
    "X-Cache": hit ? "HIT" : "MISS",
  });
});

seoRoutes.get("/sitemap-static.xml", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const { value: xml, hit } = await getCachedOrRender(
    withSeoCacheVersion("sitemap:static"),
    86400,
    async () => {
      const now = new Date().toISOString().split("T")[0];
      const urls = STATIC_SITEMAP_PATHS.map((p) => sitemapUrl(`${siteUrl}${p.path}`, now, p.priority, p.changefreq));
      return wrapSitemapUrls(urls);
    },
  );

  return c.body(xml, 200, {
    "content-type": "application/xml; charset=utf-8",
    "cache-control": SITEMAP_CACHE_CONTROL,
    "X-Cache": hit ? "HIT" : "MISS",
  });
});

function sitemapUrl(loc: string, lastmod: string, priority: string, changefreq: string): string {
  return `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
}

function sitemapIndexUrl(loc: string, lastmod?: string): string {
  const lastmodTag = lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : "";
  return `  <sitemap>\n    <loc>${loc}</loc>${lastmodTag}\n  </sitemap>`;
}

function wrapSitemapUrls(urls: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>`;
}

function wrapSitemapIndex(entries: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</sitemapindex>`;
}

function withSeoCacheVersion(key: string): string {
  return `${SEO_CACHE_VERSION}:${key}`;
}

function getMakeRows(db: D1Database): Promise<D1Result<MakeSitemapRow>> {
  return db
    .prepare(
      `SELECT m.slug,
            COALESCE(date(MAX(vy.last_ingested_at)), date(m.updated_at)) as lastmod
     FROM makes m
     LEFT JOIN models md ON md.make_id = m.id
     LEFT JOIN vehicle_years vy ON vy.model_id = md.id
     GROUP BY m.id, m.slug
     ORDER BY m.slug`,
    )
    .all<MakeSitemapRow>();
}

function getModelRows(db: D1Database): Promise<D1Result<ModelSitemapRow>> {
  return db
    .prepare(
      `SELECT mk.slug as make_slug, m.slug as model_slug,
            COALESCE(date(MAX(vy.last_ingested_at)), date(m.updated_at)) as lastmod
     FROM models m
     JOIN makes mk ON mk.id = m.make_id
     LEFT JOIN vehicle_years vy ON vy.model_id = m.id
     WHERE m.vehicle_type = 'passenger'
       AND EXISTS (
         SELECT 1
         FROM vehicle_years recall_year
         JOIN recalls r ON r.vehicle_year_id = recall_year.id
         WHERE recall_year.model_id = m.id
       )
     GROUP BY m.id, mk.slug, m.slug
     ORDER BY mk.slug, m.slug`,
    )
    .all<ModelSitemapRow>();
}

function getModelUrlCount(db: D1Database): Promise<CountRow | null> {
  return db
    .prepare(
      `SELECT COUNT(*) as count
       FROM models m
       WHERE m.vehicle_type = 'passenger'
         AND EXISTS (
           SELECT 1
           FROM vehicle_years vy
           JOIN recalls r ON r.vehicle_year_id = vy.id
           WHERE vy.model_id = m.id
         )`,
    )
    .first<CountRow>();
}

function getYearUrlCount(db: D1Database): Promise<CountRow | null> {
  return db
    .prepare(
      `SELECT COUNT(*) as count
       FROM vehicle_years vy
       JOIN models m ON m.id = vy.model_id
       WHERE m.vehicle_type = 'passenger'
         AND EXISTS (SELECT 1 FROM recalls r WHERE r.vehicle_year_id = vy.id)`,
    )
    .first<CountRow>();
}

function getYearRows(db: D1Database, limit?: number, offset?: number): Promise<D1Result<YearSitemapRow>> {
  const query = db.prepare(
    `SELECT mk.slug as make_slug, m.slug as model_slug, vy.year,
            COALESCE(date(vy.last_ingested_at), date(vy.updated_at)) as lastmod
     FROM vehicle_years vy
     JOIN models m ON m.id = vy.model_id
     JOIN makes mk ON mk.id = m.make_id
     WHERE m.vehicle_type = 'passenger'
       AND EXISTS (SELECT 1 FROM recalls r WHERE r.vehicle_year_id = vy.id)
     ORDER BY mk.slug, m.slug, vy.year DESC
     ${typeof limit === "number" ? "LIMIT ? OFFSET ?" : ""}`,
  );

  return typeof limit === "number" ? query.bind(limit, offset ?? 0).all<YearSitemapRow>() : query.all<YearSitemapRow>();
}

function getComponentRows(db: D1Database, limit?: number, offset?: number): Promise<D1Result<ComponentSitemapRow>> {
  const query = db.prepare(
    `SELECT mk.slug as make_slug,
            m.slug as model_slug,
            vy.year,
            UPPER(TRIM(
              CASE
                WHEN INSTR(r.component, ':') > 0 THEN SUBSTR(r.component, 1, INSTR(r.component, ':') - 1)
                ELSE r.component
              END
            )) as component_name,
            COALESCE(date(MAX(vy.last_ingested_at)), date(MAX(vy.updated_at))) as lastmod
     FROM recalls r
     JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
     JOIN models m ON m.id = vy.model_id
     JOIN makes mk ON mk.id = m.make_id
     WHERE m.vehicle_type = 'passenger'
     GROUP BY mk.slug, m.slug, vy.year, component_name
     HAVING component_name <> ''
     ORDER BY mk.slug, m.slug, vy.year DESC, component_name
     ${typeof limit === "number" ? "LIMIT ? OFFSET ?" : ""}`,
  );

  return typeof limit === "number"
    ? query.bind(limit, offset ?? 0).all<ComponentSitemapRow>()
    : query.all<ComponentSitemapRow>();
}

function getComponentUrlCount(db: D1Database): Promise<CountRow | null> {
  return db
    .prepare(
      `SELECT COUNT(*) as count
     FROM (
       SELECT vy.id,
              UPPER(TRIM(
                CASE
                  WHEN INSTR(r.component, ':') > 0 THEN SUBSTR(r.component, 1, INSTR(r.component, ':') - 1)
                  ELSE r.component
                END
              )) as component_name
       FROM recalls r
       JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
       JOIN models m ON m.id = vy.model_id
       WHERE m.vehicle_type = 'passenger'
       GROUP BY vy.id, component_name
       HAVING component_name <> ''
     ) grouped_components`,
    )
    .first<CountRow>();
}

async function getCampaignShardCount(db: D1Database): Promise<CountRow> {
  const freshIds = FRESH_CAMPAIGNS.map((f) => f.campaignNumber);
  if (freshIds.length === 0) {
    const row = await db.prepare("SELECT COUNT(DISTINCT nhtsa_campaign_number) as count FROM recalls").first<CountRow>();
    return { count: row?.count ?? 0 };
  }
  const placeholders = freshIds.map(() => "?").join(", ");
  const row = await db
    .prepare(
      `SELECT COUNT(DISTINCT UPPER(TRIM(nhtsa_campaign_number))) as count
       FROM recalls
       WHERE UPPER(TRIM(nhtsa_campaign_number)) NOT IN (${placeholders})`,
    )
    .bind(...freshIds)
    .first<CountRow>();
  return { count: (row?.count ?? 0) + freshIds.length };
}

export function getCampaignRows(db: D1Database, limit?: number, offset?: number): Promise<D1Result<CampaignSitemapRow>> {
  // Fetch the complete campaign set before merging curated pages. Applying
  // LIMIT/OFFSET in SQL first would append the same fresh campaigns to every
  // sitemap shard and could omit them from the correct global position.
  const result = db.prepare(
    `SELECT r.nhtsa_campaign_number as campaign_number,
            COALESCE(date(r.report_received_date), date(r.updated_at)) as lastmod
     FROM recalls r
     GROUP BY r.nhtsa_campaign_number
     ORDER BY r.nhtsa_campaign_number`,
  ).all<CampaignSitemapRow>();

  return result.then((res) => {
    const merged = mergeCampaignRows(res.results);
    const start = Math.max(0, offset ?? 0);
    const end = typeof limit === "number" ? start + Math.max(0, limit) : undefined;
    return { ...res, results: merged.slice(start, end) };
  });
}

function mergeCampaignRows(rows: CampaignSitemapRow[]): CampaignSitemapRow[] {
  const byCampaign = new Map<string, CampaignSitemapRow>();

  for (const row of rows) {
    const campaignNumber = normalizeNhtsaCampaignNumber(row.campaign_number);
    if (!campaignNumber) continue;
    const canonicalRow = { campaign_number: campaignNumber, lastmod: row.lastmod };
    const existing = byCampaign.get(campaignNumber);
    // If legacy source formatting produced duplicate IDs, keep the freshest
    // date while exposing only the canonical nine-character URL.
    if (!existing || canonicalRow.lastmod > existing.lastmod) {
      byCampaign.set(campaignNumber, canonicalRow);
    }
  }

  for (const fresh of FRESH_CAMPAIGNS) {
    const existing = byCampaign.get(fresh.campaignNumber);
    if (!existing || fresh.reportReceivedDate > existing.lastmod) {
      byCampaign.set(fresh.campaignNumber, {
        campaign_number: fresh.campaignNumber,
        lastmod: fresh.reportReceivedDate,
      });
    }
  }

  return [...byCampaign.values()].sort((a, b) => a.campaign_number.localeCompare(b.campaign_number));
}

export function getCampaignUrlCount(db: D1Database): Promise<CountRow | null> {
  return getCampaignRows(db).then((rows) => ({ count: rows.results.length }));
}

interface StatsSitemapRow {
  make_slug: string;
  model_slug: string;
  lastmod: string;
}

function getStatsRows(db: D1Database, limit?: number, offset?: number): Promise<D1Result<StatsSitemapRow>> {
  const query = db.prepare(
    `SELECT mk.slug as make_slug, m.slug as model_slug,
            COALESCE(date(MAX(vy.last_ingested_at)), date(MAX(vy.updated_at))) as lastmod
     FROM models m
     JOIN makes mk ON mk.id = m.make_id
     JOIN vehicle_years vy ON vy.model_id = m.id
     JOIN recalls r ON r.vehicle_year_id = vy.id
     WHERE m.vehicle_type = 'passenger'
     GROUP BY m.id, mk.slug, m.slug
     ORDER BY mk.slug, m.slug
     ${typeof limit === "number" ? "LIMIT ? OFFSET ?" : ""}`,
  );
  return typeof limit === "number"
    ? query.bind(limit, offset ?? 0).all<StatsSitemapRow>()
    : query.all<StatsSitemapRow>();
}

function getStatsUrlCount(db: D1Database): Promise<CountRow | null> {
  return db.prepare(
    `SELECT COUNT(DISTINCT m.id) as count
     FROM models m
     JOIN vehicle_years vy ON vy.model_id = m.id
     JOIN recalls r ON r.vehicle_year_id = vy.id
     WHERE m.vehicle_type = 'passenger'`
  ).first<CountRow>();
}

interface MakeComponentSitemapRow {
  make_slug: string;
  component_name: string;
  lastmod: string;
}

function getMakeComponentRows(db: D1Database, limit?: number, offset?: number): Promise<D1Result<MakeComponentSitemapRow>> {
  const query = db.prepare(
    `SELECT mk.slug as make_slug,
            UPPER(TRIM(CASE WHEN INSTR(r.component, ':') > 0 THEN SUBSTR(r.component, 1, INSTR(r.component, ':') - 1) ELSE r.component END)) as component_name,
            COALESCE(date(MAX(vy.last_ingested_at)), date(MAX(vy.updated_at))) as lastmod
     FROM recalls r
     JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
     JOIN models m ON m.id = vy.model_id
     JOIN makes mk ON mk.id = m.make_id
     WHERE m.vehicle_type = 'passenger'
     GROUP BY mk.slug, component_name
     HAVING component_name <> ''
     ORDER BY mk.slug, component_name
     ${typeof limit === "number" ? "LIMIT ? OFFSET ?" : ""}`,
  );
  return typeof limit === "number"
    ? query.bind(limit, offset ?? 0).all<MakeComponentSitemapRow>()
    : query.all<MakeComponentSitemapRow>();
}

function getMakeComponentUrlCount(db: D1Database): Promise<CountRow | null> {
  return db.prepare(
    `SELECT COUNT(*) as count FROM (
       SELECT mk.slug,
              UPPER(TRIM(CASE WHEN INSTR(r.component, ':') > 0 THEN SUBSTR(r.component, 1, INSTR(r.component, ':') - 1) ELSE r.component END)) as component_name
       FROM recalls r
       JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
       JOIN models m ON m.id = vy.model_id
       JOIN makes mk ON mk.id = m.make_id
       WHERE m.vehicle_type = 'passenger'
       GROUP BY mk.slug, component_name
       HAVING component_name <> ''
     )`
  ).first<CountRow>();
}
