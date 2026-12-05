import { Hono } from "hono";

import { pageRoutes } from "./routes/pages";
import { renderOgImage } from "./routes/og-image";
import { caseCanonicalPath } from "./lib/utils";
import { eventRoutes } from "./routes/events";
import { apiRoutes } from "./routes/api";
import { adminRoutes } from "./routes/admin";
import { seoRoutes } from "./routes/seo";
import { wellKnownRoutes, rootWellKnownRoutes } from "./routes/well-known";
import { goRoutes } from "./routes/go";
import { alertRoutes } from "./routes/alerts";
import { layout } from "./templates/layout";
import { PipelineAgent } from "./agents/pipeline-agent";
import { IngestionWorkflow } from "./workflows/ingestion-workflow";
import { EnrichmentWorkflow } from "./workflows/enrichment-workflow";
import { AlertDigestWorkflow } from "./workflows/alert-digest-workflow";
import { RecallMcp } from "./agents/recall-mcp";
import { ASSET_VERSION, DEFAULT_YEAR_START } from "./lib/constants";

const app = new Hono<{ Bindings: Env }>();

// Global error handler — JSON for API routes, friendly 500 page for HTML routes
app.onError((err, c) => {
  console.error(JSON.stringify({ message: "unhandled error", path: c.req.path, error: err instanceof Error ? err.message : String(err) }));
  if (c.req.path.startsWith("/api/")) {
    return c.json({ error: "Internal server error" }, 500);
  }
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Cache-Control", "no-store");
  return c.html(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Something Went Wrong | Recalled Rides</title>
  <meta name="robots" content="noindex, nofollow"/>
  <link rel="stylesheet" href="/styles.css?v=${ASSET_VERSION}"/>
</head>
<body class="rr-layout">
  <nav class="rr-nav"><div class="rr-nav__inner"><a href="/" class="rr-logo"><span class="rr-logo__mark" aria-hidden="true">!</span><span>Recalled Rides</span></a></div></nav>
  <main class="rr-main rr-animate-in" id="main">
    <div class="rr-empty">
      <h1 class="rr-empty__title">Something Went Wrong</h1>
      <p class="rr-empty__text">We couldn't load this page. Please try again in a moment.</p>
      <a href="/" class="rr-empty__action">Browse All Makes</a>
    </div>
  </main>
  <footer class="rr-footer"><div class="rr-footer__inner"><p>Recalled Rides is not affiliated with NHTSA or any vehicle manufacturer.</p></div></footer>
</body>
</html>`,
    500
  );
});

// Styled 404 fallback so unmatched routes never fall through to bare plain text
app.notFound((c) => {
  if (c.req.path.startsWith("/api/")) {
    return c.json({ error: "Not found" }, 404);
  }
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Cache-Control", "no-store");
  return c.html(
    layout({
      googleVerification: c.env.GOOGLE_SITE_VERIFICATION,
      analyticsToken: c.env.CF_ANALYTICS_TOKEN,
      title: "Page Not Found | Recalled Rides",
      description: "This page could not be found. Browse vehicle recalls on Recalled Rides.",
      noIndex: true,
      body: `
        <div class="rr-empty">
          <h1 class="rr-empty__title">Page Not Found</h1>
          <p class="rr-empty__text">We couldn't find that page. Try searching for a vehicle or browsing all makes.</p>
          <a href="/" class="rr-empty__action">Browse All Makes</a>
        </div>
      `,
    }),
    404,
  );
});

// Security: HSTS, CSP, frame/content protections, HTTP→HTTPS, www→non-www, canonical redirects
app.use(async (c, next) => {
  c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
  c.header("X-Frame-Options", "DENY");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

  // Turnstile (alert signup) needs challenges.cloudflare.com in script/frame/connect.
  // AdSense sources are only added once ADSENSE_CLIENT is configured.
  const adsense = !!c.env.ADSENSE_CLIENT;
  const scriptSrc =
    "'self' 'unsafe-inline' https://static.cloudflareinsights.com https://challenges.cloudflare.com" +
    (adsense ? " https://pagead2.googlesyndication.com https://adservice.google.com" : "");
  const imgSrc =
    "'self' data:" +
    (adsense ? " https://pagead2.googlesyndication.com https://www.google.com https://googleads.g.doubleclick.net" : "");
  const connectSrc =
    "'self' https://cloudflareinsights.com https://static.cloudflareinsights.com https://challenges.cloudflare.com" +
    (adsense ? " https://pagead2.googlesyndication.com" : "");
  const frameSrc =
    "https://challenges.cloudflare.com" +
    (adsense ? " https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://www.google.com" : "");
  c.header(
    "Content-Security-Policy",
    `default-src 'self'; script-src ${scriptSrc}; ` +
      `style-src 'self' 'unsafe-inline'; img-src ${imgSrc}; font-src 'self'; ` +
      `connect-src ${connectSrc}; frame-src ${frameSrc}; ` +
      "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests",
  );
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");

  const url = new URL(c.req.url);
  if (url.protocol === "http:") {
    return c.redirect(url.href.replace("http:", "https:"), 301);
  }
  if (url.hostname === "www.recalledrides.com") {
    url.hostname = "recalledrides.com";
    return c.redirect(url.toString(), 301);
  }
  const pathname = url.pathname;
  if ((c.req.method === "GET" || c.req.method === "HEAD") && pathname.length > 1 && pathname.endsWith("/")) {
    return c.redirect(pathname.slice(0, -1) + url.search, 301);
  }
  const lowercasePath = caseCanonicalPath(pathname);
  if ((c.req.method === "GET" || c.req.method === "HEAD") && lowercasePath) {
    return c.redirect(lowercasePath + url.search, 301);
  }
  await next();
});

app.get("/b9d5420d355147c7941823e6fc9435c3.txt", (c) =>
  c.text("b9d5420d355147c7941823e6fc9435c3", 200, { "Content-Type": "text/plain" })
);
app.route("/", eventRoutes);
app.route("/", alertRoutes); // /api/alerts/* + /api/webhooks/resend (before apiRoutes' /api mount)
app.route("/api", apiRoutes);
app.route("/", goRoutes);
app.route("/", seoRoutes);
app.route("/", adminRoutes);
app.route("/.well-known", wellKnownRoutes);
app.route("/", rootWellKnownRoutes);
// Hono's route regex doesn't match `.svg` inside multi-param vehicle paths, so
// handle /og/* via middleware after redirects and before pageRoutes.
app.use("/og/*", async (c, next) => {
  const og = await renderOgImage(c.env, c.req.path);
  if (og) return og;
  await next();
});
app.route("/", pageRoutes);

const mcpHandler = RecallMcp.serve("/mcp", { binding: "RECALL_MCP" });

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      if (url.protocol === "http:") {
        return Response.redirect(url.href.replace("http:", "https:"), 301);
      }
      if (url.hostname === "www.recalledrides.com") {
        url.hostname = "recalledrides.com";
        return Response.redirect(url.toString(), 301);
      }
      const res = await mcpHandler.fetch(request, env, ctx);
      const headers = new Headers(res.headers);
      headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
    return app.fetch(request, env, ctx);
  },
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    try {
      if (event.cron === "0 2 * * *") {
        // Daily 2 AM UTC — delta ingestion (skips rows checked within the last 6 days).
        // Enrichment is chained by the workflow itself when ingestion completes.
        // Daily cadence keeps campaign pages + /new fresh within 24h of NHTSA publishing.
        // (2 of 5 free-plan cron triggers in use, including the Tuesday digest.)
        await env.INGESTION_WORKFLOW.create({
          params: {
            mode: "delta",
            yearStart: DEFAULT_YEAR_START,
            yearEnd: new Date().getFullYear() + 1,
            deltaThresholdHours: 144,
            chainEnrichment: true,
          },
        });
      }
      if (event.cron === "0 5 * * 2") {
        // Tuesday 5 AM UTC — recall-alert digest. Runs after the daily 2 AM ingestion +
        // enrichment so new recalls carry plain-English text in the email.
        await env.ALERT_DIGEST_WORKFLOW.create({ params: {} });
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          message: "cron handler failed",
          cron: event.cron,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      throw err;
    }
  },
};

export { PipelineAgent, RecallMcp, IngestionWorkflow, EnrichmentWorkflow, AlertDigestWorkflow };
