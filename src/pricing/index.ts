import { config, currencyFor, money } from "../config.js";
import type { IntakeResult } from "../llm/schemas.js";
import type { Store } from "../store/types.js";
import type { Strategy } from "../types.js";
import { convert, getComps } from "./comps.js";
import { conditionGroup, priceFromComps, type PricingResult } from "./math.js";

const SPEC_KEYS = /storage|capacity|size|memory|ram|edition|gen|generation|chip|processor|cpu/i;
/** Only compact, searchable spec tokens: "128GB", "1TB", "16GB", "13-inch", "M2", "2nd gen". */
const SPEC_TOKEN = /\b(\d+(?:\.\d+)?\s?(?:gb|tb)|\d{1,2}(?:\.\d)?\s?(?:-?inch\b|"|in\b)|m[1-4](?:\s?(?:pro|max))?\b|\d(?:st|nd|rd|th)\s?gen)/gi;

/**
 * Searchable spec tokens in a value. Several GB/TB sizes ("8GB/256GB") mean RAM + storage:
 * keep only the storage (the largest, 64GB and up), since that is what listings are sold by.
 */
function specTokens(value: string): string[] {
  const all = [...value.matchAll(SPEC_TOKEN)].map((m) => m[1].replace(/\s+/g, "").replace(/-?inch$|in$/i, '"').toUpperCase());
  const sizes = all.filter((t) => /^\d+(\.\d+)?(GB|TB)$/.test(t));
  const gb = (t: string) => parseFloat(t) * (t.endsWith("TB") ? 1024 : 1);
  const storage = sizes.length > 1 ? sizes.filter((t) => gb(t) >= 64).sort((x, y) => gb(y) - gb(x)).slice(0, 1) : sizes;
  return [...all.filter((t) => !sizes.includes(t)), ...storage];
}

/**
 * Plain model name: no notes in brackets, no alternatives ("M2 or M3"), no hedging.
 * "MacBook Air 13-inch (M2 or M3, exact year not confirmed)" -> "MacBook Air 13-inch".
 */
export function cleanModel(model: string): string {
  return model
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .split(/[,;?]| or | likely | possibly | maybe | probably | exact | not confirmed| unconfirmed|\//i)[0]
    .replace(/\s+/g, " ")
    .trim();
}

/** "Apple iPhone 13 128GB": brand + clean model + up to 2 compact spec tokens. Notes are dropped. */
export function buildQuery(intake: IntakeResult | undefined, answers: Record<string, string> = {}, fallback = ""): string {
  if (!intake) return fallback;
  const model = cleanModel(intake.model ?? intake.product_name);
  const parts = [intake.brand, model].filter(Boolean) as string[];
  const tokens = new Set<string>();
  // Seller answers win over what Claude read from the photos.
  for (const [k, v] of Object.entries(answers)) if (SPEC_KEYS.test(k)) for (const t of specTokens(v)) tokens.add(t);
  if (!tokens.size) for (const s of intake.key_specs) if (SPEC_KEYS.test(s.name) && !/ or |likely|possibly|\?/i.test(s.value)) for (const t of specTokens(s.value)) tokens.add(t);
  // Size already in the model name ("13-inch") isn't repeated.
  const inModel = model.toLowerCase().replace(/[^a-z0-9]/g, "");
  parts.push(...[...tokens].filter((t) => !inModel.includes(t.toLowerCase().replace(/[^a-z0-9]/g, ""))).slice(0, 2));
  const seen = new Set<string>();
  return parts
    .join(" ")
    .split(/\s+/)
    .filter((w) => {
      const key = w.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(" ")
    .slice(0, 60);
}

/** Words that mean a different variant, a bundle or not the item itself, unless the query has them too. */
const VARIANT_WORDS = ["pro", "max", "plus", "mini", "ultra", "lite", "fe", "bundle", "screen protector", "box only", "empty box", "charger only", "replacement", "housing", "spare part", "logic board", "motherboard"];

/** "Ear Pads for Sony WH-1000XM4": an accessory for the product, not the product. */
const ACCESSORY_LEAD = / (for|fits|compatible with) /;

/** Shop listings that cover many variants ("All Colours", "All Storage Sizes"): not one exact model. */
const MULTI_VARIANT = /\ball\s+(storage|sizes|capacities|colou?rs|models|grades)\b/i;

/**
 * Normalised words: "128 GB" -> 128gb, '13.6"' / "13-inch" / "13in" -> 13in, "WH-1000XM4" -> wh1000xm4.
 */
function words(s: string): string {
  const t = s
    .toLowerCase()
    .replace(/(\d+)\s+(gb|tb)\b/g, "$1$2")
    .replace(/\b(\d{1,2})(?:[.,]\d+)?\s*(?:-|\s)?\s*(?:inch(?:es)?\b|in\b|["”″])/g, " $1in ")
    .replace(/([a-z0-9])-(?=[a-z0-9])/g, "$1")
    .replace(/[^a-z0-9]+/g, " ");
  return ` ${t.trim()} `;
}

/** Distinct storage sizes (64GB and up, or TB). RAM (8GB, 16GB) is not counted. */
function storageSizes(normTitle: string): Set<string> {
  const out = new Set<string>();
  for (const m of normTitle.matchAll(/(?<= )(\d+)(gb|tb)(?= )/g)) if (m[2] === "tb" || Number(m[1]) >= 64) out.add(m[1] + m[2]);
  return out;
}

/** True if the title also names a sibling model ("S22 - S23 - S24", "M3", "iPhone 13/14/15"). */
function namesOtherModel(t: string, q: string): boolean {
  const qw = q.trim().split(" ");
  for (let i = 0; i < qw.length; i++) {
    const w = qw[i];
    const code = w.match(/^([a-z]+)(\d+)$/); // s23, m2, a15
    if (code) {
      const re = new RegExp(` ${code[1]}(\\d+) `, "g");
      for (const m of t.matchAll(re)) if (m[1] !== code[2]) return true;
    }
    if (/^\d{1,2}$/.test(w) && i > 0 && /^[a-z]+$/.test(qw[i - 1])) {
      // "iphone 15": any "iphone 13 14 ..." in the title names other models.
      const re = new RegExp(` ${qw[i - 1]} ((?:\\d{1,2} )+)`, "g");
      for (const m of t.matchAll(re)) if (m[1].trim().split(" ").some((n) => n !== w)) return true;
    }
  }
  return false;
}

/**
 * Exact model only. Every word of the query (model, number, storage) is in the title; the brand
 * may be missing, and a screen size only has to match when the title states one. Rejected:
 * other variants (pro/max/fe/...), bundles, accessories "for" the product, listings that name
 * other models, and shop listings selling several storage sizes or "all colours" at once.
 */
export function isSameProduct(title: string, query: string, brand?: string | null): boolean {
  const t = words(title);
  const q = words(query);
  if (VARIANT_WORDS.some((w) => t.includes(` ${w} `) && !q.includes(` ${w} `))) return false;
  if (MULTI_VARIANT.test(title)) return false;
  const skip = brand ? words(brand).trim() : "";
  const required = q.trim().split(" ").filter((w) => w && w !== skip);
  const titleHasSize = / \d{1,2}in /.test(t);
  for (const w of required) {
    if (/^\d{1,2}in$/.test(w) && !titleHasSize) continue;
    if (!t.includes(` ${w} `)) return false;
  }
  const lead = t.match(ACCESSORY_LEAD);
  if (lead) {
    const firstModelWord = Math.min(...required.map((w) => t.indexOf(` ${w} `)).filter((i) => i >= 0));
    if (lead.index! < firstModelWord) return false;
  }
  if (namesOtherModel(t, q)) return false;
  return storageSizes(t).size <= 1;
}

export async function priceItem(args: {
  store: Store;
  /** Owner of the price cache entries (the item's user). */
  userId: string;
  query: string;
  brand?: string | null;
  condition: string;
  strategy: Strategy;
  minPrice: number;
}): Promise<PricingResult> {
  const currency = currencyFor(config.EBAY_SITE);
  const { comps: raw, source, note } = await getComps(args.store, args.userId, args.query);
  const comps = raw.filter((c) => isSameProduct(c.title, args.query, args.brand));
  const converted = comps.map((c) => ({ ...c, price: Math.round(convert(c.price, c.currency, currency) * 100) / 100, currency }));
  const fx = comps.some((c) => c.currency !== currency) ? " Prices in other currencies converted at an approximate rate." : "";
  return priceFromComps({
    query: args.query,
    comps: converted,
    currency,
    condition: args.condition,
    strategy: args.strategy,
    minPrice: args.minPrice,
    source,
    sourceNote: note + fx,
  });
}

const whole = (n: number | null) => (n == null ? null : Math.round(n));

/** Honest market summary for Telegram. Suggestions and the minimum come after it. */
export function pricingSummary(p: PricingResult): string {
  if (p.compsUsed.length === 0 && p.source === "none")
    return `I couldn't get sold prices for "${p.query}" right now: the lookup found nothing or was too slow. A slow lookup keeps running in the background, so searching again in a minute may work.`;
  if (p.compsUsed.length === 0)
    return `I found no recent sales of "${p.query}" in ${conditionGroup(p.condition)} condition, so I cannot suggest a price.`;
  const n = p.compsUsed.length;
  const lines = [
    `Recent sold prices for "${p.query}": ${n} sale${n === 1 ? "" : "s"}${p.soldLast30Days ? `, ${p.soldLast30Days} in the last 30 days` : ""}.`,
    "",
    `Most sold between ${money(whole(p.p25))} and ${money(whole(p.p75))}. Median ${money(whole(p.median))}.`,
  ];
  if (p.confidence === "low") lines.push(`Low confidence: only ${n} comparable sale${n === 1 ? "" : "s"}.`);
  if (p.source === "cache") lines.push("This is saved market data. The live lookup failed or was too slow.");
  return lines.join("\n");
}
