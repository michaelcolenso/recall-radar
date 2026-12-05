import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { fixtureDatabase } from "./helpers/database";
import { pageRoutes } from "../src/routes/pages";
import { seoRoutes } from "../src/routes/seo";
import { wellKnownRoutes, rootWellKnownRoutes } from "../src/routes/well-known";
import { adminRoutes } from "../src/routes/admin";
import { renderOgImage } from "../src/routes/og-image";
import { validateVin } from "../src/lib/nhtsa-client";
import { htmlToMarkdown, slugify } from "../src/lib/utils";
import { POPULAR_MAKES } from "../src/lib/constants";
import { officialRecallUrl } from "../src/lib/dealers";
import { anchorHistoricalRemedy } from "../src/etl/temporal-summaries";
import { buyingUsedCard } from "../src/templates/components/affiliate-box";
import { aboutTemplate } from "../src/templates/about";

test("validateVin trims whitespace without stripping invalid characters", () => {
  assert.equal(validateVin("1HGCM82633A004352!").valid, false);
  assert.equal(validateVin("1HGCM82633A00435I").valid, false);
  assert.equal(validateVin("5TDZK3EH1CS044883").valid, true);
  assert.equal(validateVin(" 1fa6p8th2f5410015 ").valid, true);
  assert.equal(validateVin("3VW2K7AJ4FM200000").valid, true);
});

test("renderOgImage validates make-model ownership, formats display make, and emits security headers", async () => {
  const { db, make, model, year, recall } = fixtureDatabase();
  const ford = make("FORD", "ford");
  const escapeModel = model(ford, "Escape", "escape");
  const escape2022 = year(escapeModel, 2022);
  recall(escape2022, "22V100000");

  const bmwMake = make("BMW", "bmw");
  const series3 = model(bmwMake, "3 Series", "3-series");
  year(series3, 2023);

  const env = { DB: db, SITE_URL: "https://example.com" } as unknown as Env;

  // Model belongs to Ford, not Ram
  const mismatched = await renderOgImage(env, "/og/ram/escape/2022.svg");
  assert.ok(mismatched);
  assert.equal(mismatched.status, 404);
  assert.equal(mismatched.headers.get("cache-control"), "no-store");
  assert.equal(mismatched.headers.get("x-frame-options"), "DENY");
  assert.equal(mismatched.headers.get("x-content-type-options"), "nosniff");

  // Valid Ram 1500
  const valid = await renderOgImage(env, "/og/ram/1500/2019.svg");
  assert.ok(valid);
  assert.equal(valid.status, 200);
  assert.equal(valid.headers.get("x-frame-options"), "DENY");
  assert.equal(valid.headers.get("x-content-type-options"), "nosniff");
  assert.ok(valid.headers.get("strict-transport-security"));
  assert.ok(valid.headers.get("content-security-policy"));
  const svg = await valid.text();
  assert.match(svg, /2019 Ram 1500/);
  assert.doesNotMatch(svg, /2019 RAM 1500/);

  // Uppercase brand (BMW) preserved
  const bmw = await renderOgImage(env, "/og/bmw/3-series/2023.svg");
  assert.ok(bmw);
  assert.equal(bmw.status, 200);
  assert.match(await bmw.text(), /2023 BMW 3 Series/);
});

test("component relatedRecalls avoids Cartesian multiplication and Vehicle JSON-LD uses page origin", async () => {
  const { db, sqlite, make, model, year, recall } = fixtureDatabase();

  // Add multiple SERVICE BRAKES, HYDRAULIC recalls to Ram 1500 2019
  const ram2019 = Number(
    sqlite
      .prepare(
        "SELECT vy.id FROM vehicle_years vy JOIN models m ON m.id=vy.model_id JOIN makes mk ON mk.id=m.make_id WHERE mk.slug='ram' AND m.slug='1500' AND vy.year=2019",
      )
      .get()!.id,
  );
  recall(ram2019, "19V001000", "CRITICAL", "SERVICE BRAKES, HYDRAULIC:FOUNDATION COMPONENTS");
  recall(ram2019, "19V002000", "CRITICAL", "SERVICE BRAKES, HYDRAULIC:LINES");
  recall(ram2019, "19V003000", "CRITICAL", "SERVICE BRAKES, HYDRAULIC:PEDALS");

  // Add 1 SERVICE BRAKES, HYDRAULIC recall to a separate passenger model
  const subaru = make("SUBARU", "subaru");
  const outback = model(subaru, "Outback", "outback");
  const outback2020 = year(outback, 2020);
  recall(outback2020, "20V555000", "CRITICAL", "SERVICE BRAKES, HYDRAULIC:SWITCHES");

  const app = new Hono().route("/", pageRoutes);
  const env = { DB: db, SITE_URL: "https://example.com" };
  const res = await app.request("/ram/1500/2019/service-brakes-hydraulic", {}, env);
  assert.equal(res.status, 200);
  const html = await res.text();

  // Outback 2020 should report 1 recall, never multiplied by Ram 1500's 3 recalls
  assert.match(html, /\/subaru\/outback\/2020[\s\S]*?1 SERVICE BRAKES, HYDRAULIC recall\b/);
  assert.doesNotMatch(html, /\/subaru\/outback\/2020[\s\S]*?3 SERVICE BRAKES, HYDRAULIC recalls\b/);

  const schemas = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) =>
    JSON.parse(m[1]),
  );
  const vehicle = schemas.find((s) => s["@type"] === "Vehicle");
  assert.ok(vehicle);
  assert.equal(vehicle.image, "https://example.com/og/ram/1500/2019.svg");
});

test("zero-recall year page omits FAQPage JSON-LD and buyingUsedCard uses proper grammar", async () => {
  const { db, sqlite, model, year } = fixtureDatabase();
  const hondaId = Number(sqlite.prepare("SELECT id FROM makes WHERE slug = 'honda'").get()!.id);
  const civic = model(hondaId, "Civic", "civic");
  year(civic, 2024);

  const app = new Hono().route("/", pageRoutes);
  const res = await app.request("/honda/civic/2024", {}, { DB: db, SITE_URL: "https://example.com" });
  assert.equal(res.status, 200);
  const html = await res.text();
  const schemas = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) =>
    JSON.parse(m[1]),
  );
  assert.equal(schemas.some((s) => s["@type"] === "FAQPage"), false);

  const cardZero = buyingUsedCard({ make: "Honda", model: "Civic", year: "2024", recallCount: 0 });
  assert.match(cardZero, /VIN-specific open recalls/);
  assert.doesNotMatch(cardZero, /\b0 recall/i);

  const cardOne = buyingUsedCard({ make: "Honda", model: "Civic", year: "2024", recallCount: 1 });
  assert.match(cardOne, /this 1 recall repair/);
  assert.doesNotMatch(cardOne, /1 repairs/);
});

test("/recall/:campaignNumber redirects lowercase to uppercase and supports Markdown negotiation", async () => {
  const { db } = fixtureDatabase();
  const app = new Hono().route("/", pageRoutes);
  const env = { DB: db, SITE_URL: "https://example.com" };

  const redirectRes = await app.request("/recall/24v653000?ref=test", {}, env);
  assert.equal(redirectRes.status, 301);
  assert.equal(redirectRes.headers.get("location"), "/recall/24V653000?ref=test");

  const mdRes = await app.request(
    "/recall/24V653000",
    { headers: { Accept: "text/markdown" } },
    env,
  );
  assert.equal(mdRes.status, 200);
  assert.equal(mdRes.headers.get("content-type"), "text/markdown; charset=utf-8");
  const md = await mdRes.text();
  assert.match(md, /24V653000/);
  assert.doesNotMatch(md, /<style|<script/i);
});

test("/vin/:vin sets private no-store, noindex without canonical, and brand-cased make", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("decodevinvalues")) {
      return new Response(
        JSON.stringify({
          Count: 1,
          Results: [
            {
              Make: "TOYOTA",
              Model: "Camry",
              ModelYear: "2020",
              ErrorCode: "0",
              ErrorText: "0 - VIN decoded clean.",
              BodyClass: "Sedan/Saloon",
              VehicleType: "PASSENGER CAR",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("recallsByVehicle")) {
      return new Response(
        JSON.stringify({
          Count: 1,
          results: [
            {
              NHTSACampaignNumber: "20V012000",
              ReportReceivedDate: "13/01/2020",
              Component: "FUEL SYSTEM, GASOLINE",
              Manufacturer: "Toyota Motor Engineering",
              Summary: "Low-pressure fuel pump may fail.",
              Consequence: "Engine stall increases crash risk.",
              Remedy: "Dealers will replace the fuel pump free of charge.",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`);
  }) as typeof fetch;

  try {
    const app = new Hono().route("/", pageRoutes);
    const res = await app.request(
      "/vin/5TDZK3EH1CS044883",
      {},
      { DB: fixtureDatabase().db, SITE_URL: "https://example.com" },
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");

    const html = await res.text();
    assert.match(html, /name="robots" content="noindex, follow"/);
    assert.doesNotMatch(html, /rel="canonical"/);
    assert.match(html, /2020 Toyota Camry/);
    assert.doesNotMatch(html, /2020 TOYOTA Camry/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/sitemap.xml serves sitemapindex, valid shards return 200, and invalid shard pages return uncached 404", async () => {
  const { db } = fixtureDatabase();
  const app = new Hono().route("/", seoRoutes);
  const env = { DB: db, SITE_URL: "https://example.com" };

  const indexRes = await app.request("/sitemap.xml", {}, env);
  assert.equal(indexRes.status, 200);
  assert.ok(indexRes.headers.get("cache-control"));
  const xml = await indexRes.text();
  assert.match(xml, /<sitemapindex/);
  assert.match(xml, /sitemap-years-1\.xml/);

  for (const validPath of ["/sitemap-years-1.xml", "/sitemap-components-1.xml", "/sitemap-campaigns-1.xml"]) {
    const res = await app.request(validPath, {}, env);
    assert.equal(res.status, 200, validPath);
    assert.ok(res.headers.get("cache-control"), validPath);
    assert.match(await res.text(), /<urlset/, validPath);
  }

  for (const invalidPath of ["/sitemap-years-abc.xml", "/sitemap-years-0.xml", "/sitemap-years-99.xml"]) {
    const res = await app.request(invalidPath, {}, env);
    assert.equal(res.status, 404, invalidPath);
    assert.equal(res.headers.get("cache-control"), "no-store", invalidPath);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow", invalidPath);
  }
});

test("htmlToMarkdown strips head, style, script, svg, nav, and footer chrome", () => {
  const html = `
    <html>
      <head><title>Ignored Title</title><style>.x{color:red}</style></head>
      <body>
        <nav><a href="/">Nav Link</a></nav>
        <main><h1>Visible Heading</h1><p>Body paragraph.</p><svg><text>SVG Noise</text></svg></main>
        <script>console.log("secret");</script>
        <footer>Footer text</footer>
      </body>
    </html>
  `;
  const md = htmlToMarkdown(html);
  assert.match(md, /# Visible Heading/);
  assert.match(md, /Body paragraph\./);
  assert.doesNotMatch(md, /Ignored Title|color:red|Nav Link|SVG Noise|console\.log|Footer text/);
});

test("agent-skills SHA-256 digests match skill files on disk and OAuth discovery endpoints return 404", async () => {
  const app = new Hono()
    .route("/.well-known", wellKnownRoutes)
    .route("/", rootWellKnownRoutes);
  const env = { SITE_URL: "https://example.com" };

  const indexRes = await app.request("/.well-known/agent-skills/index.json", {}, env);
  assert.equal(indexRes.status, 200);
  const payload = (await indexRes.json()) as {
    skills: Array<{ name: string; url: string; digest: string }>;
  };
  assert.equal(payload.skills.length, 3);

  const skillsDir = join(process.cwd(), "public/.well-known/agent-skills");
  for (const skill of payload.skills) {
    const filename = skill.url.split("/").pop()!;
    const bytes = readFileSync(join(skillsDir, filename));
    const expected = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    assert.equal(skill.digest, expected, `Digest mismatch for ${filename}`);
  }

  for (const removed of [
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource",
    "/.well-known/openid-configuration",
  ]) {
    const res = await app.request(removed, {}, env);
    assert.equal(res.status, 404, removed);
  }

  const authRes = await app.request("/auth.md", {}, env);
  assert.equal(authRes.status, 200);
  assert.match(await authRes.text(), /GET https:\/\/example\.com\/api\/vehicles/);
});

test("anchorHistoricalRemedy preserves 'as soon as possible'", () => {
  const source = "Please contact your dealer as soon as possible to schedule this repair.";
  const rewritten = anchorHistoricalRemedy(source, "2020-05-01", "2026-12-05");
  assert.match(rewritten, /as soon as possible/);
});

test("officialRecallUrl returns an OEM recall lookup URL for all 30 POPULAR_MAKES", () => {
  assert.equal(POPULAR_MAKES.length, 30);
  for (const makeName of POPULAR_MAKES) {
    const slug = slugify(makeName);
    const url = officialRecallUrl(slug);
    assert.ok(url && url.startsWith("https://"), `Missing OEM URL for ${makeName} (${slug})`);
  }
});

test("/about renders contact section and /admin returns uncached noindex HTML without Tailwind CDN", async () => {
  const { db } = fixtureDatabase();
  const app = new Hono()
    .route("/", adminRoutes)
    .route("/", pageRoutes);

  const aboutWithoutEmail = await app.request("/about", {}, { DB: db, SITE_URL: "https://example.com" });
  assert.equal(aboutWithoutEmail.status, 200);
  const aboutHtml = await aboutWithoutEmail.text();
  assert.match(aboutHtml, /id="contact"/);
  assert.match(aboutHtml, /Contact &amp; Data Requests/);

  const aboutWithEmail = aboutTemplate("https://example.com", "privacy@recalledrides.com");
  assert.match(aboutWithEmail, /mailto:privacy@recalledrides\.com/);

  const adminRes = await app.request("/admin", {}, { DB: db, SITE_URL: "https://example.com" });
  assert.equal(adminRes.status, 200);
  assert.equal(adminRes.headers.get("cache-control"), "no-store");
  assert.equal(adminRes.headers.get("x-robots-tag"), "noindex, nofollow");
  const adminHtml = await adminRes.text();
  assert.doesNotMatch(adminHtml, /cdn\.tailwindcss\.com/);
  assert.match(adminHtml, /<style>/);
});
