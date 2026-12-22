import { displayMakeName } from "./utils";

export function looksLikeVin(query: string) {
  if (/^[a-z0-9]{17}$/i.test(query)) return true;
  const compact = query.replace(/[\s-]/g, "");
  return /^[a-hj-npr-z0-9]{8}[0-9x][a-hj-npr-z0-9]{8}$/i.test(compact) && /\d/.test(compact);
}

export async function searchVehicles(db: D1Database, query: string) {
  if (query.length < 2 || query.length > 100 || looksLikeVin(query)) return [];
  const terms = query.split(/\s+/).filter(Boolean);
  // Literal matching keeps punctuation such as % and _ from matching every row.
  const match = (expr: string) => terms.map(() =>
    `instr(lower(${expr}), lower(?)) > 0`).join(" AND ");
  const model = "mk.name || ' ' || m.name";
  const [makes, models, years] = await db.batch<{name:string; slug:string; make_name:string; make_slug:string; year:number}>([
    db.prepare(`SELECT name, slug FROM makes WHERE ${match("name")} ORDER BY name LIMIT 3`).bind(...terms),
    db.prepare(`SELECT m.name, m.slug, mk.name AS make_name, mk.slug AS make_slug
      FROM models m JOIN makes mk ON mk.id=m.make_id
      WHERE m.vehicle_type='passenger' AND ${match(model)}
        AND EXISTS (SELECT 1 FROM vehicle_years vy JOIN recalls r ON r.vehicle_year_id=vy.id WHERE vy.model_id=m.id)
      ORDER BY mk.name, m.name LIMIT 5`).bind(...terms),
    db.prepare(`SELECT m.name, m.slug, mk.name AS make_name, mk.slug AS make_slug, vy.year
      FROM vehicle_years vy JOIN models m ON m.id=vy.model_id JOIN makes mk ON mk.id=m.make_id
      WHERE m.vehicle_type='passenger' AND ${match(model + " || ' ' || vy.year")}
        AND EXISTS (SELECT 1 FROM recalls r WHERE r.vehicle_year_id=vy.id)
      ORDER BY mk.name, m.name, vy.year DESC LIMIT 5`).bind(...terms),
  ]);
  return [
    ...makes.results.map(r => ({ label: displayMakeName(r.name), sublabel: "Manufacturer", href: `/${r.slug}` })),
    ...models.results.map(r => ({ label: `${displayMakeName(r.make_name)} ${r.name}`, sublabel: "Model", href: `/${r.make_slug}/${r.slug}` })),
    ...years.results.map(r => ({ label: `${r.year} ${displayMakeName(r.make_name)} ${r.name}`, sublabel: "Vehicle Year", href: `/${r.make_slug}/${r.slug}/${r.year}` })),
  ].slice(0, 8);
}
