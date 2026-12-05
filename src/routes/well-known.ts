import { Hono } from "hono";

export const wellKnownRoutes = new Hono<{ Bindings: Env }>();
export const rootWellKnownRoutes = new Hono<{ Bindings: Env }>();

const API_VERSION = "1.0.0";

// OpenAPI specification stub for service-desc discovery
wellKnownRoutes.get("/openapi.json", (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  return c.json(
    {
      openapi: "3.1.0",
      info: {
        title: "Recalled Rides API",
        version: API_VERSION,
        description: "Vehicle safety recall lookup and admin pipeline API",
      },
      servers: [{ url: `${siteUrl}/api` }],
      paths: {
        "/search": {
          get: {
            summary: "Vehicle search typeahead",
            parameters: [{ name: "q", in: "query", required: true, schema: { type: "string" } }],
            responses: {
              "200": {
                description: "Search results",
                content: { "application/json": { schema: { type: "object" } } },
              },
            },
          },
        },
        "/vehicles": {
          get: {
            summary: "List recalled passenger models or model years",
            parameters: [
              { name: "make", in: "query", required: true, schema: { type: "string" } },
              { name: "model", in: "query", required: false, schema: { type: "string" } },
            ],
            responses: {
              "200": {
                description: "Cascading vehicle options",
                content: { "application/json": { schema: { type: "object" } } },
              },
            },
          },
        },
        "/admin/ingest": {
          post: {
            summary: "Trigger ingestion workflow",
            security: [{ bearerAuth: [] }],
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      mode: { type: "string", enum: ["full", "makes-only", "single-make", "delta", "backfill"] },
                      targetMake: { type: "string" },
                      yearStart: { type: "integer" },
                      yearEnd: { type: "integer" },
                      deltaThresholdHours: { type: "integer" },
                    },
                  },
                },
              },
            },
            responses: {
              "200": { description: "Workflow started" },
              "401": { description: "Unauthorized" },
            },
          },
        },
        "/admin/enrich": {
          post: {
            summary: "Trigger enrichment workflow",
            security: [{ bearerAuth: [] }],
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      batchSize: { type: "integer" },
                      concurrency: { type: "integer" },
                      targetMake: { type: "string" },
                    },
                  },
                },
              },
            },
            responses: {
              "200": { description: "Workflow started" },
              "401": { description: "Unauthorized" },
            },
          },
        },
        "/admin/stats": {
          get: {
            summary: "Database statistics",
            security: [{ bearerAuth: [] }],
            responses: {
              "200": { description: "Stats JSON" },
              "401": { description: "Unauthorized" },
            },
          },
        },
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
          },
        },
      },
    },
    200,
    { "content-type": "application/vnd.oai.openapi+json;version=3.1.0" },
  );
});

// RFC 9727 API Catalog
// GET /.well-known/api-catalog
wellKnownRoutes.get("/api-catalog", (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  return c.json(
    {
      linkset: [
        {
          anchor: `${siteUrl}/api`,
          "service-desc": {
            href: `${siteUrl}/.well-known/openapi.json`,
            title: "Recalled Rides API OpenAPI Specification",
            type: "application/vnd.oai.openapi+json;version=3.1.0",
          },
          "service-doc": {
            href: `${siteUrl}/about`,
            title: "Recalled Rides API Documentation",
            type: "text/html",
          },
          status: {
            href: `${siteUrl}/api/admin/status`,
            title: "Pipeline Agent Status",
            type: "application/json",
          },
          auth: {
            href: `${siteUrl}/auth.md`,
            title: "Authentication Documentation",
            type: "text/markdown",
          },
        },
      ],
    },
    200,
    { "content-type": "application/linkset+json" },
  );
});

// MCP Server Card (SEP-1649)
// GET /.well-known/mcp/server-card.json
wellKnownRoutes.get("/mcp/server-card.json", (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  return c.json(
    {
      schema: "https://schemas.modelcontextprotocol.io/server-card/2025-03-25",
      serverInfo: {
        name: "recalled-rides",
        version: API_VERSION,
        vendor: "Recalled Rides",
      },
      transports: [
        {
          type: "streamable-http",
          endpoint: `${siteUrl}/mcp`,
          supportedVersions: ["2025-03-26"],
        },
      ],
      capabilities: {
        tools: {
          listChanged: true,
        },
        resources: {
          listChanged: true,
        },
        prompts: {},
      },
    },
    200,
    { "content-type": "application/json" },
  );
});

// Agent Skills Discovery Index
// GET /.well-known/agent-skills/index.json
wellKnownRoutes.get("/agent-skills/index.json", (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  return c.json(
    {
      $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
      skills: [
        {
          name: "recall-lookup",
          type: "skill-md",
          description: "Look up vehicle safety recalls by make, model, and year. Returns recall details including severity, component, summary, consequence, and remedy.",
          url: `${siteUrl}/.well-known/agent-skills/recall-lookup.md`,
          digest:
            "sha256:5f77207c79e8db2c8fa6898e6a162ee8de2eeef87db4b4182a0b5d8b98f1dff6",
        },
        {
          name: "nhtsa-ingestion",
          type: "skill-md",
          description: "Ingest and synchronize vehicle recall data from the NHTSA API. Supports full, delta, and single-make ingestion modes.",
          url: `${siteUrl}/.well-known/agent-skills/nhtsa-ingestion.md`,
          digest:
            "sha256:4e6abc71d167055b01b68db8bafce6a1c61b2269391ec81231720c8cf8e45893",
        },
        {
          name: "recall-enrichment",
          type: "skill-md",
          description: "Enrich raw NHTSA recall descriptions using LLM to generate plain-English summaries, consequences, and remedies.",
          url: `${siteUrl}/.well-known/agent-skills/recall-enrichment.md`,
          digest:
            "sha256:699ca907896d29d143d717701762ff8399834f7978a5a8ebbdacc081fcd52df2",
        },
      ],
    },
    200,
    { "content-type": "application/json" },
  );
});

// GET /auth.md
rootWellKnownRoutes.get("/auth.md", (c) => {
  const siteUrl = c.env.SITE_URL || "https://recalledrides.com";
  const markdown = `# auth.md — Agent Authentication for Recalled Rides

## Overview

Recalled Rides provides read-only public APIs, a public read-only MCP server (\`${siteUrl}/mcp\`), and authenticated admin APIs for managing recall data ingestion and enrichment.

## Public APIs (No Authentication Required)

- \`GET ${siteUrl}/api/search?q={query}\` — Vehicle search typeahead
- \`GET ${siteUrl}/api/vehicles?make={makeSlug}&model={modelSlug}\` — Cascading model and year options
- \`POST ${siteUrl}/mcp\` — Read-only Model Context Protocol server

## Admin APIs (Authentication Required)

Admin endpoints require a Bearer token:

\`\`\`
Authorization: Bearer {ADMIN_TOKEN}
\`\`\`

### Available Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | \`${siteUrl}/api/admin/ingest\` | Trigger NHTSA data ingestion |
| GET | \`${siteUrl}/api/admin/ingest/:id\` | Check ingestion status |
| POST | \`${siteUrl}/api/admin/enrich\` | Trigger LLM enrichment |
| GET | \`${siteUrl}/api/admin/enrich/:id\` | Check enrichment status |
| GET | \`${siteUrl}/api/admin/status\` | Pipeline agent status |
| GET | \`${siteUrl}/api/admin/stats\` | Database statistics |

## Registration

To obtain an admin token, contact the site operator or set \`ADMIN_TOKEN\` in the environment configuration.

## Claims {#claims}

Admin tokens carry the following implicit claims:

- \`scope\`: \`admin:read admin:write\`
- \`aud\`: \`${siteUrl}/api\`

## Revocation

Tokens are revoked by rotating the \`ADMIN_TOKEN\` environment variable and redeploying the worker.
`;

  return c.text(markdown, 200, {
    "content-type": "text/markdown; charset=utf-8",
  });
});
