# Skill: Recall Lookup

## Description

Look up vehicle safety recalls by make, model, and year. Returns recall details including severity level, affected component, summary, consequence, and remedy information.

## Usage

### Search Vehicles

```
GET /api/search?q={query}
```

Returns typeahead results for makes, models, and vehicle years.

### List Models or Years

```
GET /api/vehicles?make={make-slug}
GET /api/vehicles?make={make-slug}&model={model-slug}
```

Returns JSON options (`{ options: [{ name, slug }] }`) for passenger models and model years with recall records.

### Browse Recalls by Vehicle

```
GET /{make-slug}/{model-slug}/{year}
```

Example: `GET /toyota/camry/2020`

Returns HTML page with all recalls for the specified vehicle. For agent-friendly Markdown output on page routes, pass `Accept: text/markdown`. For structured JSON tool access, connect to the read-only MCP server at `/mcp`.

## Response Format

Recall objects include:

- `nhtsa_campaign_number`: The NHTSA campaign identifier
- `component`: Affected vehicle component
- `severity_level`: CRITICAL, HIGH, MEDIUM, LOW, or UNKNOWN
- `summary_raw` / `summary_enriched`: Raw or LLM-enriched recall summary
- `consequence_raw` / `consequence_enriched`: Safety consequences
- `remedy_raw` / `remedy_enriched`: Repair remedy information
- `report_received_date`: When NHTSA received the report
