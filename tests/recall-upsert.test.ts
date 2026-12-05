import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { fixtureDatabase } from "./helpers/database";
import { RECALL_UPSERT_SQL } from "../src/lib/recall-upsert";
import { recallCard } from "../src/templates/components/recall-card";
import { pageRoutes } from "../src/routes/pages";

const CAMPAIGN = "24V653000";
const STALE_AI_TEXT = "Plain-English rewrite of the OLD remedy";
const ENRICHED_AT = "2026-11-01T00:00:00.000Z";

function setup() {
  const fx = fixtureDatabase();
  const { sqlite, ram2019 } = fx;
  sqlite
    .prepare(
      `UPDATE recalls SET summary_enriched = ?, consequence_enriched = ?, remedy_enriched = ?,
         enrichment_quality_score = 90, enrichment_model = 'test-model', enriched_at = ?
       WHERE nhtsa_campaign_number = ? AND vehicle_year_id = ?`,
    )
    .run("AI summary", "AI consequence", STALE_AI_TEXT, ENRICHED_AT, CAMPAIGN, ram2019);
  const current = sqlite
    .prepare("SELECT * FROM recalls WHERE nhtsa_campaign_number = ? AND vehicle_year_id = ?")
    .get(CAMPAIGN, ram2019) as Record<string, any>;
  const upsert = (overrides: { summary?: string; consequence?: string; remedy?: string }) =>
    sqlite
      .prepare(RECALL_UPSERT_SQL)
      .run(
        ram2019,
        CAMPAIGN,
        current.report_received_date,
        current.component,
        "RAM",
        "[]",
        overrides.summary ?? current.summary_raw,
        overrides.consequence ?? current.consequence_raw,
        overrides.remedy ?? current.remedy_raw,
        current.severity_level,
        "2026-12-05T00:00:00.000Z",
        "2026-12-05T00:00:00.000Z",
      );
  const row = () =>
    sqlite
      .prepare("SELECT * FROM recalls WHERE nhtsa_campaign_number = ? AND vehicle_year_id = ?")
      .get(CAMPAIGN, ram2019) as Record<string, any>;
  return { ...fx, upsert, row };
}

test("recall upsert keeps enrichment when NHTSA raw text is unchanged", () => {
  const { upsert, row } = setup();
  upsert({});
  const r = row();
  assert.equal(r.enriched_at, ENRICHED_AT);
  assert.equal(r.remedy_enriched, STALE_AI_TEXT);
  assert.equal(r.enrichment_model, "test-model");
});

for (const field of ["summary", "consequence", "remedy"] as const) {
  test(`recall upsert discards all enrichment when NHTSA ${field} text changes`, () => {
    const { upsert, row } = setup();
    upsert({ [field]: `Corrected official ${field} text.` });
    const r = row();
    assert.equal(r[`${field}_raw`], `Corrected official ${field} text.`);
    for (const col of [
      "summary_enriched",
      "consequence_enriched",
      "remedy_enriched",
      "enrichment_quality_score",
      "enrichment_model",
      "enriched_at",
    ]) {
      assert.equal(r[col], null, `${col} should be cleared`);
    }
  });
}

test("recall card shows corrected official text, not stale AI text, after a raw change", () => {
  const { upsert, row } = setup();
  upsert({ remedy: "Corrected official remedy: replace the module." });
  const html = recallCard(row() as any, "ram");
  assert.match(html, /NHTSA Official Language/);
  assert.match(html, /Corrected official remedy: replace the module\./);
  assert.doesNotMatch(html, new RegExp(STALE_AI_TEXT));
});

test("campaign page shows corrected official text, not stale AI text, after a raw change", async () => {
  const { db, upsert } = setup();
  upsert({ remedy: "Corrected official remedy: replace the module." });
  const app = new Hono().route("/", pageRoutes);
  const res = await app.request(`/recall/${CAMPAIGN}`, {}, { DB: db, SITE_URL: "https://example.com" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /NHTSA Official Language/);
  assert.match(html, /Corrected official remedy: replace the module\./);
  assert.doesNotMatch(html, new RegExp(STALE_AI_TEXT));
});

test("MCP-style COALESCE readers return corrected official text after a raw change", () => {
  const { sqlite, ram2019, upsert } = setup();
  upsert({ remedy: "Corrected official remedy: replace the module." });
  const r = sqlite
    .prepare(
      `SELECT COALESCE(remedy_enriched, remedy_raw) AS remedy FROM recalls
       WHERE nhtsa_campaign_number = ? AND vehicle_year_id = ?`,
    )
    .get(CAMPAIGN, ram2019) as { remedy: string };
  assert.equal(r.remedy, "Corrected official remedy: replace the module.");
});
