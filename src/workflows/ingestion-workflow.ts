import { scoreVehicleYearsBatch } from "../lib/risk-score-batch";
import { repairCanonicalModels } from "../etl/repair-models";
import { normalizeModel, canonicalModelGroups } from "../etl/normalize-models";
import { z } from "zod";
import { WorkflowEntrypoint, WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { POPULAR_MAKES, DEFAULT_YEAR_START, YEAR_MAX } from "../lib/constants";
import { fetchAllMakes, fetchModelsForMake, fetchCanonicalRecalls } from "../lib/nhtsa-client";
import { classifySeverity } from "../lib/severity";
import { scoreVehicleYear } from "../lib/risk-score";
import { slugify, parseNhtsaDate } from "../lib/utils";

const IngestionParamsSchema = z
  .object({
    mode: z.enum(["full", "makes-only", "single-make", "delta", "backfill", "repair"]),
    targetMake: z.string().optional(),
    yearStart: z.number().int().min(1966).max(YEAR_MAX).optional(),
    yearEnd: z.number().int().min(1966).max(YEAR_MAX).optional(),
    // delta mode: skip vehicle_year rows checked within this many hours (default 144 = 6 days)
    deltaThresholdHours: z.number().int().min(1).max(8760).optional(),
    // kick off the enrichment workflow once ingestion completes (used by the weekly cron)
    chainEnrichment: z.boolean().optional(),
  })
  .refine((d) => d.yearStart == null || d.yearEnd == null || d.yearStart <= d.yearEnd, {
    message: "yearStart must be <= yearEnd",
  });

export type IngestionParams = z.infer<typeof IngestionParamsSchema>;

interface StaleRow {
  model_id: number;
  year: number;
  model_name: string;
  model_slug: string;
  make_name: string;
}

const MODELS_PER_BATCH = 10;
const YEARS_PER_BATCH = 5;
const NHTSA_RATE_LIMIT_MS = 300;

export class IngestionWorkflow extends WorkflowEntrypoint<Env, IngestionParams> {
  async run(event: WorkflowEvent<IngestionParams>, step: WorkflowStep) {
    const startedAt = await step.do("ingestion-start-time", async () => new Date().toISOString());

    const parseResult = IngestionParamsSchema.safeParse(event.payload);
    if (!parseResult.success) {
      await this._logRun(startedAt, "unknown", undefined, "failed", 0, 0, parseResult.error.message);
      return { ok: false, error: parseResult.error.message };
    }

    const { mode, targetMake, yearStart, yearEnd, deltaThresholdHours, chainEnrichment } = parseResult.data;

    if (mode === "repair") {
      if (!targetMake) throw new Error("Repair workflows require a target make");
      const sourceModels = await step.do("repair-model-list", async () => (await this.env.DB.prepare(`SELECT m.id,m.name,m.slug,mk.name as make_name FROM models m JOIN makes mk ON mk.id=m.make_id WHERE mk.slug=?`).bind(slugify(targetMake)).all<{id:number;name:string;slug:string;make_name:string}>()).results);
      // One bounded unit per source model-year; source rows remain as audit shells.
      const work: {modelId:number;year?:number}[] = [];
      for (const row of sourceModels) {
        const canonical=normalizeModel(row.make_name,row.name);
        if(canonical.vehicleType !== 'passenger' || canonical.slug === row.slug && canonical.make === row.make_name) continue;
        const years=await step.do(`repair-years-${row.id}`,async()=> (await this.env.DB.prepare('SELECT year FROM vehicle_years WHERE model_id=? AND (EXISTS(SELECT 1 FROM recalls r WHERE r.vehicle_year_id=vehicle_years.id) OR EXISTS(SELECT 1 FROM alert_subscriptions s WHERE s.vehicle_year_id=vehicle_years.id))').bind(row.id).all<{year:number}>()).results);
        if(!years.length) work.push({modelId:row.id});
        else for(const rowYear of years) work.push({modelId:row.id,year:rowYear.year});
      }
      let merged=0,scored=0;
      for(let i=0;i<work.length;i+=3) {
        merged+=await step.do(`repair-batch-${i}`,async()=>{
          let count=0;
          for(const item of work.slice(i,i+3)) count+=(await repairCanonicalModels(this.env.DB,{sourceModelId:item.modelId,sourceYear:item.year,rescore:false})).merged;
          return count;
        });
      }
      await step.do('classify-existing-vehicle-types',async()=>{
        const statements=sourceModels.map(row=>this.env.DB.prepare('UPDATE models SET vehicle_type=? WHERE id=?').bind(normalizeModel(row.make_name,row.name).vehicleType,row.id));
        for(let i=0;i<statements.length;i+=100) await this.env.DB.batch(statements.slice(i,i+100));
      });
      const vehicleYears=await step.do('repair-score-list',async()=> (await this.env.DB.prepare(`SELECT vy.id FROM vehicle_years vy JOIN models m ON m.id=vy.model_id JOIN makes mk ON mk.id=m.make_id WHERE mk.slug=?`).bind(slugify(targetMake)).all<{id:number}>()).results);
      for(let i=0;i<vehicleYears.length;i+=100) {
        scored+=await step.do(`repair-score-${i}`,async()=>scoreVehicleYearsBatch(this.env.DB,vehicleYears.slice(i,i+100).map(row=>row.id)));
      }
      await step.do('log-repair',()=>this._logRun(startedAt,'repair',targetMake,'completed',merged,scored));
      return {ok:true,merged,scored};
    }

    const startYear = yearStart ?? DEFAULT_YEAR_START;
    // new Date() is safe here — run() executes in a live request context, not at module init time
    const endYear = yearEnd ?? new Date().getFullYear() + 1;

    // ── Step 1: Fetch all makes from vPIC ──────────────────────────
    const allMakes = await step.do(
      "fetch-all-makes",
      {
        retries: { limit: 3, delay: "2 seconds", backoff: "exponential" },
        timeout: "60 seconds",
      },
      fetchAllMakes,
    );

    // ── Step 2: Filter and upsert makes ───────────────────────────
    const filteredMakes = await step.do("filter-and-upsert-makes", async () => {
      const targetMakeList = mode === "single-make" && targetMake ? [targetMake.toUpperCase()] : [...POPULAR_MAKES];

      const filtered = allMakes.filter((m) => targetMakeList.includes(m.Make_Name.toUpperCase()));

      const batch = filtered.map((make) => {
        const makeSlug = slugify(make.Make_Name);
        const now = new Date().toISOString();
        return this.env.DB.prepare(
          `INSERT INTO makes (name, slug, nhtsa_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (slug) DO UPDATE SET updated_at = excluded.updated_at, nhtsa_id = excluded.nhtsa_id`,
        ).bind(make.Make_Name, makeSlug, make.Make_ID, now, now);
      });

      if (batch.length > 0) {
        await this.env.DB.batch(batch);
      }

      return filtered;
    });

    if (mode === "makes-only") {
      await step.do("log-ingestion-run", () =>
        this._logRun(startedAt, mode, targetMake, "completed", filteredMakes.length, filteredMakes.length),
      );
      return { ok: true };
    }

    const allErrors: string[] = [];
    let totalRecordsSaved = 0;

    // ── Delta mode: process only stale vehicle-year combos ─────────
    if (mode === "delta") {
      const thresholdIso = await step.do("delta-threshold-time", async () =>
        new Date(Date.now() - (deltaThresholdHours ?? 144) * 3_600_000).toISOString(),
      );

      const sourceGroups = new Map<string, ReturnType<typeof canonicalModelGroups>>();
      // Ensure models are up to date before searching for stale/missing combos.
      // Without this, a fresh DB (or newly added models) can never be ingested in delta mode.
      for (const make of filteredMakes) {
        const makeSlug = slugify(make.Make_Name);

        const models = await step.do(`delta-fetch-models-${makeSlug}`, {
          retries: { limit: 3, delay: "2 seconds", backoff: "exponential" },
          timeout: "60 seconds",
        }, () => fetchModelsForMake(make.Make_ID));

        const canonicalModels = canonicalModelGroups(make.Make_Name, models);
        sourceGroups.set(make.Make_Name, canonicalModels);
        await step.do(`delta-upsert-models-${makeSlug}`, async () => {
          const makeRecord = await this.env.DB.prepare("SELECT id FROM makes WHERE slug = ?")
            .bind(makeSlug).first<{ id: number }>();
          if (!makeRecord) return;

          const now = new Date().toISOString();
          for (const model of canonicalModels) {
            const modelSlug = model.slug;
            await this.env.DB.prepare(
              `INSERT INTO models (make_id, name, slug, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (make_id, slug) DO UPDATE SET updated_at = excluded.updated_at`
            ).bind(makeRecord.id, model.name, modelSlug, now, now).run();
          }
        });
      }

      const makeNames = filteredMakes.map((m) => m.Make_Name);
      if (makeNames.length === 0) {
        await step.do("log-ingestion-run", () =>
          this._logRun(startedAt, mode, targetMake, "completed", 0, 0)
        );
        return { ok: true, recordsSaved: 0 };
      }

      const placeholders = makeNames.map(() => "?").join(",");

      const staleRows = await step.do("fetch-stale-combos", async () => {
        const result = await this.env.DB.prepare(
          `WITH RECURSIVE years(year) AS (SELECT ? UNION ALL SELECT year+1 FROM years WHERE year < ?)
           SELECT m.id AS model_id, years.year,
                  m.name AS model_name, m.slug AS model_slug, mk.name AS make_name
           FROM models m JOIN makes mk ON mk.id=m.make_id
           CROSS JOIN years LEFT JOIN vehicle_years vy ON vy.model_id=m.id AND vy.year=years.year
           LEFT JOIN vehicle_lookup_checks checks ON checks.model_id=m.id AND checks.year=years.year
           WHERE m.vehicle_type='passenger' AND mk.name IN (${placeholders})
             AND (COALESCE(checks.checked_at,vy.last_ingested_at) IS NULL OR COALESCE(checks.checked_at,vy.last_ingested_at) < ?)
           ORDER BY years.year DESC, m.id
           LIMIT 5000`
        )
          .bind(startYear, endYear, ...makeNames, thresholdIso)
          .all<StaleRow>();
        return result.results.filter(row => normalizeModel(row.make_name,row.model_name).slug === row.model_slug);
      });

      // Batch stale rows using same recall-upsert logic (10 per step keeps max steps ~565, well below 1,024)
      const batches: StaleRow[][] = [];
      for (let i = 0; i < staleRows.length; i += MODELS_PER_BATCH) {
        batches.push(staleRows.slice(i, i + MODELS_PER_BATCH));
      }

      for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
        const batch = batches[batchIdx];
        const result = await step.do(`delta-batch-${batchIdx}`, async () => {
          let count = 0;
          const batchErrors: string[] = [];
          for (const row of batch) {
            try {
              await new Promise((r) => setTimeout(r, NHTSA_RATE_LIMIT_MS));
              const recalls = await fetchCanonicalRecalls(row.make_name, row.model_name, row.year, sourceGroups.get(row.make_name)?.find(m => m.name === row.model_name)?.sources);
              const now = new Date().toISOString();
              await this.env.DB.prepare(`INSERT INTO vehicle_lookup_checks(model_id,year,checked_at) VALUES(?,?,?) ON CONFLICT(model_id,year) DO UPDATE SET checked_at=excluded.checked_at`).bind(row.model_id,row.year,now).run();
              if (recalls.length === 0) continue;

              await this.env.DB.prepare(
                `INSERT INTO vehicle_years (model_id, year, created_at, updated_at, last_ingested_at)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (model_id, year) DO UPDATE SET
                   updated_at = excluded.updated_at,
                   last_ingested_at = excluded.last_ingested_at`,
              )
                .bind(row.model_id, row.year, now, now, now)
                .run();

              const vyRecord = await this.env.DB.prepare("SELECT id FROM vehicle_years WHERE model_id = ? AND year = ?")
                .bind(row.model_id, row.year)
                .first<{ id: number }>();
              if (!vyRecord) continue;

              for (const recall of recalls) {
                await this.env.DB.prepare(
                  `INSERT INTO recalls (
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
                     enriched_at = CASE
                       WHEN recalls.summary_raw != excluded.summary_raw
                         OR recalls.consequence_raw != excluded.consequence_raw
                         OR recalls.remedy_raw != excluded.remedy_raw
                       THEN NULL
                       ELSE recalls.enriched_at
                     END`,
                )
                  .bind(
                    vyRecord.id,
                    recall.NHTSACampaignNumber,
                    parseNhtsaDate(recall.ReportReceivedDate),
                    recall.Component,
                    recall.Manufacturer || null,
                    JSON.stringify(recall.SourceModels ?? []),
                    recall.Summary,
                    recall.Consequence,
                    recall.Remedy,
                    classifySeverity(recall.Component),
                    now,
                    now,
                  )
                  .run();
                count++;
              }

              // Update risk score for this vehicle year
              try {
                await scoreVehicleYear(this.env.DB, vyRecord.id);
              } catch (scoreErr) {
                console.error(`Failed to score vehicle_year ${vyRecord.id}: ${String(scoreErr)}`);
              }
            } catch (err) {
              const msg = `${row.make_name} ${row.model_name} ${row.year}: ${String(err)}`;
              console.error(msg);
              batchErrors.push(msg);
            }
          }
          return { count, errors: batchErrors };
        });
        totalRecordsSaved += result.count ?? 0;
        if (Array.isArray(result.errors)) {
          allErrors.push(...result.errors);
        }
      }

      const finalStatus = allErrors.length > 0 ? "completed-with-errors" : "completed";
      const errorSummary =
        allErrors.length > 0
          ? `${allErrors.length} errors: ${allErrors.slice(0, 5).join("; ")}${allErrors.length > 5 ? " …" : ""}`
          : undefined;

      await step.do("log-ingestion-run", () =>
        this._logRun(startedAt, mode, targetMake, finalStatus, totalRecordsSaved, totalRecordsSaved, errorSummary),
      );
      if (chainEnrichment) await this._triggerEnrichment(step);
      return { ok: true, recordsSaved: totalRecordsSaved };
    }

    // ── Full / backfill / single-make: iterate models × batched years ──
    for (const make of filteredMakes) {
      const makeSlug = slugify(make.Make_Name);

      const models = await step.do(
        `fetch-models-${makeSlug}`,
        {
          retries: { limit: 3, delay: "2 seconds", backoff: "exponential" },
          timeout: "60 seconds",
        },
        () => fetchModelsForMake(make.Make_ID),
      );

      const upsertedModels = await step.do(`upsert-models-${makeSlug}`, async () => {
        const makeRecord = await this.env.DB.prepare("SELECT id FROM makes WHERE slug = ?")
          .bind(makeSlug)
          .first<{ id: number }>();
        if (!makeRecord) return [];

        const now = new Date().toISOString();
        const batch: D1PreparedStatement[] = [];
        const modelData: Array<{ name: string; slug: string; sources: string[] }> = [];

        for (const model of canonicalModelGroups(make.Make_Name, models)) {
          const modelSlug = model.slug;
          batch.push(
            this.env.DB.prepare(
              `INSERT INTO models (make_id, name, slug, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (make_id, slug) DO UPDATE SET updated_at = excluded.updated_at`,
            ).bind(makeRecord.id, model.name, modelSlug, now, now),
          );
          modelData.push({ name: model.name, slug: modelSlug, sources: model.sources });
        }

        if (batch.length > 0) {
          // Perform all inserts in one batch
          await this.env.DB.batch(batch);
        }

        // Fetch back all IDs in a second batch to ensure we have them correctly
        const idQueries = modelData.map((m) =>
          this.env.DB.prepare("SELECT id FROM models WHERE make_id = ? AND slug = ?").bind(makeRecord.id, m.slug),
        );
        const idResults = await this.env.DB.batch<{ id: number }>(idQueries);

        return modelData
          .map((m, idx) => ({
            modelId: idResults[idx].results[0]?.id || 0,
            modelName: m.name,
            sources: m.sources,
            modelSlug: m.slug,
            makeDbId: makeRecord.id,
          }))
          .filter((m) => m.modelId > 0);
      });

      // Batch years in groups of YEARS_PER_BATCH to stay safely below the 1,024-step cap
      for (const model of upsertedModels) {
        const years: number[] = [];
        for (let y = startYear; y <= endYear; y++) years.push(y);

        for (let yIdx = 0; yIdx < years.length; yIdx += YEARS_PER_BATCH) {
          const batchYears = years.slice(yIdx, yIdx + YEARS_PER_BATCH);
          const label = `recalls-${makeSlug}-${model.modelSlug}-${batchYears[0]}-${batchYears[batchYears.length - 1]}`;
          const result = await step.do(label, async () => {
            let count = 0;
            const errors: string[] = [];

            for (const year of batchYears) {
              const now = new Date().toISOString();

              if (mode === "backfill") {
                const existing = await this.env.DB.prepare(
                  "SELECT last_ingested_at FROM vehicle_years WHERE model_id = ? AND year = ?",
                )
                  .bind(model.modelId, year)
                  .first<{ last_ingested_at: string | null }>();
                if (existing?.last_ingested_at) continue;
              }

              try {
                // fetchRecallsForVehicle already includes a 300ms delay
                const recalls = await fetchCanonicalRecalls(make.Make_Name, model.modelName, year, model.sources);

                await this.env.DB.prepare(`INSERT INTO vehicle_lookup_checks(model_id,year,checked_at) VALUES(?,?,?) ON CONFLICT(model_id,year) DO UPDATE SET checked_at=excluded.checked_at`).bind(model.modelId,year,now).run();
                if (recalls.length === 0) continue;

                // Upsert only years supported by actual NHTSA filings
                const vy = await this.env.DB.prepare(
                  `INSERT INTO vehicle_years (model_id, year, created_at, updated_at, last_ingested_at)
                   VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT (model_id, year) DO UPDATE SET
                     updated_at = excluded.updated_at,
                     last_ingested_at = excluded.last_ingested_at
                   RETURNING id`,
                )
                  .bind(model.modelId, year, now, now, now)
                  .first<{ id: number }>();

                if (vy && recalls.length > 0) {
                  const recallStmts = recalls.map((recall) =>
                    this.env.DB.prepare(
                      `INSERT INTO recalls (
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
                         enriched_at = CASE
                           WHEN recalls.summary_raw != excluded.summary_raw
                             OR recalls.consequence_raw != excluded.consequence_raw
                             OR recalls.remedy_raw != excluded.remedy_raw
                           THEN NULL
                           ELSE recalls.enriched_at
                         END`,
                    ).bind(
                      vy.id,
                      recall.NHTSACampaignNumber,
                      parseNhtsaDate(recall.ReportReceivedDate),
                      recall.Component,
                      recall.Manufacturer || null,
                      JSON.stringify(recall.SourceModels ?? []),
                      recall.Summary,
                      recall.Consequence,
                      recall.Remedy,
                      classifySeverity(recall.Component),
                      now,
                      now,
                    ),
                  );
                  await this.env.DB.batch(recallStmts);
                  count += recalls.length;

                  // Update risk score for this vehicle year
                  try {
                    await scoreVehicleYear(this.env.DB, vy.id);
                  } catch (scoreErr) {
                    console.error(`Failed to score vehicle_year ${vy.id}: ${String(scoreErr)}`);
                  }
                }
              } catch (err) {
                errors.push(`${make.Make_Name} ${model.modelName} ${year}: ${String(err)}`);
              }
            }

            return { count, errors };
          });

          totalRecordsSaved += result.count ?? 0;
          if (Array.isArray(result.errors)) {
            allErrors.push(...result.errors);
          }
        }
      }
    }

    const finalStatus = allErrors.length > 0 ? "completed-with-errors" : "completed";
    const errorSummary =
      allErrors.length > 0
        ? `${allErrors.length} errors: ${allErrors.slice(0, 5).join("; ")}${allErrors.length > 5 ? " …" : ""}`
        : undefined;

    await step.do("log-ingestion-run", () =>
      this._logRun(startedAt, mode, targetMake, finalStatus, totalRecordsSaved, totalRecordsSaved, errorSummary),
    );

    if (chainEnrichment) await this._triggerEnrichment(step);

    return { ok: true, recordsSaved: totalRecordsSaved };
  }

  private async _triggerEnrichment(step: WorkflowStep) {
    await step.do(
      "trigger-enrichment",
      { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" } },
      async () => {
        await this.env.ENRICHMENT_WORKFLOW.create({
          params: { batchSize: 8 },
        });
      },
    );
  }


  private async _logRun(
    startedAt: string,
    runType: string,
    targetMake: string | undefined,
    status: string,
    recordsFound: number,
    recordsSaved: number,
    errorMessage?: string,
  ) {
    await this.env.DB.prepare(
      `INSERT INTO ingestion_logs
         (run_type, target_make, status, records_found, records_saved, error_message, started_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        runType,
        targetMake ?? null,
        status,
        recordsFound,
        recordsSaved,
        errorMessage ?? null,
        startedAt,
        new Date().toISOString(),
      )
      .run();
  }
}
