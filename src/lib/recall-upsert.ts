/**
 * Shared recall upsert used by every ingestion path (delta and full/backfill/single-make).
 *
 * Bind order: vehicle_year_id, nhtsa_campaign_number, report_received_date, component,
 * manufacturer, source_models, summary_raw, consequence_raw, remedy_raw, severity_level,
 * created_at, updated_at.
 *
 * When NHTSA changes any raw text, the LLM enrichment was written from the old text and
 * no longer matches the official record. Readers prefer `*_enriched` over `*_raw`
 * (recall cards, campaign pages, MCP, alert digests, symptom search), so clearing only
 * `enriched_at` would show stale AI text under an "NHTSA Official Language" label. The
 * enrichment columns are therefore cleared together with `enriched_at`, which also queues
 * the recall for re-enrichment (the runner selects `enriched_at IS NULL`).
 *
 * SQLite evaluates every SET expression against the pre-update row, so `recalls.*_raw`
 * below is the old text even though the same statement overwrites it.
 */
const RAW_TEXT_CHANGED = `(recalls.summary_raw != excluded.summary_raw
         OR recalls.consequence_raw != excluded.consequence_raw
         OR recalls.remedy_raw != excluded.remedy_raw)`;

const clearIfRawChanged = (column: string) =>
  `${column} = CASE WHEN ${RAW_TEXT_CHANGED} THEN NULL ELSE recalls.${column} END`;

export const ENRICHMENT_COLUMNS = [
  "summary_enriched",
  "consequence_enriched",
  "remedy_enriched",
  "enrichment_quality_score",
  "enrichment_model",
  "enriched_at",
] as const;

export const RECALL_UPSERT_SQL = `INSERT INTO recalls (
     vehicle_year_id, nhtsa_campaign_number, report_received_date,
     component, manufacturer, source_models, summary_raw, consequence_raw, remedy_raw,
     severity_level, created_at, updated_at
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT (nhtsa_campaign_number, vehicle_year_id) DO UPDATE SET
     updated_at = excluded.updated_at,
     report_received_date = excluded.report_received_date,
     component = excluded.component,
     manufacturer = excluded.manufacturer,
     source_models = excluded.source_models,
     summary_raw = excluded.summary_raw,
     consequence_raw = excluded.consequence_raw,
     remedy_raw = excluded.remedy_raw,
     severity_level = excluded.severity_level,
     ${ENRICHMENT_COLUMNS.map(clearIfRawChanged).join(",\n     ")}`;
