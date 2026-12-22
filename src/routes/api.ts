import { fetchRecallsByVin, parseRecallResults, type NhtsaRecall, type DecodedVin } from "../lib/nhtsa-client";
import { printChecklist, safetyWarnings } from "../templates/components/print-checklist";
import { repairTemporalSummaries } from "../etl/temporal-summaries";
import { Hono } from "hono";
import { z } from "zod";
import { scoreAllVehicleYears, scoreAllVehicleYearsForMake } from "../lib/risk-score";
import { displayMakeName } from "../lib/utils";
import { requireAdminAuth } from "../lib/auth";

export const apiRoutes = new Hono<{ Bindings: Env }>();

const IngestRequestSchema = z.object({
  mode: z.enum(["full", "makes-only", "single-make", "delta", "backfill"]).default("full"),
  targetMake: z.string().optional(),
  yearStart: z.number().int().optional(),
  yearEnd: z.number().int().optional(),
  deltaThresholdHours: z.number().int().optional(),
});

const EnrichRequestSchema = z.object({
  batchSize: z.number().int().min(1).max(100).optional(),
  targetMake: z.string().trim().min(1).max(80).optional(),
  concurrency: z.number().int().min(1).max(10).optional(),
  maxBatches: z.number().int().min(1).max(250).optional(),
});

const MakeSlugBodySchema = z.object({
  makeSlug: z.string().trim().min(1).max(80).regex(/^[a-z0-9-]+$/).optional(),
});

// GET /api/search?q=... — Public vehicle search (typeahead)
apiRoutes.get("/search", async (c) => {
  const q = (c.req.query("q") || "").trim();
  if (!q || q.length < 2) {
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ results: [] });
  }

  // Limit to 8 results total for fast typeahead
  const searchTerm = `%${q}%`;

  // Search makes directly
  const makesResult = await c.env.DB.prepare(
    `SELECT name, slug, 'make' as type, NULL as make_name, NULL as make_slug, NULL as year
     FROM makes WHERE name LIKE ? ORDER BY name LIMIT 3`,
  ).bind(searchTerm).all<{ name: string; slug: string; type: string; make_name: string | null; make_slug: string | null; year: number | null }>();

  // Search models by name, joined with make
  const modelsResult = await c.env.DB.prepare(
    `SELECT m.name, m.slug, 'model' as type, mk.name as make_name, mk.slug as make_slug, NULL as year
     FROM models m
     JOIN makes mk ON mk.id = m.make_id
     WHERE m.vehicle_type='passenger' AND m.name LIKE ? AND EXISTS (
       SELECT 1 FROM vehicle_years vy
       JOIN recalls r ON r.vehicle_year_id = vy.id
       WHERE vy.model_id = m.id
     )
     ORDER BY m.name LIMIT 5`,
  ).bind(searchTerm).all<{ name: string; slug: string; type: string; make_name: string | null; make_slug: string | null; year: number | null }>();

  // Search years for specific make+model combos
  const yearTerms = q.split(/\s+/).filter(Boolean).slice(0,6).map(term => `%${term}%`);
  const yearsResult = await c.env.DB.prepare(
    `SELECT m.name as name, m.slug as slug, 'year' as type,
            mk.name as make_name, mk.slug as make_slug, vy.year
     FROM vehicle_years vy
     JOIN models m ON m.id = vy.model_id
     JOIN makes mk ON mk.id = m.make_id
     WHERE m.vehicle_type = 'passenger'
       AND EXISTS (SELECT 1 FROM recalls r WHERE r.vehicle_year_id = vy.id)
       AND ${yearTerms.map(() => "(mk.name || ' ' || m.name || ' ' || CAST(vy.year AS TEXT)) LIKE ?").join(' AND ')}
     ORDER BY mk.name, m.name, vy.year DESC LIMIT 5`,
  ).bind(...yearTerms).all<{ name: string; slug: string; type: string; make_name: string | null; make_slug: string | null; year: number | null }>();

  const results = [...makesResult.results, ...modelsResult.results, ...yearsResult.results].slice(0, 8).map((r) => {
    if (r.type === "make") {
      return { label: displayMakeName(r.name), sublabel: "Manufacturer", href: `/${r.slug}` };
    }
    if (r.type === "model") {
      return { label: `${displayMakeName(r.make_name ?? "")} ${r.name}`, sublabel: "Model", href: `/${r.make_slug}/${r.slug}` };
    }
    // year
    return { label: `${r.year} ${displayMakeName(r.make_name ?? "")} ${r.name}`, sublabel: "Vehicle Year", href: `/${r.make_slug}/${r.slug}/${r.year}` };
  });

  c.header("Cache-Control", "public, max-age=300");
  return c.json({ results });
});

// POST /api/admin/ingest — trigger IngestionWorkflow
apiRoutes.post("/admin/ingest", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const rawBody = await c.req.json().catch(() => ({}));
  const parseResult = IngestRequestSchema.safeParse(rawBody);
  if (!parseResult.success) {
    return c.json({ error: parseResult.error.flatten() }, 400);
  }
  const body = parseResult.data;

  // Route through PipelineAgent
  const agentId = c.env.PIPELINE_AGENT.idFromName("singleton");
  const agent = c.env.PIPELINE_AGENT.get(agentId);
  const resp = await agent.fetch(new Request("https://internal/trigger/ingestion", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  }));
  return c.json(await resp.json());
});

// GET /api/admin/ingest/:id — workflow status
apiRoutes.get("/admin/ingest/:id", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const { id } = c.req.param();
  try {
    const instance = await c.env.INGESTION_WORKFLOW.get(id);
    const status = await instance.status();
    return c.json({ id, ...status });
  } catch {
    return c.json({ error: "Workflow not found" }, 404);
  }
});

// POST /api/admin/enrich — trigger EnrichmentWorkflow
apiRoutes.post("/admin/enrich", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = EnrichRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const body = parsed.data;

  const agentId = c.env.PIPELINE_AGENT.idFromName("singleton");
  const agent = c.env.PIPELINE_AGENT.get(agentId);
  const resp = await agent.fetch(new Request("https://internal/trigger/enrichment", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  }));
  return c.json(await resp.json());
});

// GET /api/admin/enrich/:id — workflow status
apiRoutes.get("/admin/enrich/:id", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const { id } = c.req.param();
  try {
    const instance = await c.env.ENRICHMENT_WORKFLOW.get(id);
    const status = await instance.status();
    return c.json({ id, ...status });
  } catch {
    return c.json({ error: "Workflow not found" }, 404);
  }
});

// GET /api/admin/status — agent status
apiRoutes.get("/admin/status", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const agentId = c.env.PIPELINE_AGENT.idFromName("singleton");
  const agent = c.env.PIPELINE_AGENT.get(agentId);
  const resp = await agent.fetch(new Request("https://internal/status"));
  return c.json(await resp.json());
});

// GET /api/admin/backfill-status — progress of the historical backfill
apiRoutes.get("/admin/backfill-status", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const agentId = c.env.PIPELINE_AGENT.idFromName("singleton");
  const agent = c.env.PIPELINE_AGENT.get(agentId);
  const resp = await agent.fetch(new Request("https://internal/backfill-status"));
  return c.json(await resp.json());
});

// GET /api/admin/enrichment-stats — enrichment quality & coverage stats
apiRoutes.get("/admin/enrichment-stats", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const agentId = c.env.PIPELINE_AGENT.idFromName("singleton");
  const agent = c.env.PIPELINE_AGENT.get(agentId);
  const resp = await agent.fetch(new Request("https://internal/enrichment-stats"));
  return c.json(await resp.json());
});

// POST /api/admin/enrich/retry/:id — force re-enrich a specific recall
apiRoutes.post("/admin/enrich/retry/:id", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const recallId = Number(c.req.param("id"));
  if (!recallId || recallId < 1) {
    return c.json({ error: "Invalid recall ID" }, 400);
  }

  const agentId = c.env.PIPELINE_AGENT.idFromName("singleton");
  const agent = c.env.PIPELINE_AGENT.get(agentId);
  const resp = await agent.fetch(new Request("https://internal/retry-enrichment", {
    method: "POST",
    body: JSON.stringify({ recallId }),
    headers: { "content-type": "application/json" },
  }));
  return c.json(await resp.json());
});

// POST /api/admin/sync — sync workflow statuses
apiRoutes.post("/admin/sync", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const agentId = c.env.PIPELINE_AGENT.idFromName("singleton");
  const agent = c.env.PIPELINE_AGENT.get(agentId);
  const resp = await agent.fetch(new Request("https://internal/sync", { method: "POST" }));
  return c.json(await resp.json());
});

// POST /api/admin/prune — prune stale active workflows
apiRoutes.post("/admin/prune", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const agentId = c.env.PIPELINE_AGENT.idFromName("singleton");
  const agent = c.env.PIPELINE_AGENT.get(agentId);
  const resp = await agent.fetch(new Request("https://internal/prune", { method: "POST" }));
  return c.json(await resp.json());
});

// POST /api/admin/score — trigger risk score recalculation
apiRoutes.post("/admin/score", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = MakeSlugBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const body = parsed.data;
  const startedAt = Date.now();

  try {
    if (body.makeSlug) {
      const result = await scoreAllVehicleYearsForMake(c.env.DB, body.makeSlug);
      return c.json({
        success: true,
        scopedToMake: body.makeSlug,
        scored: result.scored,
        errors: result.errors.length,
        errorDetails: result.errors.slice(0, 10),
        durationMs: Date.now() - startedAt,
      });
    }

    const result = await scoreAllVehicleYears(c.env.DB);
    return c.json({
      success: true,
      scopedToMake: null,
      scored: result.scored,
      errors: result.errors.length,
      errorDetails: result.errors.slice(0, 10),
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    return c.json({
      success: false,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - startedAt,
    }, 500);
  }
});

// GET /api/admin/stats — DB stats
apiRoutes.get("/admin/stats", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const agentId = c.env.PIPELINE_AGENT.idFromName("singleton");
  const agent = c.env.PIPELINE_AGENT.get(agentId);
  const resp = await agent.fetch(new Request("https://internal/stats"));
  return c.json(await resp.json());
});

// GET /api/admin/affiliate-stats — clicks by partner/placement, last 30 days
apiRoutes.get("/admin/affiliate-stats", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const since = new Date(Date.now() - 30 * 24 * 3_600_000).toISOString();
  const [byPartner, byPlacement, byDay, total] = await Promise.all([
    c.env.DB.prepare(
      "SELECT partner, COUNT(*) as clicks FROM affiliate_clicks WHERE created_at > ? GROUP BY partner ORDER BY clicks DESC",
    ).bind(since).all<{ partner: string; clicks: number }>(),
    c.env.DB.prepare(
      "SELECT partner, placement, COUNT(*) as clicks FROM affiliate_clicks WHERE created_at > ? GROUP BY partner, placement ORDER BY clicks DESC",
    ).bind(since).all<{ partner: string; placement: string; clicks: number }>(),
    c.env.DB.prepare(
      "SELECT date(created_at) as day, COUNT(*) as clicks FROM affiliate_clicks WHERE created_at > ? GROUP BY day ORDER BY day DESC",
    ).bind(since).all<{ day: string; clicks: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) as count FROM affiliate_clicks").first<{ count: number }>(),
  ]);

  return c.json({
    windowDays: 30,
    totalAllTime: total?.count ?? 0,
    byPartner: byPartner.results,
    byPlacement: byPlacement.results,
    byDay: byDay.results,
  });
});

// GET /api/admin/alerts/stats — subscriber counts, signups, digest health
apiRoutes.get("/admin/alerts/stats", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const now = Date.now();
  const since7d = new Date(now - 7 * 24 * 3_600_000).toISOString();
  const since30d = new Date(now - 30 * 24 * 3_600_000).toISOString();

  const [byStatus, signups7d, signups30d, topVehicles, lastRuns, sends30d] = await Promise.all([
    c.env.DB.prepare(
      "SELECT status, COUNT(*) as count FROM alert_subscriptions GROUP BY status",
    ).all<{ status: string; count: number }>(),
    c.env.DB.prepare(
      "SELECT COUNT(*) as count FROM alert_subscriptions WHERE created_at > ?",
    ).bind(since7d).first<{ count: number }>(),
    c.env.DB.prepare(
      "SELECT COUNT(*) as count FROM alert_subscriptions WHERE created_at > ?",
    ).bind(since30d).first<{ count: number }>(),
    c.env.DB.prepare(
      `SELECT mk.name as make, m.name as model, vy.year, COUNT(*) as subscribers
       FROM alert_subscriptions s
       JOIN vehicle_years vy ON vy.id = s.vehicle_year_id
       JOIN models m ON m.id = vy.model_id
       JOIN makes mk ON mk.id = m.make_id
       WHERE s.status = 'active'
       GROUP BY vy.id ORDER BY subscribers DESC LIMIT 10`,
    ).all<{ make: string; model: string; year: number; subscribers: number }>(),
    c.env.DB.prepare(
      "SELECT id, started_at, completed_at, recalls_matched, emails_sent, status, error FROM alert_digest_runs ORDER BY id DESC LIMIT 5",
    ).all(),
    c.env.DB.prepare(
      "SELECT COUNT(*) as count FROM alert_sends WHERE sent_at > ?",
    ).bind(since30d).first<{ count: number }>(),
  ]);

  const statusCounts: Record<string, number> = {};
  for (const row of byStatus.results) statusCounts[row.status] = row.count;
  const active = statusCounts["active"] ?? 0;
  const bounced = statusCounts["bounced"] ?? 0;
  const complained = statusCounts["complained"] ?? 0;
  const delivered = active + bounced + complained;

  return c.json({
    byStatus: statusCounts,
    signupsLast7d: signups7d?.count ?? 0,
    signupsLast30d: signups30d?.count ?? 0,
    emailsSentLast30d: sends30d?.count ?? 0,
    // rough proxy until Resend delivery totals are wired in
    bounceRate: delivered > 0 ? bounced / delivered : 0,
    complaintRate: delivered > 0 ? complained / delivered : 0,
    topSubscribedVehicles: topVehicles.results,
    recentDigestRuns: lastRuns.results,
  });
});

// POST /api/admin/alerts/digest — trigger the digest workflow manually
apiRoutes.post("/admin/alerts/digest", async (c) => {
  const denied = requireAdminAuth(c);
  if (denied) return denied;

  const body = await c.req.json<{ dryRun?: boolean }>().catch(() => ({} as { dryRun?: boolean }));
  const instance = await c.env.ALERT_DIGEST_WORKFLOW.create({
    params: { dryRun: body.dryRun === true },
  });
  return c.json({ ok: true, workflowId: instance.id, dryRun: body.dryRun === true });
});

// Retain GET for existing API consumers. The website submits form bodies.
apiRoutes.on(["GET", "POST"], "/vin-lookup", async (c) => {
  c.header("Cache-Control", "private, no-store");
  c.header("X-Robots-Tag", "noindex, nofollow");

  const input = c.req.method === "POST"
    ? (await c.req.parseBody().catch(() => ({vin: ""}))).vin
    : c.req.query("vin");
  const vin = typeof input === "string" ? input.trim().toUpperCase() : "";
  if (!vin || vin.length !== 17) {
    return c.json({ error: "Invalid VIN. Please provide a 17-character VIN." }, 400);
  }

  // Validate VIN characters (no I, O, Q)
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) {
    return c.json({ error: "Invalid VIN format. VINs do not contain the letters I, O, or Q." }, 400);
  }

  const officialVinUrl="https://www.nhtsa.gov/recalls";
  let scope:"vin"|"model-year"="vin", rows:NhtsaRecall[], vehicle:DecodedVin|undefined;
  try {
    const response=await fetch(`https://api.nhtsa.gov/recalls/recallsByVin?vin=${encodeURIComponent(vin)}`);
    if(!response.ok) {await response.body?.cancel();throw new Error('VIN-specific service unavailable');}
    rows=parseRecallResults(await response.json());
  } catch {
    scope="model-year";
    try {
      const decoded=await fetchRecallsByVin(vin, c.env?.NHTSA_VIN_SESSION_TS, c.env?.NHTSA_VIN_SESSION_KEY);
      vehicle={...decoded.vehicle, make: displayMakeName(decoded.vehicle.make)};rows=decoded.recalls;
    } catch {
      return c.json({error:"We couldn't retrieve recall records. You can still check open recalls directly with NHTSA.",officialVinUrl},502);
    }
  }
  const recalls=rows.map(r=>({campaign:r.NHTSACampaignNumber,component:r.Component,summary:r.Summary,consequence:r.Consequence,remedy:r.Remedy,date:r.ReportReceivedDate}));
  const label=vehicle ? `${vehicle.year} ${vehicle.make} ${vehicle.model} — VIN ${vin}` : `VIN ${vin}`;
  return c.json({vin,scope,vehicle,officialVinUrl,recalls,warningsHtml:safetyWarnings(recalls),count:recalls.length,checklistHtml:printChecklist(label,recalls.map(r=>({campaign:r.campaign,component:r.component||"Unspecified",remedy:r.remedy||""})))});

});

// Apply all migrations before repair; then ingest makes to discover missing aliases/years.
apiRoutes.post("/admin/repair-models", async (c) => {
  const denied = requireAdminAuth(c); if (denied) return denied;
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = MakeSlugBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const body = parsed.data;
  const makes=body.makeSlug ? [{slug:body.makeSlug}] : (await c.env.DB.prepare('SELECT slug FROM makes').all<{slug:string}>()).results;
  const workflows=[];
  for(const make of makes) {
    const instance=await c.env.INGESTION_WORKFLOW.create({params:{mode:'repair',targetMake:make.slug}});
    workflows.push({make:make.slug,id:instance.id});
  }
  return c.json({workflows},202);
});

apiRoutes.post("/admin/repair-summaries", async (c) => {
 const denied = requireAdminAuth(c); if (denied) return denied;
 const body=await c.req.json().catch(()=>({}));
 const parsed=z.object({afterId:z.number().int().min(0).default(0)}).safeParse(body);
 if(!parsed.success) return c.json({error:parsed.error.flatten()},400);
 return c.json(await repairTemporalSummaries(c.env.DB,parsed.data.afterId));
});

// Cascading selector returns only years backed by actual recall filings.
apiRoutes.get("/vehicles", async (c) => {
 const make=c.req.query("make") || "", model=c.req.query("model");
 if (!/^[a-z0-9-]+$/.test(make) || (model && !/^[a-z0-9-]+$/.test(model))) return c.json({options:[]},400);
 const sql = model
  ? `SELECT DISTINCT CAST(vy.year AS TEXT) as name,CAST(vy.year AS TEXT) as slug FROM vehicle_years vy JOIN models m ON m.id=vy.model_id JOIN makes mk ON mk.id=m.make_id JOIN recalls r ON r.vehicle_year_id=vy.id WHERE m.vehicle_type='passenger' AND mk.slug=? AND m.slug=? ORDER BY vy.year DESC`
  : `SELECT DISTINCT m.name,m.slug FROM models m JOIN makes mk ON mk.id=m.make_id JOIN vehicle_years vy ON vy.model_id=m.id JOIN recalls r ON r.vehicle_year_id=vy.id WHERE m.vehicle_type='passenger' AND mk.slug=? ORDER BY m.name`;
 const data=await c.env.DB.prepare(sql).bind(...(model ? [make,model] : [make])).all<{name:string;slug:string}>();
 c.header("Cache-Control","public, max-age=3600");
 return c.json({options:data.results});
});
