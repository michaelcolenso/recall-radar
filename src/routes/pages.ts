import { normalizeModel } from "../etl/normalize-models";
import { symptomQuery } from "../lib/symptom-search";
import { printChecklist, safetyWarnings } from "../templates/components/print-checklist";
import { dealerPageTemplate } from "../templates/dealer-page";
import { verifiedTimestamp } from "../lib/freshness";
import { segmentCompetitors } from "../lib/vehicle-segments";
import { Hono } from "hono";
import type { Context } from "hono";
import { getCachedOrRender } from "../lib/cache";
import { displayMakeName, escapeHtml, normalizeNhtsaCampaignNumber, slugify, titleCase, withDisplayMake } from "../lib/utils";
import { layout } from "../templates/layout";
import { homeTemplate } from "../templates/home";
import { makePageTemplate } from "../templates/make-page";
import { modelPageTemplate, modelPageMeta } from "../templates/model-page";
import type { NotableRecall } from "../templates/model-page";
import { yearPageTemplate } from "../templates/year-page";
import { recallCard } from "../templates/components/recall-card";
import { dealerLeadGen } from "../templates/components/dealer-lead-gen";
import { breadcrumbs } from "../templates/components/breadcrumbs";
import {
  faqPageJsonLd,
  breadcrumbListJsonLd,
  websiteJsonLd,
  organizationJsonLd,
  vehicleJsonLd,
  itemListJsonLd,
  articleJsonLd,
  howToJsonLd,
  modelOverviewFaqJsonLd,
} from "../templates/components/json-ld";
import { campaignPageTemplate } from "../templates/campaign-page";
import type { SeverityLevel } from "../db/schema";
import { aboutTemplate } from "../templates/about";
import { componentPageTemplate } from "../templates/component-page";
import { makeComponentPageTemplate, type MakeComponentCampaign } from "../templates/make-component-page";
import { modelStatsPageTemplate } from "../templates/model-stats-page";
import { vinLookupPageTemplate } from "../templates/vin-lookup-page";
import { newRecallsPageTemplate, NEW_RECALLS_PAGE_SIZE } from "../templates/new-recalls-page";
import { vinPageTemplate } from "../templates/vin-page";
import { fetchRecallsByVin, validateVin } from "../lib/nhtsa-client";
import { relatedLinks } from "../templates/components/related-links";
import { calculateRawScore, scoreToGrade, gradeForCounts, gradeDescription } from "../lib/risk-score";
import { POPULAR_MAKES } from "../lib/constants";
import { acceptsMarkdown, htmlToMarkdown } from "../lib/utils";
import { primaryPartner } from "../lib/affiliates";
import { buyingUsedCard, vinReportCta } from "../templates/components/affiliate-box";
import { alertSignup } from "../templates/components/alert-signup";
import { adSlot } from "../templates/components/ad-slot";
import { privacyPageTemplate, disclosurePageTemplate } from "../templates/static-pages";
import { FRESH_CAMPAIGNS, getFreshCampaign, freshCampaignsForMakeModel, severityOf } from "../lib/fresh-campaigns";
import type { FreshCampaign } from "../lib/fresh-campaigns";
import { classifySeverity } from "../lib/severity";

export const pageRoutes = new Hono<{ Bindings: Env }>();
// Keep historical trim URLs useful after their rows merge into canonical families.
pageRoutes.use('*', async (c,next) => {
 const prefix=c.req.path.startsWith('/stats/')?'/stats':'';
 const vehiclePath=prefix?c.req.path.slice(prefix.length):c.req.path;
 const match = /^\/(dodge|ram|mercedes-benz|bmw)\/([a-z0-9-]+)((?:\/\d{4}(?:\/[a-z0-9-]+)?)?)$/.exec(vehiclePath);
 if(match) {
  const n=normalizeModel(match[1],match[2]);
  const path=`${prefix}/${slugify(n.make)}/${n.slug}${match[3]}`;
  if(path !== c.req.path) return c.redirect(path+new URL(c.req.url).search,301);
 }
 await next();
});


const CACHE_CONTROL = "public, s-maxage=43200, stale-while-revalidate=86400";
const HTML_HEADERS = { "content-type": "text/html; charset=utf-8" };
const PAGE_CACHE_VERSION = "v42";
const RECENT_CAMPAIGN_WINDOW_MS = 45 * 86_400_000;

function isRecentCampaignDate(isoDate: string): boolean {
  const ts = Date.parse(isoDate);
  const now = Date.now();
  return Number.isFinite(ts) && ts <= now + 86_400_000 && now - ts <= RECENT_CAMPAIGN_WINDOW_MS;
}

function formatMonthYear(iso?: string): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString("en-US", { month: "long", year: "numeric" })
    : undefined;
}

function parseSourceModels(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function linkHeaders(siteUrl: string): Record<string, string> {
  return {
    link:
      `<${siteUrl}/.well-known/api-catalog>; rel="api-catalog", ` +
      `<${siteUrl}/.well-known/mcp/server-card.json>; rel="mcp-server-card", ` +
      `<${siteUrl}/.well-known/agent-skills/index.json>; rel="agent-skills", ` +
      `<${siteUrl}/auth.md>; rel="auth-md", ` +
      `<${siteUrl}/sitemap.xml>; rel="sitemap"`,
  };
}

function maybeMarkdown(c: Context, html: string, status: 200 | 404 = 200): Response {
  if (acceptsMarkdown(c)) {
    const markdown = htmlToMarkdown(html);
    return c.body(markdown, status, {
      "content-type": "text/markdown; charset=utf-8",
      "x-markdown-tokens": String(markdown.split(/\s+/).length),
    });
  }
  return c.body(html, status, HTML_HEADERS);
}

interface CachedPageResponse {
  html: string;
  status: 200 | 404;
}

/**
 * Render a curated campaign whose affected vehicles do not have corresponding
 * model pages on this site. This keeps the campaign indexable without creating
 * fake or 404ing vehicle links.
 */
export function renderSparseFreshCampaignPage(
  fresh: FreshCampaign,
  siteUrl: string,
  options: {
    googleVerification?: string;
    analyticsToken?: string;
    adsenseClient?: string;
    adsenseSlot?: string;
  } = {},
): CachedPageResponse {
  const componentShort = fresh.component.split(":")[0].trim();
  const title = `${fresh.manufacturer} ${componentShort} Recall (NHTSA #${fresh.campaignNumber}) | Recalled Rides`;
  const heading = `${fresh.manufacturer} ${componentShort} Recall`;
  const campaignUrl = `${siteUrl}/recall/${fresh.campaignNumber}`;
  const descPrefix = `${componentShort} recall from ${fresh.manufacturer}. `;
  const remaining = Math.max(20, 158 - descPrefix.length);
  const descBody = fresh.summary.length > remaining
    ? `${fresh.summary.slice(0, remaining - 3)}...`
    : fresh.summary;
  const description = `${descPrefix}${descBody}`.slice(0, 160);

  const body =
    breadcrumbs([
      { href: "/", label: "Home" },
      { href: `/recall/${fresh.campaignNumber}`, label: `Campaign ${fresh.campaignNumber}` },
    ]) +
    campaignPageTemplate({
      campaign: fresh.campaignNumber,
      component: fresh.component,
      manufacturer: fresh.manufacturer,
      summary: fresh.summary,
      consequence: fresh.consequence,
      remedy: fresh.remedy,
      severity: severityOf(fresh.component),
      reportReceivedDate: fresh.reportReceivedDate,
      isEnriched: false,
      affectedVehicles: [],
      heading,
    }) +
    adSlot({ client: options.adsenseClient, slot: options.adsenseSlot });

  const jsonLd =
    breadcrumbListJsonLd(siteUrl, [
      { name: "Home", item: siteUrl },
      { name: `Campaign ${fresh.campaignNumber}`, item: campaignUrl },
    ]) +
    articleJsonLd({
      headline: title,
      description: fresh.summary.slice(0, 200),
      url: campaignUrl,
      datePublished: fresh.reportReceivedDate,
      dateModified: fresh.reportReceivedDate,
      author: "Recalled Rides",
    });

  return {
    html: layout({
      googleVerification: options.googleVerification,
      analyticsToken: options.analyticsToken,
      title,
      description,
      canonical: campaignUrl,
      ogType: "website",
      ogImage: "/og-image.png",
      body,
      jsonLd,
      adsenseClient: options.adsenseClient,
    }),
    status: 200,
  };
}

/** Normalized campaign-page row shared by the DB path and the curated
 *  FRESH_CAMPAIGNS fallback. */
interface CampaignRow {
  nhtsa_campaign_number: string;
  component: string;
  manufacturer: string | null;
  summary: string;
  consequence: string;
  remedy: string;
  summary_raw?: string;
  consequence_raw?: string;
  remedy_raw?: string;
  source_models?: string | null;
  last_ingested_at?: string | null;
  severity_level: SeverityLevel;
  report_received_date: string | null;
  enriched_at: string | null;
  make_name: string;
  make_slug: string;
  model_name: string;
  model_slug: string;
  year: number;
}

// GET /search — Redirect search queries to browse or search results
pageRoutes.get("/search", (c) => {
  const q = (c.req.query("q") || "").trim();
  if (!q) return c.redirect("/", 302);
  // Redirect to the homepage with the search query — the JS typeahead will handle it
  return c.redirect(`/?q=${encodeURIComponent(q)}`, 302);
});

// GET / — Homepage
pageRoutes.get("/", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const { value: html, hit } = await getCachedOrRender(
    withPageCacheVersion("page:home"),
    86400,
    async () => {
      // All homepage queries run in a single parallel batch — on a cache miss
      // this cuts TTFB by one full D1 round trip (the previous code awaited
      // the ingestion-log query before starting the rest).
      const [
        lastUpdatedResult,
        makesResult,
        statsResult,
        popularModelsResult,
        latestRecallsResult,
      ] = await Promise.all([
        c.env.DB.prepare(
          "SELECT MAX(completed_at) as last_run FROM ingestion_logs WHERE status = 'completed'",
        ).first<{ last_run: string | null }>(),

        c.env.DB.prepare(
          `SELECT m.name, m.slug, COUNT(DISTINCT CASE WHEN r.id IS NOT NULL AND md.vehicle_type='passenger' THEN md.id END) as model_count, COUNT(DISTINCT r.nhtsa_campaign_number) as recall_count
         FROM makes m
         LEFT JOIN models md ON md.make_id = m.id AND md.vehicle_type='passenger'
         LEFT JOIN vehicle_years vy ON vy.model_id = md.id
         LEFT JOIN recalls r ON r.vehicle_year_id = vy.id
         GROUP BY m.id
         ORDER BY m.name`,
        ).all<{ name: string; slug: string; model_count: number; recall_count: number }>(),

        Promise.all([
          c.env.DB.prepare("SELECT COUNT(*) as count FROM recalls").first<{ count: number }>(),
          c.env.DB.prepare("SELECT COUNT(*) as count FROM vehicle_years").first<{ count: number }>(),
          c.env.DB.prepare("SELECT COUNT(*) as count FROM makes").first<{ count: number }>(),
        ]),

        c.env.DB.prepare(
          `SELECT mk.name as make_name,
                mk.slug as make_slug,
                m.name as model_name,
                m.slug as model_slug,
                COUNT(DISTINCT vy.id) as year_count,
                COUNT(DISTINCT r.nhtsa_campaign_number) as recall_count
         FROM models m
         JOIN makes mk ON mk.id = m.make_id
         JOIN vehicle_years vy ON vy.model_id = m.id
         JOIN recalls r ON r.vehicle_year_id = vy.id
         WHERE m.vehicle_type = 'passenger'
         GROUP BY m.id, mk.name, mk.slug, m.name, m.slug
         ORDER BY recall_count DESC, year_count DESC, mk.name, m.name
         LIMIT 12`,
        ).all<{
          make_name: string;
          make_slug: string;
          model_name: string;
          model_slug: string;
          year_count: number;
          recall_count: number;
        }>(),

        c.env.DB.prepare(
          `SELECT r.nhtsa_campaign_number, r.component, r.severity_level,
                r.report_received_date,
                mk.name as make_name, mk.slug as make_slug,
                m.name as model_name, m.slug as model_slug,
                vy.year
         FROM recalls r
         JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
         JOIN models m ON m.id = vy.model_id
         JOIN makes mk ON mk.id = m.make_id
         ORDER BY r.report_received_date DESC
         LIMIT 6`,
        ).all<{
          nhtsa_campaign_number: string;
          component: string;
          severity_level: SeverityLevel;
          report_received_date: string | null;
          make_name: string;
          make_slug: string;
          model_name: string;
          model_slug: string;
          year: number;
        }>(),
      ]);
      const [recallCount, yearCount, makeCount] = statsResult;

      const popularNames = new Set(POPULAR_MAKES.map((n) => n.toUpperCase()));
      const displayMakes = makesResult.results.map(withDisplayMake);
      const popularMakes = displayMakes
        .filter((m) => popularNames.has(m.name.toUpperCase()))
        .slice(0, 6);

      const jsonLd =
        websiteJsonLd(
          siteUrl,
          "Recalled Rides",
          "Search and understand vehicle recalls in plain English. Check if your car has open safety recalls.",
        ) + organizationJsonLd({ name: "Recalled Rides", url: siteUrl });

      const totalRecalls = recallCount?.count ?? 0;
      const totalMakes = makeCount?.count || POPULAR_MAKES.length;
      const coverageLabel = totalRecalls > 0 ? `${totalRecalls.toLocaleString("en-US")} recall records` : "NHTSA recall records";

      return layout({
        googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
        analyticsToken: c.env.CF_ANALYTICS_TOKEN,
        title: "Vehicle Recall Search — Check Your Car Free | Recalled Rides",
        description:
          `Check if your car has open safety recalls. Free NHTSA-sourced lookup covering ${coverageLabel} across ${totalMakes} makes — find safety issues and get repairs, always free.`,
        canonical: siteUrl,
        ogType: "website",
        ogImage: "/og-image.png",
        lastUpdated: formatMonthYear(verifiedTimestamp(lastUpdatedResult?.last_run)),
        body: homeTemplate(displayMakes, {
          recalls: totalRecalls,
          vehicles: yearCount?.count ?? 0,
          makes: totalMakes,
        }, popularMakes, popularModelsResult.results.map(withDisplayMake), latestRecallsResult.results.map(withDisplayMake)),
        jsonLd,
      });
    },
  );
  c.header("Cache-Control", CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, html);
});

// GET /new — Newest recalls, filterable by severity, paginated
const VALID_SEVERITIES = new Set(["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"]);

pageRoutes.get("/new", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const rawSeverity = (c.req.query("severity") || "").toUpperCase();
  const severity = VALID_SEVERITIES.has(rawSeverity) ? rawSeverity : "";
  const rawPage = Number.parseInt(c.req.query("page") || "1", 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;

  const cacheKey = withPageCacheVersion(`page:new:${severity || "all"}:${page}`);
  const { value, hit } = await getCachedOrRender<CachedPageResponse>(
    cacheKey,
    21600,
    async () => {
      const whereSql = severity ? "WHERE m.vehicle_type = 'passenger' AND r.severity_level = ?" : "WHERE m.vehicle_type = 'passenger'";
      const params = severity ? [severity] : [];

      const [lastUpdatedResult, countResult] = await Promise.all([
        c.env.DB.prepare(
          "SELECT MAX(completed_at) as last_run FROM ingestion_logs WHERE status = 'completed'",
        ).first<{ last_run: string | null }>(),
        c.env.DB.prepare(
          `SELECT COUNT(*) as count
           FROM recalls r
           JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
           JOIN models m ON m.id = vy.model_id
           ${whereSql}`,
        ).bind(...params).first<{ count: number }>(),
      ]);

      const totalCount = countResult?.count ?? 0;
      const totalPages = Math.max(1, Math.ceil(totalCount / NEW_RECALLS_PAGE_SIZE));
      if (totalCount > 0 && page > totalPages) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This page could not be found. Browse the latest vehicle recalls on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that page of new recalls.", siteUrl),
          }),
          status: 404,
        };
      }
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * NEW_RECALLS_PAGE_SIZE;

      const recallsResult = await c.env.DB.prepare(
        `SELECT r.nhtsa_campaign_number, r.component, r.severity_level,
                r.report_received_date,
                mk.name as make_name, mk.slug as make_slug,
                m.name as model_name, m.slug as model_slug,
                vy.year, vy.last_ingested_at
         FROM recalls r
         JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
         JOIN models m ON m.id = vy.model_id
         JOIN makes mk ON mk.id = m.make_id
         ${whereSql}
         ORDER BY COALESCE(r.report_received_date, r.created_at) DESC, r.id DESC
         LIMIT ? OFFSET ?`,
      ).bind(...params, NEW_RECALLS_PAGE_SIZE, offset).all<{
        nhtsa_campaign_number: string;
        component: string;
        severity_level: SeverityLevel;
        report_received_date: string | null;
        make_name: string;
        make_slug: string;
        model_name: string;
        model_slug: string;
        year: number;
      }>();
      recallsResult.results = recallsResult.results.map(withDisplayMake);

      const canonicalUrl = severity
        ? `${siteUrl}/new?severity=${encodeURIComponent(severity)}${safePage > 1 ? `&page=${safePage}` : ""}`
        : safePage > 1
          ? `${siteUrl}/new?page=${safePage}`
          : `${siteUrl}/new`;

      const jsonLd = itemListJsonLd(
        "New Recalls",
        recallsResult.results.slice(0, 25).map((r) => ({
          name: `${r.year} ${r.make_name} ${r.model_name} — ${r.component.split(":")[0].trim()}`,
          url: `${siteUrl}/recall/${encodeURIComponent(r.nhtsa_campaign_number)}`,
          description: r.report_received_date ? `Reported to NHTSA ${r.report_received_date}` : "Newly reported NHTSA safety recall",
        })),
        canonicalUrl,
      );

      const lastUpdated = formatMonthYear(verifiedTimestamp(lastUpdatedResult?.last_run));

      const titleSuffix = severity ? ` — ${severity.charAt(0) + severity.slice(1).toLowerCase()}` : "";
      let announcedCampaigns: Array<{
        campaign: string;
        component: string;
        severity_level: SeverityLevel;
        report_received_date: string | null;
        make_name: string;
        model_name: string;
      }> = [];
      if (!severity && safePage === 1) {
        const recentFresh = FRESH_CAMPAIGNS.filter((f) => isRecentCampaignDate(f.reportReceivedDate));
        const existingInDb = new Set<string>(
          recallsResult.results.map((r) => r.nhtsa_campaign_number.toUpperCase()),
        );
        if (recentFresh.length > 0) {
          const placeholders = recentFresh.map(() => "?").join(", ");
          const dbMatches = await c.env.DB.prepare(
            `SELECT DISTINCT UPPER(TRIM(nhtsa_campaign_number)) as campaign
             FROM recalls
             WHERE UPPER(TRIM(nhtsa_campaign_number)) IN (${placeholders})`,
          )
            .bind(...recentFresh.map((f) => f.campaignNumber.toUpperCase()))
            .all<{ campaign: string }>();
          for (const row of dbMatches.results) {
            existingInDb.add(row.campaign);
          }
        }
        announcedCampaigns = recentFresh
          .filter((f) => !existingInDb.has(f.campaignNumber.toUpperCase()))
          .map((f) => ({
            campaign: f.campaignNumber,
            component: f.component,
            severity_level: severityOf(f.component),
            report_received_date: f.reportReceivedDate,
            make_name: displayMakeName(f.vehicles[0]?.make ?? f.manufacturer),
            model_name: f.vehicles[0]?.model ?? "",
          }));
      }

      const body = newRecallsPageTemplate({
        recalls: recallsResult.results,
        severity,
        page: safePage,
        totalPages,
        totalCount,
        announcedCampaigns,
      });

      return {
        html: layout({
          googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
          analyticsToken: c.env.CF_ANALYTICS_TOKEN,
          title: `New Recalls${titleSuffix} — Latest NHTSA Vehicle Safety Recalls | Recalled Rides`,
          description:
            severity
              ? `Recently reported ${severity.toLowerCase()} vehicle safety recalls from NHTSA. Check the newest ${severity.toLowerCase()}-severity recalls and get free repairs at your dealer.`
              : "The newest vehicle safety recalls reported to NHTSA. See what was just announced, filter by severity, and get repairs free at your dealer.",
          canonical: canonicalUrl,
          ogType: "website",
          ogImage: "/og-image.png",
          lastUpdated,
          body,
          jsonLd,
        }),
        status: 200,
      };
    },
    (res) => res.status === 200,
  );

  c.header("Cache-Control", value.status === 404 ? "no-store" : CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  if (value.status === 404) c.header("X-Robots-Tag", "noindex, nofollow");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, value.html, value.status);
});

// GET /about — About page
pageRoutes.get("/about", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const { value: html, hit } = await getCachedOrRender(
    withPageCacheVersion("page:about"),
    86400,
    async () => {
      return layout({
        googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
        analyticsToken: c.env.CF_ANALYTICS_TOKEN,
        title: "About Recalled Rides — Free Vehicle Recall Lookup & Safety Database",
        description:
          "Learn how Recalled Rides sources vehicle recall data from NHTSA and simplifies it into plain English for drivers.",
        canonical: `${siteUrl}/about`,
        ogType: "website",
        ogImage: "/og-image.png",
        body: aboutTemplate(siteUrl, c.env.CONTACT_EMAIL),
        jsonLd:
          organizationJsonLd({ name: "Recalled Rides", url: siteUrl }) +
          `<script type="application/ld+json">${JSON.stringify({
            "@context": "https://schema.org",
            "@type": "AboutPage",
            name: "About Recalled Rides",
            url: `${siteUrl}/about`,
            description: "Learn how Recalled Rides sources vehicle recall data from NHTSA and simplifies it into plain English for drivers.",
          })}</script>`,
      });
    },
  );
  c.header("Cache-Control", CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, html);
});

// GET /privacy — Privacy policy
pageRoutes.get("/privacy", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const { value: html, hit } = await getCachedOrRender(
    withPageCacheVersion("page:privacy"),
    86400,
    async () =>
      layout({
        googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
        analyticsToken: c.env.CF_ANALYTICS_TOKEN,
        title: "Privacy Policy | Recalled Rides",
        description: "How Recalled Rides handles VIN lookups and how recall-alert emails are handled.",
        canonical: `${siteUrl}/privacy`,
        ogType: "website",
        ogImage: "/og-image.png",
        body: privacyPageTemplate(siteUrl),
        jsonLd: organizationJsonLd({ name: "Recalled Rides", url: siteUrl }),
      }),
  );
  c.header("Cache-Control", CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, html);
});

// GET /disclosure — FTC affiliate disclosure
pageRoutes.get("/disclosure", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const { value: html, hit } = await getCachedOrRender(
    withPageCacheVersion("page:disclosure"),
    86400,
    async () =>
      layout({
        googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
        analyticsToken: c.env.CF_ANALYTICS_TOKEN,
        title: "Affiliate Disclosure | Recalled Rides",
        description: "How Recalled Rides makes money: clearly labeled partner links to vehicle-history-report services. Recall data is always free.",
        canonical: `${siteUrl}/disclosure`,
        ogType: "website",
        ogImage: "/og-image.png",
        body: disclosurePageTemplate(c.env.AFFILIATE_PARTNERS),
        jsonLd: organizationJsonLd({ name: "Recalled Rides", url: siteUrl }),
      }),
  );
  c.header("Cache-Control", CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, html);
});

// GET /vin-lookup — VIN Lookup landing page
pageRoutes.get("/vin-lookup", async (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const { value: html, hit } = await getCachedOrRender(
    withPageCacheVersion("page:vin-lookup"),
    86400,
    async () => {
      return layout({
        googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
        analyticsToken: c.env.CF_ANALYTICS_TOKEN,
        title: "Free VIN Recall Check | Recalled Rides",
        description:
          "Look up recalls by VIN. Results may cover the entire model year. Confirm outstanding repairs with NHTSA or your manufacturer.",
        canonical: `${siteUrl}/vin-lookup`,
        ogType: "website",
        ogImage: "/og-image.png",
        body: vinLookupPageTemplate(
          siteUrl,
          (() => {
            const partner = primaryPartner(c.env.AFFILIATE_PARTNERS);
            return partner ? vinReportCta({ partner, variant: "lookup" }) : undefined;
          })(),
        ),
        jsonLd:
          breadcrumbListJsonLd(siteUrl, [
            { name: "Home", item: siteUrl },
            { name: "VIN Lookup", item: `${siteUrl}/vin-lookup` },
          ]) +
          organizationJsonLd({ name: "Recalled Rides", url: siteUrl }),
      });
    },
  );
  c.header("Cache-Control", CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, html);
});

// Service helpers are intentionally noindex; canonical recall pages carry the filing.
pageRoutes.get("/dealers/:makeSlug{[a-z0-9-]+}", async c => {
 const {makeSlug}=c.req.param();
 const make=withDisplayMake(await c.env.DB.prepare('SELECT name FROM makes WHERE slug=?').bind(makeSlug).first<{name:string}>());
 if(!make) return c.notFound();
 const campaign=c.req.query('campaign');
 const recall=campaign ? await c.env.DB.prepare(`SELECT r.remedy_raw FROM recalls r JOIN vehicle_years vy ON vy.id=r.vehicle_year_id JOIN models m ON m.id=vy.model_id JOIN makes mk ON mk.id=m.make_id WHERE mk.slug=? AND r.nhtsa_campaign_number=? LIMIT 1`).bind(makeSlug,campaign).first<{remedy_raw:string}>() : null;
 const siteUrl=c.env.SITE_URL || 'https://recalledrides.com';
 return c.html(layout({googleVerification:c.env.GOOGLE_SITE_VERIFICATION,analyticsToken:c.env.CF_ANALYTICS_TOKEN,title:`${make.name} Recall Service & Dealer Help | Recalled Rides`,canonical:`${siteUrl}/dealers/${makeSlug}`,noIndex:true,ogImage:'/og-image.png',body:`<div id="service">${dealerPageTemplate(make.name,makeSlug,recall ? campaign : undefined,recall?.remedy_raw)}</div>`}));
});

pageRoutes.get("/symptoms", async c => {
 const q=(c.req.query('q') || '').trim().slice(0,160);
 const query=symptomQuery(q);
 const rows=q.length>=3 ? (await c.env.DB.prepare(query.sql).bind(...query.params).all<{campaign:string;component:string;summary:string;vehicles:number}>()).results : [];
 const siteUrl=c.env.SITE_URL || 'https://recalledrides.com';
 const body=`<section class="rr-section-header"><h1>Search Recalls by Symptom</h1><p>Try “steering wheel shakes”, “backup camera blank”, or “engine stalls at stop”. A symptom match is a research lead; confirm your vehicle's recall status by VIN.</p><form action="/symptoms" method="get"><label>What is your vehicle doing? <input name="q" value="${escapeHtml(q)}" minlength="3" maxlength="160" required></label><button class="rr-btn rr-btn--primary">Search Symptoms</button></form></section>${q ? `<p>${rows.length} matching campaigns${rows.length===30 ? ' (showing the newest 30)' : ''}.</p>` : ''}<div class="rr-readout-list">${rows.map(r=>`<article class="rr-readout"><h2><a href="/recall/${encodeURIComponent(r.campaign)}">#${escapeHtml(r.campaign)} — ${escapeHtml(r.component)}</a></h2><p>${escapeHtml(r.summary)}</p><p>${r.vehicles} model-year records</p></article>`).join('')}</div><p><a href="/vin-lookup">Check your VIN →</a></p>`;
 return c.html(layout({googleVerification:c.env.GOOGLE_SITE_VERIFICATION,analyticsToken:c.env.CF_ANALYTICS_TOKEN,title:'Search Vehicle Recalls by Symptom | Recalled Rides',description:'Find safety recall filings by everyday vehicle symptoms, from engine stalls to blank backup cameras.',canonical:`${siteUrl}/symptoms`,noIndex:!!q,ogImage:'/og-image.png',body}));
});

// GET /stats/:makeSlug/:modelSlug — Model reliability scorecard
pageRoutes.get("/stats/:makeSlug{[a-z0-9-]+}/:modelSlug{[a-z0-9-]+}", async (c) => {
  const { makeSlug, modelSlug } = c.req.param();
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";

  const { value, hit } = await getCachedOrRender<CachedPageResponse>(
    withPageCacheVersion(`page:stats:${makeSlug}:${modelSlug}`),
    86400,
    async () => {
      const make = withDisplayMake(await c.env.DB.prepare("SELECT id, name FROM makes WHERE slug = ?")
        .bind(makeSlug)
        .first<{ id: number; name: string }>());
      if (!make) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This vehicle page could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that vehicle manufacturer. It may not be in our database yet.", siteUrl),
          }),
          status: 404,
        };
      }

      const model = await c.env.DB.prepare("SELECT id, name, slug FROM models WHERE make_id = ? AND slug = ?")
        .bind(make.id, modelSlug)
        .first<{ id: number; name: string; slug: string }>();
      if (!model) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This vehicle page could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that model. It may not be in our database yet or might be listed under a different name.", siteUrl),
          }),
          status: 404,
        };
      }

      const [yearStatsResult, componentStatsResult, mostSevereResult, brandAvgResult, freshnessResult] = await Promise.all([
        c.env.DB.prepare(
          `SELECT vy.year,
                COUNT(r.id) as recall_count,
                vy.risk_grade,
                COUNT(CASE WHEN r.severity_level = 'CRITICAL' THEN 1 END) as critical_count,
                COUNT(CASE WHEN r.severity_level = 'HIGH' THEN 1 END) as high_count
         FROM vehicle_years vy
         LEFT JOIN recalls r ON r.vehicle_year_id = vy.id
         WHERE vy.model_id = ?
         GROUP BY vy.year, vy.risk_grade
         ORDER BY vy.year DESC`
        )
          .bind(model.id)
          .all<{ year: number; recall_count: number; risk_grade: string | null; critical_count: number; high_count: number }>(),

        c.env.DB.prepare(
          `SELECT UPPER(TRIM(CASE WHEN INSTR(r.component, ':') > 0 THEN SUBSTR(r.component, 1, INSTR(r.component, ':') - 1) ELSE r.component END)) as name,
                COUNT(DISTINCT r.nhtsa_campaign_number) as count
         FROM recalls r
         JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
         WHERE vy.model_id = ?
         GROUP BY 1
         ORDER BY count DESC
         LIMIT 10`
        )
          .bind(model.id)
          .all<{ name: string; count: number }>(),

        c.env.DB.prepare(
          `SELECT vy.year, r.nhtsa_campaign_number, r.component, r.severity_level,
                COALESCE(r.summary_enriched, r.summary_raw) as summary
         FROM recalls r
         JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
         WHERE vy.model_id = ? AND r.severity_level IN ('CRITICAL', 'HIGH')
         ORDER BY vy.year DESC
         LIMIT 5`
        )
          .bind(model.id)
          .all<{ year: number; nhtsa_campaign_number: string; component: string; severity_level: SeverityLevel; summary: string }>(),

        c.env.DB.prepare(
          `SELECT AVG(recall_count) as avg FROM (
            SELECT COUNT(r.id) as recall_count
            FROM vehicle_years vy
            LEFT JOIN recalls r ON r.vehicle_year_id = vy.id
            JOIN models m ON m.id = vy.model_id
            WHERE m.make_id = ?
            GROUP BY vy.id
          )`
        )
          .bind(make.id)
          .first<{ avg: number | null }>(),

        c.env.DB.prepare(
          `SELECT MAX(last_ingested_at) as latest
           FROM vehicle_years
           WHERE model_id = ? AND julianday(last_ingested_at) <= julianday('now')`
        )
          .bind(model.id)
          .first<{ latest: string | null }>(),
      ]);

      const yearStats = yearStatsResult.results.map(y => ({ ...y, risk_grade: gradeForCounts(y.recall_count, y.critical_count, y.high_count) }));

      const totalRecalls = yearStats.reduce((sum, y) => sum + y.recall_count, 0);
      const brandAvgRecalls = brandAvgResult?.avg ?? 0;

      const recalledYears = yearStats.filter((y) => y.recall_count > 0);
      const bestYears = [...recalledYears]
        .sort((a, b) => a.recall_count - b.recall_count || b.year - a.year)
        .slice(0, 3);
      const worstYears = [...recalledYears]
        .sort((a, b) => b.recall_count - a.recall_count || b.year - a.year)
        .slice(0, 3);
      const lastIngested = verifiedTimestamp(freshnessResult?.latest);

      const crumbs = breadcrumbs([
        { href: "/", label: "Home" },
        { href: `/${makeSlug}`, label: make.name },
        { href: `/${makeSlug}/${modelSlug}`, label: model.name },
        { href: `/stats/${makeSlug}/${modelSlug}`, label: "Statistics" },
      ]);

      const body =
        crumbs +
        modelStatsPageTemplate({
          make: make.name,
          makeSlug,
          model: model.name,
          modelSlug,
          yearStats,
          componentStats: componentStatsResult.results,
          mostSevereRecalls: mostSevereResult.results,
          bestYears,
          worstYears,
          brandAvgRecalls,
          totalRecalls,
          buyerCardHtml: buyingUsedCard({partner: primaryPartner(c.env.AFFILIATE_PARTNERS),make:make.name,model:model.name,recallCount:totalRecalls,placement:"stats"}),
        }) + adSlot({ client: c.env.ADSENSE_CLIENT || undefined, slot: c.env.ADSENSE_SLOT || undefined });

      const statsUrl = `${siteUrl}/stats/${makeSlug}/${modelSlug}`;

      return {
        html: layout({
          googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
          analyticsToken: c.env.CF_ANALYTICS_TOKEN,
          title: `${make.name} ${model.name} Recall Statistics & Reliability Scorecard | Recalled Rides`,
          description: `Original analysis: ${totalRecalls} total recalls across ${yearStats.length} years. Best and worst years, common components, and risk grades for the ${make.name} ${model.name}.`,
          canonical: statsUrl,
          dateModified: lastIngested,
          ogType: "website",
          ogImage: "/og-image.png",
          lastUpdated: formatMonthYear(lastIngested),
          body,
          jsonLd:
            breadcrumbListJsonLd(siteUrl, [
              { name: "Home", item: siteUrl },
              { name: make.name, item: `${siteUrl}/${makeSlug}` },
              { name: model.name, item: `${siteUrl}/${makeSlug}/${modelSlug}` },
              { name: "Statistics", item: statsUrl },
            ]) +
            articleJsonLd({
              headline: `${make.name} ${model.name} Recall Statistics & Reliability Analysis`,
              description: `Original analysis of ${totalRecalls} recalls across ${yearStats.length} model years. Includes risk grades, best and worst years, and common failure components.`,
              url: statsUrl,
              author: "Recalled Rides",
            }) +
            organizationJsonLd({ name: "Recalled Rides", url: siteUrl }),
          adsenseClient: c.env.ADSENSE_CLIENT || undefined,
        }),
        status: 200,
      };
    },
    (res) => res.status === 200,
  );
  c.header("Cache-Control", value.status === 404 ? "no-store" : CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  if (value.status === 404) c.header("X-Robots-Tag", "noindex, nofollow");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, value.html, value.status);
});

// GET /:makeSlug/:componentSlug-recalls — Make-level component aggregation
function makeComponentTitle(make: string, component: string): string {
  const full = `${make} ${titleCase(component)} Recalls by Model & Year | Recalled Rides`;
  return full.length <= 66 ? full : `${make} ${titleCase(component)} Recalls | Recalled Rides`;
}

// The suffix must live inside the regex: Hono ignores a literal after `{...}` in the
// same segment, which let every /make/<component>-recalls URL fall through to the model route.
pageRoutes.get("/:makeSlug{[a-z0-9-]+}/:componentPath{[a-z0-9-]+-recalls}", async (c) => {
  const { makeSlug, componentPath } = c.req.param();
  const componentSlug = componentPath.slice(0, -"-recalls".length);
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";

  const { value, hit } = await getCachedOrRender<CachedPageResponse>(
    withPageCacheVersion(`page:make-component:${makeSlug}:${componentSlug}`),
    86400,
    async () => {
      const make = withDisplayMake(await c.env.DB.prepare("SELECT id, name, slug FROM makes WHERE slug = ?")
        .bind(makeSlug)
        .first<{ id: number; name: string; slug: string }>());
      if (!make) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This vehicle page could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that vehicle manufacturer. It may not be in our database yet.", siteUrl),
          }),
          status: 404,
        };
      }

      const primaryComponentSql = `UPPER(TRIM(CASE WHEN INSTR(r.component, ':') > 0 THEN SUBSTR(r.component, 1, INSTR(r.component, ':') - 1) ELSE r.component END))`;
      const componentsResult = await c.env.DB.prepare(
        `SELECT ${primaryComponentSql} as name,
              COUNT(DISTINCT r.nhtsa_campaign_number) as count
       FROM recalls r
       JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
       JOIN models m ON m.id = vy.model_id
       WHERE m.make_id = ? AND m.vehicle_type = 'passenger'
       GROUP BY 1
       ORDER BY count DESC`
      )
        .bind(make.id)
        .all<{ name: string; count: number }>();

      const matched = componentsResult.results.find((row) => slugify(row.name) === componentSlug);

      if (!matched) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "No recalls match this component for this manufacturer. Try browsing by model instead. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("No recalls match this component for this manufacturer. Try browsing by model instead.", siteUrl),
          }),
          status: 404,
        };
      }

      // Filter in SQL so large makes don't pull every recall row into the Worker.
      const recallsResult = await c.env.DB.prepare(
        `SELECT m.name as model_name, m.slug as model_slug, vy.year, vy.last_ingested_at,
              r.nhtsa_campaign_number, r.component, r.severity_level,
              COALESCE(r.summary_enriched, r.summary_raw) as summary,
              r.report_received_date
       FROM recalls r
       JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
       JOIN models m ON m.id = vy.model_id
       WHERE m.make_id = ? AND m.vehicle_type = 'passenger' AND ${primaryComponentSql} = ?
       ORDER BY r.report_received_date DESC, r.nhtsa_campaign_number, m.name, vy.year DESC`
      )
        .bind(make.id, matched.name)
        .all<{
          model_name: string;
          model_slug: string;
          year: number;
          last_ingested_at: string | null;
          nhtsa_campaign_number: string;
          component: string;
          severity_level: SeverityLevel;
          summary: string;
          report_received_date: string | null;
        }>();

      // One entry per campaign: a campaign filed against several model-years is one recall.
      const campaignMap = new Map<string, MakeComponentCampaign>();
      const modelYearSet = new Set<string>();
      const years: number[] = [];
      for (const r of recallsResult.results) {
        let campaign = campaignMap.get(r.nhtsa_campaign_number);
        if (!campaign) {
          campaign = {
            nhtsa_campaign_number: r.nhtsa_campaign_number,
            severity_level: r.severity_level,
            summary: r.summary ?? "",
            report_received_date: r.report_received_date,
            vehicles: [],
          };
          campaignMap.set(r.nhtsa_campaign_number, campaign);
        }
        if (!campaign.vehicles.some((v) => v.model_slug === r.model_slug && v.year === r.year)) {
          campaign.vehicles.push({ model_name: r.model_name, model_slug: r.model_slug, year: r.year });
        }
        const key = `${r.model_slug}-${r.year}`;
        if (!modelYearSet.has(key)) {
          modelYearSet.add(key);
          years.push(r.year);
        }
      }
      const campaigns = [...campaignMap.values()];
      const componentName = matched.name;
      const lastIngested = recallsResult.results
        .map((r) => verifiedTimestamp(r.last_ingested_at))
        .filter((d): d is string => Boolean(d))
        .sort()
        .at(-1);

      const severityBreakdown: Record<SeverityLevel, number> = {
        CRITICAL: 0,
        HIGH: 0,
        MEDIUM: 0,
        LOW: 0,
        UNKNOWN: 0,
      };
      for (const campaign of campaigns) {
        severityBreakdown[campaign.severity_level]++;
      }

      const totalModelYears = modelYearSet.size;
      const yearRange = years.length > 0 ? `${Math.min(...years)}–${Math.max(...years)}` : "—";

      const otherComponents = componentsResult.results
        .filter((row) => slugify(row.name) !== componentSlug && slugify(row.name) !== "")
        .map((row) => ({ name: row.name, slug: slugify(row.name), count: row.count }));

      const crumbs = breadcrumbs([
        { href: "/", label: "Home" },
        { href: `/${makeSlug}`, label: make.name },
        { href: `/${makeSlug}/${componentSlug}-recalls`, label: `${titleCase(componentName)} Recalls` },
      ]);

      const body =
        crumbs +
        makeComponentPageTemplate({
          make: make.name,
          makeSlug,
          component: componentName,
          componentSlug,
          campaigns,
          totalModelYears,
          yearRange,
          severityBreakdown,
          otherComponents,
        });

      const pageUrl = `${siteUrl}/${makeSlug}/${componentSlug}-recalls`;

      return {
        html: layout({
          googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
          analyticsToken: c.env.CF_ANALYTICS_TOKEN,
          title: makeComponentTitle(make.name, componentName),
          description: `${campaigns.length} ${titleCase(componentName).toLowerCase()} recall campaign${campaigns.length === 1 ? "" : "s"} for ${make.name} vehicles, covering ${totalModelYears} model-years from ${yearRange}. Plain-English summaries from NHTSA filings.`,
          canonical: pageUrl,
          dateModified: lastIngested,
          ogType: "website",
          ogImage: "/og-image.png",
          lastUpdated: formatMonthYear(lastIngested),
          body,
          jsonLd:
            breadcrumbListJsonLd(siteUrl, [
              { name: "Home", item: siteUrl },
              { name: make.name, item: `${siteUrl}/${makeSlug}` },
              { name: `${titleCase(componentName)} Recalls`, item: pageUrl },
            ]) +
            organizationJsonLd({ name: "Recalled Rides", url: siteUrl }),
        }),
        status: 200,
      };
    },
    (res) => res.status === 200,
  );
  c.header("Cache-Control", value.status === 404 ? "no-store" : CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  if (value.status === 404) c.header("X-Robots-Tag", "noindex, nofollow");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, value.html, value.status);
});

// GET /vin/:vin — VIN lookup (results page, never edge-cached or indexed)
pageRoutes.get("/vin/:vin", async (c) => {
  const { vin } = c.req.param();
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";

  c.header("Cache-Control", "private, no-store");
  c.header("X-Robots-Tag", "noindex, nofollow");

  const validation = validateVin(vin);
  if (!validation.valid) {
    return c.html(
      layout({
        googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
        analyticsToken: c.env.CF_ANALYTICS_TOKEN,
        title: "Invalid VIN — Recalled Rides",
        description: "Please enter a valid 17-character VIN to look up vehicle recalls.",
        noIndex: true,
        ogImage: "/og-image.png",
        body: `
          <div class="rr-empty">
            <h1 class="rr-empty__title">Invalid VIN</h1>
            <p class="rr-empty__text">${escapeHtml(validation.error || "Please enter a valid 17-character VIN.")}</p>
            <a href="/" class="rr-empty__action">Browse All Makes</a>
          </div>
        `,
      }),
      400,
    );
  }

  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));

  try {
    const sessionTs = c.env.NHTSA_VIN_SESSION_TS;
    const sessionKey = c.env.NHTSA_VIN_SESSION_KEY;
    const normalizedVin = vin.trim().toUpperCase();
    const result = await fetchRecallsByVin(normalizedVin, sessionTs, sessionKey);
    const { vehicle, recalls, recallsCount } = result;
    const makeDisplay = displayMakeName(vehicle.make);
    const makeSlug = slugify(vehicle.make);

    const topSeverity = recalls.length > 0 ? classifySeverity(recalls[0].Component) : null;
    const displayCount = recallsCount > 0 ? recallsCount : recalls.length;

    const title =
      displayCount > 0
        ? `${displayCount} Recalls for ${vehicle.year} ${makeDisplay} ${vehicle.model} (VIN: ${normalizedVin}) | Recalled Rides`
        : `VIN Lookup — ${vehicle.year} ${makeDisplay} ${vehicle.model} | Recalled Rides`;

    const description =
      displayCount > 0
        ? `${displayCount} safety recall${displayCount !== 1 ? "s" : ""} found for ${vehicle.year} ${makeDisplay} ${vehicle.model} (VIN ${normalizedVin}). Check details and get free repairs.`
        : `VIN decoded as ${vehicle.year} ${makeDisplay} ${vehicle.model}. No recalls on file from NHTSA, but always confirm with your dealer.`;

    const recallViews = recalls.map((r) => ({
      id: 0,
      nhtsa_campaign_number: r.NHTSACampaignNumber,
      component: r.Component,
      manufacturer: r.Manufacturer,
      summary_raw: r.Summary,
      consequence_raw: r.Consequence,
      remedy_raw: r.Remedy,
      summary_enriched: null,
      consequence_enriched: null,
      remedy_enriched: null,
      severity_level: classifySeverity(r.Component),
      report_received_date: r.ReportReceivedDate || null,
      enriched_at: null,
    }));

    const checklistHtml = printChecklist(`${vehicle.year} ${makeDisplay} ${vehicle.model}`, recallViews.map(r => ({ campaign: r.nhtsa_campaign_number, component: r.component, remedy: r.remedy_raw })));
    const cards = recallViews.map(r => recallCard(r, makeSlug)).join("");

    const partner = primaryPartner(c.env.AFFILIATE_PARTNERS);
    const body = vinPageTemplate({
      checklistHtml,
      vin: normalizedVin,
      make: makeDisplay,
      model: vehicle.model,
      year: vehicle.year,
      bodyClass: vehicle.bodyClass,
      vehicleType: vehicle.vehicleType,
      recallCount: displayCount,
      topSeverity,
      cards,
      affiliateCtaHtml: partner
        ? vinReportCta({ partner, variant: "vin" })
        : undefined,
      alertSignupHtml: alertSignup({
        make: makeDisplay,
        makeSlug,
        model: vehicle.model,
        modelSlug: slugify(vehicle.model),
        year: String(vehicle.year),
        turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || undefined,
        source: "vin-page",
      }),
    });

    const html = layout({
      googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
      analyticsToken: c.env.CF_ANALYTICS_TOKEN,
      title,
      description,
      noIndex: true,
      ogType: "website",
      ogImage: "/og-image.png",
      body,
    });

    return maybeMarkdown(c, html, 200);
  } catch (err) {
    const html = layout({
      googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
      analyticsToken: c.env.CF_ANALYTICS_TOKEN,
      title: "VIN Not Found — Recalled Rides",
      description: "We couldn't decode this VIN. Please check the number and try again.",
      noIndex: true,
      ogImage: "/og-image.png",
      body: `
        <div class="rr-empty">
          <h1 class="rr-empty__title">VIN Not Found</h1>
          <p class="rr-empty__text">${escapeHtml(err instanceof Error ? err.message : "We couldn't decode this VIN.")}</p>
          <a href="/" class="rr-empty__action">Browse All Makes</a>
        </div>
      `,
    });

    return maybeMarkdown(c, html, 404);
  }
});

// GET /recall/:campaignNumber — Campaign detail page.
// Placed before /:makeSlug/:modelSlug so lowercase URLs (e.g. /recall/24v653000)
// match this handler and 301-redirect to canonical uppercase instead of 404ing.
// Primary source: the recalls table (DB). For the newest NHTSA campaigns that
// the daily delta ingestion has not saved yet, falls back to the curated
// FRESH_CAMPAIGNS source (verified NHTSA data) so the pages are indexable
// immediately. Once a campaign is ingested, the DB row wins.
pageRoutes.get("/recall/:campaignNumber{[A-Za-z0-9]+}", async (c) => {
  const { campaignNumber } = c.req.param();
  if (campaignNumber !== campaignNumber.toUpperCase()) {
    return c.redirect(`/recall/${campaignNumber.toUpperCase()}${new URL(c.req.url).search}`, 301);
  }
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";

  const { value, hit } = await getCachedOrRender<CachedPageResponse>(
    withPageCacheVersion(`page:campaign:${campaignNumber}`),
    86400,
    async () => {
      const recallsResult = await c.env.DB.prepare(
        `SELECT r.id, r.nhtsa_campaign_number, r.component, r.manufacturer,
              r.summary_raw, r.consequence_raw, r.remedy_raw, r.source_models,
              COALESCE(r.summary_enriched, r.summary_raw) as summary,
              COALESCE(r.consequence_enriched, r.consequence_raw) as consequence,
              COALESCE(r.remedy_enriched, r.remedy_raw) as remedy,
              r.severity_level, r.report_received_date, r.enriched_at,
              m.name as make_name, m.slug as make_slug,
              md.name as model_name, md.slug as model_slug,
              vy.year, vy.last_ingested_at
       FROM recalls r
       JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
       JOIN models md ON md.id = vy.model_id
       JOIN makes m ON m.id = md.make_id
       WHERE r.nhtsa_campaign_number = ?
       ORDER BY vy.year DESC`,
      )
        .bind(campaignNumber)
        .all<CampaignRow>();

      let rows = recallsResult.results;
      let freshCampaign: FreshCampaign | undefined;

      // Curated fallback for brand-new campaigns not yet ingested.
      if (rows.length === 0) {
        const fresh = getFreshCampaign(campaignNumber);
        freshCampaign = fresh;
        if (fresh) {
          rows = fresh.vehicles.map((v) => ({
            nhtsa_campaign_number: fresh.campaignNumber,
            component: fresh.component,
            manufacturer: fresh.manufacturer,
            summary: fresh.summary,
            consequence: fresh.consequence,
            remedy: fresh.remedy,
            severity_level: severityOf(fresh.component),
            report_received_date: fresh.reportReceivedDate,
            enriched_at: null,
            make_name: v.make,
            make_slug: v.makeSlug,
            model_name: v.model,
            model_slug: v.modelSlug,
            year: v.year,
          }));
        }
      }

      // A curated campaign can be valid even when this site has no matching
      // model pages (for example Volvo Trucks VNL/VNR). Render it without
      // affected-vehicle links rather than falling through to the generic 404.
      if (rows.length === 0 && freshCampaign) {
        return renderSparseFreshCampaignPage(freshCampaign, siteUrl, {
          googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
          analyticsToken: c.env.CF_ANALYTICS_TOKEN,
          adsenseClient: c.env.ADSENSE_CLIENT || undefined,
          adsenseSlot: c.env.ADSENSE_SLOT || undefined,
        });
      }

      if (rows.length === 0) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This recall campaign could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that recall campaign number. It may have been updated or merged with another campaign.", siteUrl),
          }),
          status: 404,
        };
      }

      rows = rows.map(withDisplayMake);
      const primaryRecall = rows[0];
      const campaignModified = rows.map(row=>verifiedTimestamp(row.last_ingested_at)).filter((date): date is string => Boolean(date)).sort().at(-1);
      const componentShort = primaryRecall.component.split(":")[0].trim();
      const primaryYears = rows.filter(r => r.make_slug === primaryRecall.make_slug && r.model_slug === primaryRecall.model_slug).map(r => r.year);
      const minYear = Math.min(...primaryYears), maxYear = Math.max(...primaryYears);
      const yearRange = minYear === maxYear ? String(minYear) : `${minYear}–${maxYear}`;
      const title = `Recall #${primaryRecall.nhtsa_campaign_number}: ${yearRange} ${primaryRecall.make_name} ${primaryRecall.model_name} ${componentShort} | Recalled Rides`;
      const heading = `NHTSA Recall #${primaryRecall.nhtsa_campaign_number} — ${primaryRecall.make_name} ${primaryRecall.model_name} ${componentShort}`;

      // Build description max 160 chars — component name trimmed, summary truncated
      const descPrefix = `${primaryRecall.year} ${primaryRecall.make_name} ${primaryRecall.model_name} ${componentShort} recall: `;
      const remaining = 158 - descPrefix.length;
      let descBody = primaryRecall.summary.length > remaining ? primaryRecall.summary.slice(0, remaining - 3) + "..." : primaryRecall.summary;
      let description = descPrefix + descBody;
      if (description.length > 160) {
        const trunc = description.lastIndexOf(" ", 157);
        description = description.slice(0, trunc) + ".";
      }

      const affectedVehicles = rows.map((r) => ({
        make: r.make_name,
        makeSlug: r.make_slug,
        model: r.model_name,
        modelSlug: r.model_slug,
        year: r.year,
      }));

      const crumbs = breadcrumbs([
        { href: "/", label: "Home" },
        { href: `/${primaryRecall.make_slug}`, label: primaryRecall.make_name },
        { href: `/${primaryRecall.make_slug}/${primaryRecall.model_slug}`, label: primaryRecall.model_name },
        { href: `/${primaryRecall.make_slug}/${primaryRecall.model_slug}/${primaryRecall.year}`, label: String(primaryRecall.year) },
        { href: `/recall/${primaryRecall.nhtsa_campaign_number}`, label: `Campaign ${primaryRecall.nhtsa_campaign_number}` },
      ]);

      const body = crumbs + campaignPageTemplate({
        campaign: primaryRecall.nhtsa_campaign_number,
        component: primaryRecall.component,
        manufacturer: primaryRecall.manufacturer,
        summary: primaryRecall.summary,
        consequence: primaryRecall.consequence,
        remedy: primaryRecall.remedy,
        severity: primaryRecall.severity_level,
        reportReceivedDate: primaryRecall.report_received_date,
        isEnriched: !!primaryRecall.enriched_at,
        affectedVehicles,
        heading,
        original: { summary: primaryRecall.summary_raw ?? primaryRecall.summary, consequence: primaryRecall.consequence_raw ?? primaryRecall.consequence, remedy: primaryRecall.remedy_raw ?? primaryRecall.remedy },
        sourceModels: [...new Set(rows.flatMap(r => parseSourceModels(r.source_models)))],
      }) + adSlot({ client: c.env.ADSENSE_CLIENT || undefined, slot: c.env.ADSENSE_SLOT || undefined });

      const campaignUrl = `${siteUrl}/recall/${primaryRecall.nhtsa_campaign_number}`;
      const jsonLd =
        faqPageJsonLd(
          [{
            campaign: primaryRecall.nhtsa_campaign_number,
            component: primaryRecall.component,
            make: primaryRecall.make_name,
            model: primaryRecall.model_name,
            year: String(primaryRecall.year),
            summary: primaryRecall.summary,
            consequence: primaryRecall.consequence,
            remedy: primaryRecall.remedy,
            reportReceivedDate: primaryRecall.report_received_date,
          }],
          campaignUrl,
          primaryRecall.enriched_at ?? primaryRecall.report_received_date ?? undefined,
        ) +
        breadcrumbListJsonLd(siteUrl, [
          { name: "Home", item: siteUrl },
          { name: primaryRecall.make_name, item: `${siteUrl}/${primaryRecall.make_slug}` },
          { name: primaryRecall.model_name, item: `${siteUrl}/${primaryRecall.make_slug}/${primaryRecall.model_slug}` },
          { name: String(primaryRecall.year), item: `${siteUrl}/${primaryRecall.make_slug}/${primaryRecall.model_slug}/${primaryRecall.year}` },
          { name: `Campaign ${primaryRecall.nhtsa_campaign_number}`, item: campaignUrl },
        ]) +
        articleJsonLd({
          headline: title,
          description: primaryRecall.summary.slice(0, 200),
          url: campaignUrl,
          datePublished: primaryRecall.report_received_date ?? undefined,
          dateModified: primaryRecall.enriched_at ?? primaryRecall.report_received_date ?? undefined,
          author: "Recalled Rides",
        });

      return {
        html: layout({
          googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
          analyticsToken: c.env.CF_ANALYTICS_TOKEN,
          title,
          description,
          canonical: campaignUrl,
          dateModified: campaignModified,
          ogType: "website",
          ogImage: "/og-image.png",
          lastUpdated: formatMonthYear(campaignModified),
          body,
          jsonLd,
          adsenseClient: c.env.ADSENSE_CLIENT || undefined,
        }),
        status: 200,
      };
    },
    (res) => res.status === 200,
  );

  c.header("Cache-Control", value.status === 404 ? "no-store" : CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  if (value.status === 404) c.header("X-Robots-Tag", "noindex, nofollow");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, value.html, value.status);
});

// GET /:makeSlug — Make landing page
pageRoutes.get("/:makeSlug{[a-z0-9-]+}", async (c) => {
  const { makeSlug } = c.req.param();
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";

  const { value, hit } = await getCachedOrRender<CachedPageResponse>(
    withPageCacheVersion(`page:make:${makeSlug}`),
    86400,
    async () => {
      const make = withDisplayMake(await c.env.DB.prepare("SELECT id, name, slug FROM makes WHERE slug = ?")
        .bind(makeSlug)
        .first<{ id: number; name: string; slug: string }>());
      if (!make) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This vehicle page could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that vehicle manufacturer. It may not be in our database yet.", siteUrl),
          }),
          status: 404,
        };
      }

      const [models, components] = await Promise.all([
        c.env.DB.prepare(
          `SELECT m.name, m.slug,
                MIN(CASE WHEN r.id IS NOT NULL THEN vy.year END) as min_year, MAX(CASE WHEN r.id IS NOT NULL THEN vy.year END) as max_year,
                COUNT(DISTINCT r.nhtsa_campaign_number) as recall_count
         FROM models m
         LEFT JOIN vehicle_years vy ON vy.model_id = m.id
         LEFT JOIN recalls r ON r.vehicle_year_id = vy.id
         WHERE m.make_id = ? AND m.vehicle_type='passenger'
         GROUP BY m.id
         HAVING COUNT(r.id) > 0
         ORDER BY m.name`,
        )
          .bind(make.id)
          .all<{ name: string; slug: string; min_year: number | null; max_year: number | null; recall_count: number }>(),

        c.env.DB.prepare(
          `SELECT UPPER(TRIM(CASE WHEN INSTR(r.component, ':') > 0 THEN SUBSTR(r.component, 1, INSTR(r.component, ':') - 1) ELSE r.component END)) as name,
                  COUNT(DISTINCT r.nhtsa_campaign_number) as count
           FROM recalls r
           JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
           JOIN models m ON m.id = vy.model_id
           WHERE m.make_id = ? AND m.vehicle_type='passenger'
           GROUP BY 1
           ORDER BY count DESC
           LIMIT 12`,
        )
          .bind(make.id)
          .all<{ name: string; count: number }>(),
      ]);

      const crumbs = breadcrumbs([
        { href: "/", label: "Home" },
        { href: `/${makeSlug}`, label: make.name },
      ]);
      const body = crumbs + makePageTemplate(make.name, make.slug, models.results, components.results);
      const freshness = await c.env.DB.prepare(`SELECT MAX(vy.last_ingested_at) as latest FROM vehicle_years vy JOIN models m ON m.id=vy.model_id WHERE m.make_id=? AND julianday(vy.last_ingested_at) <= julianday('now')`).bind(make.id).first<{latest:string|null}>();
      const makeLastModified = verifiedTimestamp(freshness?.latest);

      return {
        html: layout({
          googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
          analyticsToken: c.env.CF_ANALYTICS_TOKEN,
          title: `${make.name} Recalls & Safety Issues by Model | Recalled Rides`,
          description: `Check ${make.name} vehicle recalls by model — ${models.results.filter(m => m.recall_count > 0).length} models with active safety issues. Find your ${make.name}, see the risks, and get free repairs at your dealer.`,
          canonical: `${siteUrl}/${makeSlug}`,
          dateModified: makeLastModified,
          ogType: "website",
          ogImage: "/og-image.png",
          lastUpdated: formatMonthYear(makeLastModified),
          body,
          jsonLd:
            breadcrumbListJsonLd(siteUrl, [
              { name: "Home", item: siteUrl },
              { name: make.name, item: `${siteUrl}/${makeSlug}` },
            ]) +
            itemListJsonLd(
              `${make.name} Models`,
              models.results.map((m) => ({
                name: m.name,
                url: `${siteUrl}/${makeSlug}/${m.slug}`,
                description:
                  m.recall_count > 0 ? `${m.recall_count} recall${m.recall_count !== 1 ? "s" : ""}` : undefined,
              })),
              `${siteUrl}/${makeSlug}`,
            ),
        }),
        status: 200,
      };
    },
    (res) => res.status === 200,
  );
  c.header("Cache-Control", value.status === 404 ? "no-store" : CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  if (value.status === 404) c.header("X-Robots-Tag", "noindex, nofollow");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, value.html, value.status);
});

// GET /:makeSlug/:modelSlug — Model landing page
pageRoutes.get("/:makeSlug{[a-z0-9-]+}/:modelSlug{[a-z0-9-]+}", async (c) => {
  const { makeSlug, modelSlug } = c.req.param();
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";

  const { value, hit } = await getCachedOrRender<CachedPageResponse>(
    withPageCacheVersion(`page:model:${makeSlug}:${modelSlug}`),
    86400,
    async () => {
      const make = withDisplayMake(await c.env.DB.prepare("SELECT id, name FROM makes WHERE slug = ?")
        .bind(makeSlug)
        .first<{ id: number; name: string }>());
      if (!make) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This vehicle page could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that vehicle manufacturer. It may not be in our database yet.", siteUrl),
          }),
          status: 404,
        };
      }

      const model = await c.env.DB.prepare("SELECT id, name, slug FROM models WHERE make_id = ? AND slug = ?")
        .bind(make.id, modelSlug)
        .first<{ id: number; name: string; slug: string }>();
      if (!model) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This vehicle page could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that model. It may not be in our database yet or might be listed under a different name.", siteUrl),
          }),
          status: 404,
        };
      }

      const [years, componentStatsResult, notableRecallsResult, lastIngestedResult, distinctCampaignsResult] = await Promise.all([
        c.env.DB.prepare(
          `SELECT vy.year,
                COUNT(r.id) as recall_count,
                vy.risk_grade,
                vy.risk_score,
                SUM(CASE WHEN r.severity_level = 'CRITICAL' THEN 1 ELSE 0 END) as critical_count,
                SUM(CASE WHEN r.severity_level = 'HIGH' THEN 1 ELSE 0 END) as high_count,
                CASE MIN(CASE r.severity_level
                  WHEN 'CRITICAL' THEN 1
                  WHEN 'HIGH' THEN 2
                  WHEN 'MEDIUM' THEN 3
                  WHEN 'LOW' THEN 4
                  ELSE 5
                END)
                  WHEN 1 THEN 'CRITICAL'
                  WHEN 2 THEN 'HIGH'
                  WHEN 3 THEN 'MEDIUM'
                  WHEN 4 THEN 'LOW'
                  ELSE NULL
                END as highest_severity
         FROM vehicle_years vy
         LEFT JOIN recalls r ON r.vehicle_year_id = vy.id
         WHERE vy.model_id = ?
         GROUP BY vy.year, vy.risk_grade, vy.risk_score
         ORDER BY vy.year DESC`,
        )
          .bind(model.id)
          .all<{ year: number; recall_count: number; risk_grade: string | null; risk_score: number | null; highest_severity: SeverityLevel | null; critical_count: number; high_count: number }>(),

        // COUNT(DISTINCT campaign), not COUNT(*) — a campaign spanning several years
        // would otherwise inflate a component's count (and could misrank it as the
        // model's top issue) the same way the row-count total did.
        c.env.DB.prepare(
          `SELECT UPPER(TRIM(CASE WHEN INSTR(r.component, ':') > 0 THEN SUBSTR(r.component, 1, INSTR(r.component, ':') - 1) ELSE r.component END)) as name,
                COUNT(DISTINCT r.nhtsa_campaign_number) as count
         FROM recalls r
         JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
         WHERE vy.model_id = ?
         GROUP BY 1
         ORDER BY count DESC
         LIMIT 3`,
        )
          .bind(model.id)
          .all<{ name: string; count: number }>(),

        // MIN(severity_level) would compare the labels lexicographically, not by
        // actual severity (e.g. a group containing both MEDIUM and LOW rows would
        // resolve to "LOW"). Rank numerically first, same as the per-year query.
        c.env.DB.prepare(
          `SELECT r.nhtsa_campaign_number as campaign,
                MIN(r.component) as component,
                CASE MIN(CASE r.severity_level
                  WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 WHEN 'LOW' THEN 4 ELSE 5
                END)
                  WHEN 1 THEN 'CRITICAL' WHEN 2 THEN 'HIGH' WHEN 3 THEN 'MEDIUM' WHEN 4 THEN 'LOW' ELSE 'UNKNOWN'
                END as severity_level,
                MIN(r.report_received_date) as report_received_date,
                MIN(COALESCE(r.summary_enriched, r.summary_raw)) as summary,
                GROUP_CONCAT(DISTINCT vy.year) as years_csv
         FROM recalls r
         JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
         WHERE vy.model_id = ?
         GROUP BY r.nhtsa_campaign_number
         ORDER BY
           MIN(CASE r.severity_level
             WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 WHEN 'LOW' THEN 4 ELSE 5
           END) ASC,
           report_received_date DESC
         LIMIT 5`,
        )
          .bind(model.id)
          .all<{ campaign: string; component: string; severity_level: SeverityLevel; report_received_date: string | null; summary: string; years_csv: string }>(),

        // Per-model freshness, not the site-wide ingestion watermark — a run for
        // an unrelated make/model shouldn't make this page claim fresher data.
        c.env.DB.prepare(
          "SELECT MAX(last_ingested_at) as last_ingested FROM vehicle_years WHERE model_id = ? AND julianday(last_ingested_at) <= julianday('now')",
        ).bind(model.id).first<{ last_ingested: string | null }>(),

        // recalls has one row per (campaign, vehicle_year) — a campaign spanning
        // several years would otherwise be counted once per year. The headline
        // count is "known recalls" (i.e. distinct NHTSA campaigns), not rows.
        c.env.DB.prepare(
          `SELECT COUNT(DISTINCT r.nhtsa_campaign_number) as distinct_count
           FROM recalls r
           JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
           WHERE vy.model_id = ?`,
        ).bind(model.id).first<{ distinct_count: number }>(),
      ]);

      // Distinct NHTSA campaigns, not summed per-year row counts — a campaign spanning
      // multiple years would otherwise be double-counted (see distinctCampaignsResult).
      const totalRecalls = distinctCampaignsResult?.distinct_count ?? 0;
      const hasYearData = years.results.length > 0;
      const yearRange = hasYearData ? `${years.results[years.results.length - 1].year}–${years.results[0].year}` : "";
      const topComponent = componentStatsResult.results[0]?.name;

      // vehicle_years has a row for every year in the ingestion window regardless of
      // whether the model actually existed then, so "N tracked years" overstates how
      // spread out the recalls are. Scope the "recalls across N years" claim to the
      // years that actually have a recall — a verified, non-synthetic subset.
      const yearsWithRecalls = years.results.filter((y) => y.recall_count > 0);
      const recallYearCount = yearsWithRecalls.length;
      const recallYearRange =
        recallYearCount > 0
          ? `${Math.min(...yearsWithRecalls.map((y) => y.year))}–${Math.max(...yearsWithRecalls.map((y) => y.year))}`
          : "";
      const lastUpdated = verifiedTimestamp(lastIngestedResult?.last_ingested)
        ? new Date(lastIngestedResult!.last_ingested!).toLocaleDateString("en-US", { month: "long", year: "numeric" })
        : undefined;
      const notableRecalls: NotableRecall[] = notableRecallsResult.results.flatMap((r) => {
        // Campaign detail links are reserved for identifiers that normalize to
        // the NHTSA source format; malformed source rows remain excluded from
        // the editorial list instead of becoming dead internal links.
        const campaign = normalizeNhtsaCampaignNumber(r.campaign);
        if (!campaign) return [];
        const years = r.years_csv
          .split(",")
          .map(Number)
          .filter((year) => Number.isInteger(year) && year >= 1900 && year <= 2100)
          .sort((a, b) => b - a);
        return [{
          years,
          nhtsa_campaign_number: campaign,
          component: r.component,
          severity_level: r.severity_level,
          report_received_date: r.report_received_date,
          summary: r.summary,
        }];
      });

      const { title, description } = modelPageMeta({
        make: make.name,
        model: model.name,
        totalRecalls,
        yearCount: years.results.length,
        yearRange,
        recallYearCount,
        recallYearRange,
        topComponent,
        lastUpdated,
      });

      const partner = primaryPartner(c.env.AFFILIATE_PARTNERS);
      const affiliateCta = partner
        ? buyingUsedCard({ partner, placement: "model", make: make.name, model: model.name, recallCount: totalRecalls })
        : undefined;

      const crumbs = breadcrumbs([
        { href: "/", label: "Home" },
        { href: `/${makeSlug}`, label: make.name },
        { href: `/${makeSlug}/${modelSlug}`, label: model.name },
      ]);
      // Newly announced NHTSA campaigns verified for this make/model. Only
      // link model years that actually have pages in this DB (avoid 404s),
      // and only show the section when there is at least one verified match.
      const dbYearSet = new Set(years.results.filter((y) => y.recall_count > 0).map((y) => y.year));
      const recentCampaigns = freshCampaignsForMakeModel(makeSlug, modelSlug)
        .filter((f) => isRecentCampaignDate(f.reportReceivedDate))
        .map((f) => ({
          campaign: f.campaignNumber,
          component: f.component,
          severity: severityOf(f.component),
          reportReceivedDate: f.reportReceivedDate,
          years: f.vehicles
            .filter((v) => v.makeSlug === makeSlug && v.modelSlug === modelSlug)
            .map((v) => v.year)
            .filter((y) => dbYearSet.has(y)),
        }))
        .filter((rc) => rc.years.length > 0);

      const body = crumbs + modelPageTemplate({
        make: make.name,
        makeSlug,
        model: model.name,
        modelSlug,
        years: years.results.map(y => ({ ...y, risk_grade: gradeForCounts(y.recall_count, y.critical_count, y.high_count) })),
        totalRecalls,
        topComponents: componentStatsResult.results,
        notableRecalls,
        recentCampaigns,
        lastUpdated,
        affiliateCtaHtml: affiliateCta,
      });

      const modelPageUrl = `${siteUrl}/${makeSlug}/${modelSlug}`;

      return {
        html: layout({
          googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
          analyticsToken: c.env.CF_ANALYTICS_TOKEN,
          title,
          description,
          noIndex: totalRecalls === 0,
          canonical: modelPageUrl,
          dateModified: verifiedTimestamp(lastIngestedResult?.last_ingested),
          ogType: "website",
          ogImage: "/og-image.png",
          lastUpdated,
          body,
          jsonLd:
            breadcrumbListJsonLd(siteUrl, [
              { name: "Home", item: siteUrl },
              { name: make.name, item: `${siteUrl}/${makeSlug}` },
              { name: model.name, item: modelPageUrl },
            ]) +
            itemListJsonLd(
              `${make.name} ${model.name} Recall History`,
              years.results.map((y) => ({
                name: String(y.year),
                url: `${siteUrl}/${makeSlug}/${modelSlug}/${y.year}`,
                description:
                  y.recall_count > 0 ? `${y.recall_count} recall${y.recall_count !== 1 ? "s" : ""}` : undefined,
              })),
              modelPageUrl,
            ) +
            modelOverviewFaqJsonLd({
              make: make.name,
              model: model.name,
              totalRecalls,
              yearCount: years.results.length,
              yearRange,
              recallYearCount,
              recallYearRange,
              topComponent,
              pageUrl: modelPageUrl,
              dateModified: lastIngestedResult?.last_ingested ?? undefined,
            }),
        }),
        status: 200,
      };
    },
    (res) => res.status === 200,
  );
  c.header("Cache-Control", value.status === 404 ? "no-store" : CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  if (value.status === 404) c.header("X-Robots-Tag", "noindex, nofollow");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, value.html, value.status);
});

// GET /:makeSlug/:modelSlug/:year/:componentSlug — Component-specific recalls
pageRoutes.get("/:makeSlug/:modelSlug/:year/:componentSlug", async (c) => {
  const { makeSlug, modelSlug, year, componentSlug } = c.req.param();
  const yearNum = Number(year);
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";

  if (!yearNum || yearNum < 1900 || yearNum > 2100) {
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex, nofollow");
    return c.html(
      layout({
        googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
        analyticsToken: c.env.CF_ANALYTICS_TOKEN,
        title: "Page Not Found | Recalled Rides",
        description: "This vehicle year could not be found. Browse all makes on Recalled Rides.",
        noIndex: true,
        body: notFoundBody("Please check the year and try again. We cover most vehicles from 1950 to present.", siteUrl),
      }),
      404,
    );
  }

  const { value, hit } = await getCachedOrRender<CachedPageResponse>(
    withPageCacheVersion(`page:component:${makeSlug}:${modelSlug}:${year}:${componentSlug}`),
    43200,
    async () => {
      const make = withDisplayMake(await c.env.DB.prepare("SELECT id, name FROM makes WHERE slug = ?")
        .bind(makeSlug)
        .first<{ id: number; name: string }>());
      if (!make) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This vehicle page could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that vehicle manufacturer. It may not be in our database yet.", siteUrl),
          }),
          status: 404,
        };
      }

      const model = await c.env.DB.prepare("SELECT id, name FROM models WHERE make_id = ? AND slug = ?")
        .bind(make.id, modelSlug)
        .first<{ id: number; name: string }>();
      if (!model) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This vehicle page could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that model. It may not be in our database yet or might be listed under a different name.", siteUrl),
          }),
          status: 404,
        };
      }

      const recallsResult = await c.env.DB.prepare(
        `SELECT r.id, r.nhtsa_campaign_number, r.component, r.manufacturer,
              r.summary_raw, r.consequence_raw, r.remedy_raw,
              r.summary_enriched, r.consequence_enriched, r.remedy_enriched,
              r.severity_level, r.report_received_date, r.enriched_at,
              vy.last_ingested_at
       FROM recalls r
       JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
       JOIN models m ON m.id = vy.model_id
       WHERE m.make_id = ? AND m.slug = ? AND vy.year = ?
       ORDER BY
         CASE r.severity_level
           WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 WHEN 'LOW' THEN 4 ELSE 5
         END ASC,
         r.report_received_date DESC`,
      )
        .bind(make.id, modelSlug, yearNum)
        .all<{
          id: number;
          nhtsa_campaign_number: string;
          component: string;
          manufacturer: string | null;
          summary_raw: string;
          consequence_raw: string;
          remedy_raw: string;
          summary_enriched: string | null;
          consequence_enriched: string | null;
          remedy_enriched: string | null;
          severity_level: SeverityLevel;
          report_received_date: string | null;
          enriched_at: string | null;
          last_ingested_at: string | null;
        }>();

      // Filter recalls by component slug
      const allRecalls = recallsResult.results;
      const filteredRecalls = allRecalls.filter((r) => {
        const primary = r.component.split(":")[0].trim();
        return slugify(primary) === componentSlug;
      });

      if (filteredRecalls.length === 0) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "No recalls match this component for this manufacturer. Try browsing by model instead. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("No recalls match this component for this vehicle year. Try viewing all recalls for this year instead.", siteUrl),
          }),
          status: 404,
        };
      }

      const componentName = filteredRecalls[0].component.split(":")[0].trim();
      const topSeverity = filteredRecalls[0]?.severity_level ?? "UNKNOWN";
      const componentLastModified = filteredRecalls
        .map((r) => verifiedTimestamp(r.last_ingested_at))
        .filter((d): d is string => Boolean(d))
        .sort()
        .at(-1);

      const title = `${year} ${make.name} ${model.name} ${titleCase(componentName)} Recalls | Recalled Rides`;
      const severityPhrase =
        topSeverity && topSeverity !== "UNKNOWN"
          ? `${topSeverity.charAt(0)}${topSeverity.slice(1).toLowerCase()} severity. `
          : "";
      let description = `Check ${filteredRecalls.length} ${componentName} recalls for the ${year} ${make.name} ${model.name}. ${severityPhrase}Get plain-English explanations of the risk and how to get free repairs at your local dealer.`;
      if (description.length > 160) {
        const trunc = description.lastIndexOf(" ", 157);
        description = description.slice(0, trunc) + ".";
      }

      const cards = filteredRecalls.map(r => recallCard(r,makeSlug)).join("");

      // Compute related components (all components for this year except current)
      const componentMap = new Map<string, { name: string; slug: string; count: number }>();
      for (const r of allRecalls) {
        const primary = r.component.split(":")[0].trim();
        const compSlug = slugify(primary);
        if (!componentMap.has(compSlug)) {
          componentMap.set(compSlug, { name: primary, slug: compSlug, count: 0 });
        }
        componentMap.get(compSlug)!.count++;
      }
      const relatedComponents = Array.from(componentMap.values())
        .filter((c) => c.slug !== componentSlug)
        .sort((a, b) => b.count - a.count)
        .map((c) => ({ ...c, isCurrent: false }));

      const relatedYearsResult = await c.env.DB.prepare(
        `SELECT vy.year, COUNT(r.id) as recall_count
       FROM vehicle_years vy
       JOIN recalls r ON r.vehicle_year_id = vy.id
       WHERE vy.model_id = ? AND vy.year != ?
       GROUP BY vy.year
       ORDER BY vy.year DESC`,
      )
        .bind(model.id, yearNum)
        .all<{ year: number; recall_count: number }>();

      const relatedYears = relatedYearsResult.results.map((y) => ({
        year: y.year,
        recallCount: y.recall_count,
        isCurrent: y.year === yearNum,
      }));

      // Related recalls — same component across other passenger models/years (non-Cartesian)
      const primaryComponentSql = `UPPER(TRIM(CASE WHEN INSTR(r.component, ':') > 0 THEN SUBSTR(r.component, 1, INSTR(r.component, ':') - 1) ELSE r.component END))`;
      const relatedRecallsResult = await c.env.DB.prepare(
        `SELECT mk.name as make_name, mk.slug as make_slug,
                m.name as model_name, m.slug as model_slug,
                vy.year, COUNT(DISTINCT r.nhtsa_campaign_number) as recall_count
         FROM recalls r
         JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
         JOIN models m ON m.id = vy.model_id
         JOIN makes mk ON mk.id = m.make_id
         WHERE ${primaryComponentSql} = ?
           AND m.vehicle_type = 'passenger'
           AND NOT (m.id = ? AND vy.year = ?)
         GROUP BY mk.name, mk.slug, m.name, m.slug, vy.year
         ORDER BY recall_count DESC, vy.year DESC
         LIMIT 6`,
      )
        .bind(componentName.toUpperCase(), model.id, yearNum)
        .all<{
          make_name: string;
          make_slug: string;
          model_name: string;
          model_slug: string;
          year: number;
          recall_count: number;
        }>();
      relatedRecallsResult.results = relatedRecallsResult.results.map(withDisplayMake);

      const crumbs = breadcrumbs([
        { href: "/", label: "Home" },
        { href: `/${makeSlug}`, label: make.name },
        { href: `/${makeSlug}/${modelSlug}`, label: model.name },
        { href: `/${makeSlug}/${modelSlug}/${year}`, label: year },
        { href: `/${makeSlug}/${modelSlug}/${year}/${componentSlug}`, label: componentName },
      ]);

      const body =
        crumbs +
        componentPageTemplate({
          make: make.name,
          makeSlug,
          model: model.name,
          modelSlug,
          year,
          component: componentName,
          recallCount: filteredRecalls.length,
          topSeverity,
          cards,
          leadGen: dealerLeadGen(makeSlug),
          relatedComponents,
          relatedYears,
          relatedRecalls: relatedRecallsResult.results,
        });

      const componentPageUrl = `${siteUrl}/${makeSlug}/${modelSlug}/${year}/${componentSlug}`;
      const remedySteps = filteredRecalls
        .filter((r) => (r.remedy_enriched ?? r.remedy_raw).length > 0)
        .slice(0, 1)
        .map((r) => {
          const remedyText = r.remedy_enriched ?? r.remedy_raw;
          return {
            name: `Repair for ${r.component} (Campaign #${r.nhtsa_campaign_number})`,
            text: remedyText,
          };
        });
      const jsonLd =
        faqPageJsonLd(
          filteredRecalls.map((r) => ({
            campaign: r.nhtsa_campaign_number,
            component: r.component,
            make: make.name,
            model: model.name,
            year,
            summary: r.summary_enriched ?? r.summary_raw,
            consequence: r.consequence_enriched ?? r.consequence_raw,
            remedy: r.remedy_enriched ?? r.remedy_raw,
            reportReceivedDate: r.report_received_date,
          })),
          componentPageUrl,
        ) +
        breadcrumbListJsonLd(siteUrl, [
          { name: "Home", item: siteUrl },
          { name: make.name, item: `${siteUrl}/${makeSlug}` },
          { name: model.name, item: `${siteUrl}/${makeSlug}/${modelSlug}` },
          { name: year, item: `${siteUrl}/${makeSlug}/${modelSlug}/${year}` },
          { name: componentName, item: componentPageUrl },
        ]) +
        vehicleJsonLd(make.name, model.name, yearNum, componentPageUrl, filteredRecalls.length) +
        (remedySteps.length > 0
          ? howToJsonLd(
              `How to get the ${componentName} recall fixed for your ${year} ${make.name} ${model.name}`,
              `Dealers will repair ${componentName} issues free of charge. Here's what the fix involves.`,
              remedySteps,
              componentPageUrl,
            )
          : "");

      return {
        html: layout({
          googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
          analyticsToken: c.env.CF_ANALYTICS_TOKEN,
          title,
          description,
          canonical: componentPageUrl,
          dateModified: componentLastModified,
          ogType: "website",
          ogImage: `/og/${makeSlug}/${modelSlug}/${year}.svg`,
          lastUpdated: formatMonthYear(componentLastModified),
          body,
          jsonLd,
        }),
        status: 200,
      };
    },
    (res) => res.status === 200,
  );

  c.header("Cache-Control", value.status === 404 ? "no-store" : CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  if (value.status === 404) c.header("X-Robots-Tag", "noindex, nofollow");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, value.html, value.status);
});

// GET /:makeSlug/:modelSlug/:year — THE MONEY PAGE
pageRoutes.get("/:makeSlug{[a-z0-9-]+}/:modelSlug{[a-z0-9-]+}/:year{[0-9]+}", async (c) => {
  const { makeSlug, modelSlug, year } = c.req.param();
  const yearNum = Number(year);
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";

  if (!yearNum || yearNum < 1900 || yearNum > 2100) {
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex, nofollow");
    return c.html(
      layout({
        googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
        analyticsToken: c.env.CF_ANALYTICS_TOKEN,
        title: "Page Not Found | Recalled Rides",
        description: "This vehicle year could not be found. Browse all makes on Recalled Rides.",
        noIndex: true,
        body: notFoundBody("Please check the year and try again. We cover most vehicles from 1950 to present.", siteUrl),
      }),
      404,
    );
  }

  const { value, hit } = await getCachedOrRender<CachedPageResponse>(
    withPageCacheVersion(`page:year:${makeSlug}:${modelSlug}:${year}`),
    43200,
    async () => {
      const make = withDisplayMake(await c.env.DB.prepare("SELECT id, name FROM makes WHERE slug = ?")
        .bind(makeSlug)
        .first<{ id: number; name: string }>());
      if (!make) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This vehicle page could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that vehicle manufacturer. It may not be in our database yet.", siteUrl),
          }),
          status: 404,
        };
      }

      const model = await c.env.DB.prepare("SELECT id, name FROM models WHERE make_id = ? AND slug = ?")
        .bind(make.id, modelSlug)
        .first<{ id: number; name: string }>();
      if (!model) {
        return {
          html: layout({
            googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
            analyticsToken: c.env.CF_ANALYTICS_TOKEN,
            title: "Page Not Found | Recalled Rides",
            description: "This vehicle page could not be found. Browse all makes on Recalled Rides.",
            noIndex: true,
            body: notFoundBody("We couldn't find that model. It may not be in our database yet or might be listed under a different name.", siteUrl),
          }),
          status: 404,
        };
      }

      // Fetch vehicle_year record including risk score
      const vehicleYear = await c.env.DB.prepare(
        `SELECT vy.id, vy.risk_score, vy.risk_grade, vy.recall_count, vy.last_ingested_at
         FROM vehicle_years vy
         JOIN models m ON m.id = vy.model_id
         WHERE m.make_id = ? AND m.slug = ? AND vy.year = ?`
      )
        .bind(make.id, modelSlug, yearNum)
        .first<{ id: number; risk_score: number | null; risk_grade: string | null; recall_count: number | null; last_ingested_at: string | null }>();

      const recallsResult = await c.env.DB.prepare(
        `SELECT r.id, r.nhtsa_campaign_number, r.component, r.manufacturer,
              r.summary_raw, r.consequence_raw, r.remedy_raw,
              r.summary_enriched, r.consequence_enriched, r.remedy_enriched,
              r.severity_level, r.report_received_date, r.enriched_at
       FROM recalls r
       JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
       JOIN models m ON m.id = vy.model_id
       WHERE m.make_id = ? AND m.slug = ? AND vy.year = ?
       ORDER BY
         CASE r.severity_level
           WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 WHEN 'LOW' THEN 4 ELSE 5
         END ASC,
         r.report_received_date DESC`,
      )
        .bind(make.id, modelSlug, yearNum)
        .all<{
          id: number;
          nhtsa_campaign_number: string;
          component: string;
          manufacturer: string | null;
          summary_raw: string;
          consequence_raw: string;
          remedy_raw: string;
          summary_enriched: string | null;
          consequence_enriched: string | null;
          remedy_enriched: string | null;
          severity_level: SeverityLevel;
          report_received_date: string | null;
          enriched_at: string | null;
        }>();

      const recalls = recallsResult.results;
      const topSeverity = recalls[0]?.severity_level ?? "UNKNOWN";
      const riskScore = calculateRawScore(recalls.map(r => ({ severityLevel: r.severity_level, reportReceivedDate: r.report_received_date })));
      const riskGrade = scoreToGrade(riskScore, 0);

      // Extract top component from most severe recall (first segment before colon)
      const topComponent = recalls.length > 0 ? recalls[0].component.split(":")[0].trim() : null;

      // Compute component links for this year
      const componentMap = new Map<string, { name: string; slug: string; count: number }>();
      for (const r of recalls) {
        const primary = r.component.split(":")[0].trim();
        const compSlug = slugify(primary);
        if (!componentMap.has(compSlug)) {
          componentMap.set(compSlug, { name: primary, slug: compSlug, count: 0 });
        }
        componentMap.get(compSlug)!.count++;
      }
      const components = Array.from(componentMap.values()).sort((a, b) => b.count - a.count);

      const issueLabel = `${recalls.length} Issue${recalls.length !== 1 ? "s" : ""}`;
      const gradedTitle = `${year} ${make.name} ${model.name} Recalls: ${issueLabel}, Grade ${riskGrade} | Recalled Rides`;
      const title =
        recalls.length > 0 && topComponent && riskGrade
          ? (gradedTitle.length <= 66 ? gradedTitle : `${year} ${make.name} ${model.name} Recalls | Recalled Rides`)
          : recalls.length > 0 && topComponent
            ? `${year} ${make.name} ${model.name} Recalls & Safety Issues | Recalled Rides`
            : `${year} ${make.name} ${model.name} — Recall & Safety Info | Recalled Rides`;

      const description =
        recalls.length > 0 && riskGrade
          ? `See the complete recall history for the ${year} ${make.name} ${model.name}: ${recalls.length} NHTSA recall${recalls.length !== 1 ? "s" : ""}, risk grade ${riskGrade}, and plain-English fixes — free at your dealer.`
          : recalls.length > 0 && topComponent
            ? `See what's on file for the ${year} ${make.name} ${model.name}: ${recalls.length} NHTSA recalls, plain-English explanations of the risks, and how to get free repairs at your local dealer.`
            : `Good news: the ${year} ${make.name} ${model.name} has no open safety recalls. Check back anytime — we update daily from NHTSA data.`;

      const cards =
        recalls.length > 0
          ? recalls.map(r => recallCard(r,makeSlug)).join("")
          : "<p class='text-gray-500 py-4'>No recalls found for this vehicle year.</p>";

      const relatedYearsResult = await c.env.DB.prepare(
        `SELECT vy.year, COUNT(r.id) as recall_count
       FROM vehicle_years vy
       JOIN recalls r ON r.vehicle_year_id = vy.id
       WHERE vy.model_id = ? AND vy.year != ?
       GROUP BY vy.year
       ORDER BY vy.year DESC`,
      )
        .bind(model.id, yearNum)
        .all<{ year: number; recall_count: number }>();

      const relatedYears = relatedYearsResult.results.map((y) => ({
        year: y.year,
        recallCount: y.recall_count,
        isCurrent: y.year === yearNum,
      }));

      const crumbs = breadcrumbs([
        { href: "/", label: "Home" },
        { href: `/${makeSlug}`, label: make.name },
        { href: `/${makeSlug}/${modelSlug}`, label: model.name },
        { href: `/${makeSlug}/${modelSlug}/${year}`, label: year },
      ]);

      const partner = primaryPartner(c.env.AFFILIATE_PARTNERS);
      const yearAdSlot =
        recalls.length > 0 ? adSlot({ client: c.env.ADSENSE_CLIENT || undefined, slot: c.env.ADSENSE_SLOT || undefined }) : "";

      const candidates = segmentCompetitors(makeSlug,modelSlug);
      const available = await Promise.all(candidates.map(async candidate => {
        const match = await c.env.DB.prepare(`SELECT 1 as found FROM vehicle_years vy JOIN models m ON m.id=vy.model_id JOIN makes mk ON mk.id=m.make_id JOIN recalls r ON r.vehicle_year_id=vy.id WHERE mk.slug=? AND m.slug=? AND vy.year=? LIMIT 1`).bind(candidate.makeSlug,candidate.modelSlug,yearNum).first();
        return match ? candidate : null;
      }));
      const competitors = available.filter((v): v is NonNullable<typeof v> => v !== null).slice(0,3);
      const body =
        crumbs +
        yearPageTemplate({
          warningsHtml: safetyWarnings(recalls.map(r => ({campaign: r.nhtsa_campaign_number, remedy: r.remedy_raw}))),
          make: make.name,
          makeSlug,
          model: model.name,
          modelSlug,
          year,
          recallCount: recalls.length,
          topSeverity,
          riskGrade,
          criticalCount: recalls.filter(r => r.severity_level === "CRITICAL").length,
          highCount: recalls.filter(r => r.severity_level === "HIGH").length,
          riskScore,
          cards,
          checklistHtml: printChecklist(`${year} ${make.name} ${model.name}`,recalls.map(r=>({campaign:r.nhtsa_campaign_number,component:r.component,remedy:r.remedy_raw}))),
          leadGen: dealerLeadGen(makeSlug) + yearAdSlot,
          buyerCardHtml: buyingUsedCard({partner,make:make.name,model:model.name,year,recallCount:recalls.length}),
          alertSignupHtml: alertSignup({
            make: make.name,
            makeSlug,
            model: model.name,
            modelSlug,
            year,
            turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || undefined,
            source: "year-page",
          }),
          relatedYears,
          components,
        }) +
        relatedLinks({
          make: make.name,
          makeSlug,
          model: model.name,
          modelSlug,
          year,
          competitors,
          existingYears: relatedYears.map((y) => y.year),
        });

      const yearPageUrl = `${siteUrl}/${makeSlug}/${modelSlug}/${year}`;
      const mostRecentDate = verifiedTimestamp(vehicleYear?.last_ingested_at);
      const yearRemedySteps = recalls
        .filter((r) => (r.remedy_enriched ?? r.remedy_raw).length > 0)
        .slice(0, 1)
        .map((r) => {
          const remedyText = r.remedy_enriched ?? r.remedy_raw;
          return {
            name: `Repair for ${r.component} (Campaign #${r.nhtsa_campaign_number})`,
            text: remedyText,
          };
        });
      const jsonLd =
        faqPageJsonLd(
          recalls.map((r) => ({
            campaign: r.nhtsa_campaign_number,
            component: r.component,
            make: make.name,
            model: model.name,
            year,
            summary: r.summary_enriched ?? r.summary_raw,
            consequence: r.consequence_enriched ?? r.consequence_raw,
            remedy: r.remedy_enriched ?? r.remedy_raw,
            reportReceivedDate: r.report_received_date,
          })),
          yearPageUrl,
          mostRecentDate,
          riskGrade,
          recalls.length,
          topSeverity,
        ) +
        breadcrumbListJsonLd(siteUrl, [
          { name: "Home", item: siteUrl },
          { name: make.name, item: `${siteUrl}/${makeSlug}` },
          { name: model.name, item: `${siteUrl}/${makeSlug}/${modelSlug}` },
          { name: year, item: yearPageUrl },
        ]) +
        vehicleJsonLd(make.name, model.name, yearNum, yearPageUrl, recalls.length) +
        (yearRemedySteps.length > 0
          ? howToJsonLd(
              `How to get recalls fixed for your ${year} ${make.name} ${model.name}`,
              `Dealers will repair safety issues free of charge. Here's what the fix involves.`,
              yearRemedySteps,
              yearPageUrl,
            )
          : "");

      return {
        html: layout({
          googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
          analyticsToken: c.env.CF_ANALYTICS_TOKEN,
          title,
          description,
          noIndex: recalls.length === 0,
          canonical: `${siteUrl}/${makeSlug}/${modelSlug}/${year}`,
          dateModified: mostRecentDate,
          ogType: "website",
          ogImage: `/og/${makeSlug}/${modelSlug}/${year}.svg`,
          lastUpdated: formatMonthYear(mostRecentDate),
          body,
          jsonLd,
          adsenseClient: recalls.length > 0 ? c.env.ADSENSE_CLIENT || undefined : undefined,
        }),
        status: 200,
      };
    },
    (res) => res.status === 200,
  );

  c.header("Cache-Control", value.status === 404 ? "no-store" : CACHE_CONTROL);
  c.header("X-Cache", hit ? "HIT" : "MISS");
  if (value.status === 404) c.header("X-Robots-Tag", "noindex, nofollow");
  Object.entries(linkHeaders(siteUrl)).forEach(([k, v]) => c.header(k, v));
  return maybeMarkdown(c, value.html, value.status);
});

function notFoundBody(message: string, _siteUrl: string): string {
  return `
    <div class="rr-empty">
      <h1 class="rr-empty__title">Page Not Found</h1>
      <p class="rr-empty__text">${escapeHtml(message)}</p>
      <a href="/" class="rr-empty__action">Browse All Makes</a>
    </div>
  `;
}

function withPageCacheVersion(key: string): string {
  return `${PAGE_CACHE_VERSION}:${key}`;
}
