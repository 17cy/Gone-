import type { Comp } from "./math.js";

/*
 * The one place that knows actor input/output shapes. Community actors differ and change,
 * so: known actors get an explicit input preset; unknown actors get a generic input that sets
 * the common field names; output parsing tolerates many field names.
 */

interface ActorPreset {
  sites: string[] | "any";
  input(query: string, site: string, maxItems: number): Record<string, unknown>;
}

const PRESETS: Record<string, ActorPreset> = {
  // https://apify.com/caffein.dev/ebay-sold-listings
  "caffein.dev/ebay-sold-listings": {
    sites: ["ebay.com", "ebay.co.uk", "ebay.de", "ebay.fr", "ebay.it", "ebay.es", "ebay.ca", "ebay.com.au"],
    input: (q, site, n) => ({ keywords: [q], ebaySite: site, count: n, daysToScrape: 90, sortOrder: "endedRecently", itemCondition: "any" }),
  },
  // https://apify.com/crawloop/ebay-sold-listings-scraper
  "crawloop/ebay-sold-listings-scraper": {
    sites: "any",
    input: (q, site, n) => ({ keywords: [q], ebaySite: site, maxItems: n }),
  },
  // https://apify.com/originalvi/ebay-sold-listings
  "originalvi/ebay-sold-listings": {
    sites: "any",
    input: (q, site, n) => ({ searchQuery: q, query: q, ebayDomain: site, maxItems: n }),
  },
};

/** Generic input for unknown actors: common field names, extra fields are usually ignored. */
const genericInput = (q: string, site: string, n: number) => ({
  keywords: [q],
  keyword: q,
  query: q,
  search: q,
  searchQuery: q,
  ebaySite: site,
  ebayDomain: site,
  domain: `www.${site}`,
  count: n,
  maxItems: n,
  daysToScrape: 90,
});

export function supportsSite(actorId: string, site: string): boolean {
  const p = PRESETS[actorId];
  return !p || p.sites === "any" || p.sites.includes(site);
}

export function buildInput(actorId: string, query: string, site: string, maxItems = 60) {
  return (PRESETS[actorId]?.input ?? genericInput)(query, site, maxItems);
}

const first = (o: Record<string, unknown>, keys: string[]) => {
  for (const k of keys) if (o[k] != null && o[k] !== "") return o[k];
  return undefined;
};

function toNumber(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    // "£1,234.56", "EUR 99,00", "1.234,56 €"
    let s = v.replace(/[^\d.,]/g, "");
    if (/,\d{2}$/.test(s) && !/\.\d{2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
    else s = s.replace(/,/g, "");
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : null;
  }
  if (v && typeof v === "object") return toNumber(first(v as Record<string, unknown>, ["value", "amount", "price"]));
  return null;
}

function currencyOf(o: Record<string, unknown>, site: string): string {
  const c = first(o, ["soldCurrency", "currency", "priceCurrency"]);
  if (typeof c === "string" && c.length === 3) return c.toUpperCase();
  const raw = String(first(o, ["soldPrice", "price", "priceText"]) ?? "");
  if (raw.includes("£")) return "GBP";
  if (raw.includes("€")) return "EUR";
  if (raw.includes("$")) return "USD";
  return site.endsWith(".co.uk") ? "GBP" : site.endsWith(".com") ? "USD" : "EUR";
}

/** Normalises one dataset item into a Comp, or null if it has no usable price. */
export function parseItem(raw: unknown, site: string): Comp | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const price = toNumber(first(o, ["soldPrice", "price", "salePrice", "finalPrice", "sold_price", "priceValue", "totalPrice"]));
  if (price == null || price <= 0) return null;
  const date = first(o, ["endedAt", "soldDate", "dateSold", "soldAt", "endDate", "sold_date", "date"]);
  const parsedDate = typeof date === "string" && !Number.isNaN(Date.parse(date)) ? new Date(date).toISOString() : null;
  return {
    title: String(first(o, ["title", "name"]) ?? ""),
    price,
    currency: currencyOf(o, site),
    soldAt: parsedDate,
    condition: (first(o, ["condition", "itemCondition", "conditionText"]) as string | undefined) ?? null,
    url: (first(o, ["url", "itemUrl", "link"]) as string | undefined) ?? null,
    site,
  };
}
