export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

export function parseNhtsaDate(dateStr: string): string | null {
  // NHTSA uses "DD/MM/YYYY" format
  const parts = dateStr?.split("/");
  if (!parts || parts.length !== 3) return null;
  return `${parts[2]}-${parts[1].padStart(2, "0")}-${parts[0].padStart(2, "0")}`;
}

/**
 * Canonicalize the campaign identifier used by NHTSA's recalls dataset.
 * NHTSA emits values such as 25V040000; accepting harmless whitespace and
 * separators keeps source variants linkable without treating arbitrary IDs as
 * campaign pages.
 */
export function normalizeNhtsaCampaignNumber(value: string): string | null {
  const normalized = value.trim().toUpperCase().replace(/[\s-]+/g, "");
  return /^\d{2}[A-Z]\d{6}$/.test(normalized) ? normalized : null;
}

// Brands whose official styling is all caps. Everything else NHTSA sends in caps
// ("TOYOTA", "MERCEDES-BENZ", "RAM") reads better in title case.
const UPPERCASE_MAKES = new Set(["BMW", "GMC", "MINI"]);

/**
 * Display form of a make name. The database keeps NHTSA's uppercase spelling
 * because ingestion matches on it; apply this only when rendering.
 */
export function displayMakeName(name: string): string {
  const trimmed = name.trim();
  if (UPPERCASE_MAKES.has(trimmed.toUpperCase())) return trimmed.toUpperCase();
  return titleCase(trimmed);
}

/** Copy of a row with its make name (`name` for make rows, `make_name` for joins) in display form. */
export function withDisplayMake<T extends { name?: string; make_name?: string } | null | undefined>(row: T): T {
  if (!row) return row;
  const copy: any = { ...row };
  if (typeof copy.make_name === "string") copy.make_name = displayMakeName(copy.make_name);
  else if (typeof copy.name === "string") copy.name = displayMakeName(copy.name);
  return copy;
}

export function titleCase(str: string): string {
  return str
    .toLowerCase()
    .replace(/(?:^|\s|-|\/)\S/g, (c) => c.toUpperCase());
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

const MAKE_LOGO_SLUGS = new Set([
  "acura", "audi", "bmw", "buick", "cadillac", "chevrolet", "chrysler",
  "dodge", "ford", "gmc", "honda", "hyundai", "infiniti", "jeep", "kia",
  "land-rover", "lexus", "lincoln", "mazda", "mercedes-benz", "mini",
  "mitsubishi", "nissan", "porsche", "ram", "subaru", "tesla", "toyota",
  "volkswagen", "volvo",
]);

/** Returns the logo SVG path for a make slug, or null if not available. */
export function getMakeLogoUrl(makeSlug: string): string | null {
  return MAKE_LOGO_SLUGS.has(makeSlug) ? `/logos/${makeSlug}.svg` : null;
}

/** Returns an <img> tag for a make logo, or empty string if unavailable. */
export function makeLogoImg(makeSlug: string, alt: string, className = "rr-make-logo"): string {
  const url = getMakeLogoUrl(makeSlug);
  if (!url) return "";
  return `<img src="${url}" alt="${escapeHtml(alt)} logo" class="${className}" width="48" height="48" loading="lazy" />`;
}

/** Simple HTML-to-Markdown converter for agent content negotiation. */
export function htmlToMarkdown(html: string): string {
  let md = html;

  // Strip non-content sections so inline CSS, JSON-LD, scripts, and nav chrome do not leak into Markdown
  md = md.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "");
  md = md.replace(/<(style|script|noscript|svg|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, "");

  // Block elements
  md = md.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "# $1\n\n");
  md = md.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "## $1\n\n");
  md = md.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "### $1\n\n");
  md = md.replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, "#### $1\n\n");
  md = md.replace(/<h5[^>]*>([\s\S]*?)<\/h5>/gi, "##### $1\n\n");
  md = md.replace(/<h6[^>]*>([\s\S]*?)<\/h6>/gi, "###### $1\n\n");
  md = md.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "$1\n\n");
  md = md.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n");
  md = md.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, "$1\n");
  md = md.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, "$1\n");
  md = md.replace(/<br\s*\/?>/gi, "\n");

  // Inline elements
  md = md.replace(/<a[^>]+href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)");
  md = md.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**");
  md = md.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**");
  md = md.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, "*$1*");
  md = md.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, "*$1*");
  md = md.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "`$1`");

  // Remove remaining tags
  md = md.replace(/<[^>]+>/g, "");

  // Decode common HTML entities
  md = md.replace(/&amp;/g, "&");
  md = md.replace(/&lt;/g, "<");
  md = md.replace(/&gt;/g, ">");
  md = md.replace(/&quot;/g, '"');
  md = md.replace(/&#0?39;/g, "'");
  md = md.replace(/&nbsp;/g, " ");

  // Collapse excessive whitespace
  md = md.replace(/[ \t]+\n/g, "\n");
  md = md.replace(/\n{3,}/g, "\n\n");

  return md.trim();
}

/** Check if the request accepts text/markdown. */
export function acceptsMarkdown(c: { req: { header: (name: string) => string | undefined } }): boolean {
  const accept = c.req.header("accept") || "";
  return accept.includes("text/markdown") || accept.includes("text/md");
}

// Vehicle, make and component URLs are lowercase slugs; "/TOYOTA/Camry" used to
// return Hono's bare plain-text 404. Campaign and VIN paths keep their case.
const CASE_SENSITIVE_ROOTS = new Set(["recall", "vin", "api", "go", "og", "admin", ".well-known"]);
export function caseCanonicalPath(pathname: string): string | null {
  if (!/[A-Z]/.test(pathname) || !/^(\/[A-Za-z0-9-]+){1,4}$/.test(pathname)) return null;
  const root = pathname.split("/")[1].toLowerCase();
  if (CASE_SENSITIVE_ROOTS.has(root)) return null;
  return pathname.toLowerCase();
}
