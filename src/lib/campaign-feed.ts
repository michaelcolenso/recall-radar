// A filing can appear on many vehicle years. Keep the scope and identity
// identical across the homepage, the paginated feed and severity filters.
const campaign = "UPPER(TRIM(r.nhtsa_campaign_number))";

export function campaignFeed(filtered = false) {
  const scope = `FROM recalls r
    JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
    JOIN models m ON m.id = vy.model_id
    WHERE m.vehicle_type = 'passenger' AND ${campaign} <> ''
    ${filtered ? "AND r.severity_level = ?" : ""}`;

  return {
    totals: `SELECT COUNT(DISTINCT ${campaign}) AS count,
      COUNT(DISTINCT vy.id) AS model_years, COUNT(DISTINCT m.make_id) AS makes
      ${scope}`,
    // Group before applying the page boundary. Pick one real example row
    // rather than independently aggregating its make, model and year.
    page: `WITH campaigns AS (
      SELECT ${campaign} AS campaign, MAX(r.id) AS example_id,
        COUNT(DISTINCT vy.id) AS model_years,
        MAX(r.report_received_date) AS reported, MAX(r.created_at) AS added
      ${scope}
      GROUP BY ${campaign}
      ORDER BY COALESCE(MAX(r.report_received_date), MAX(r.created_at)) DESC, campaign DESC
      LIMIT ? OFFSET ?
    )
    SELECT c.campaign AS nhtsa_campaign_number, c.model_years, r.component, r.severity_level,
      c.reported AS report_received_date, mk.name AS make_name, mk.slug AS make_slug,
      m.name AS model_name, m.slug AS model_slug, vy.year
    FROM campaigns c
    JOIN recalls r ON r.id = c.example_id
    JOIN vehicle_years vy ON vy.id = r.vehicle_year_id
    JOIN models m ON m.id = vy.model_id
    JOIN makes mk ON mk.id = m.make_id
    ORDER BY COALESCE(c.reported, c.added) DESC, c.campaign DESC`,
  };
}
