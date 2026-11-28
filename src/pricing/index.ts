import { config, currencyFor, money } from "../config.js";
import type { IntakeResult } from "../llm/schemas.js";
import type { Store } from "../store/types.js";
import type { Strategy } from "../types.js";
import { convert, getComps } from "./comps.js";
import { priceFromComps, type PricingResult } from "./math.js";

const SPEC_KEYS = /storage|capacity|size|memory|ram|edition|gen|generation|isbn/i;

/** "Apple iPhone 13 128GB": brand + model + a couple of price-relevant specs and answers. */
export function buildQuery(intake: IntakeResult | undefined, answers: Record<string, string> = {}, fallback = ""): string {
  if (!intake) return fallback;
  const parts = [intake.brand, intake.model ?? intake.product_name].filter(Boolean) as string[];
  for (const s of intake.key_specs) if (SPEC_KEYS.test(s.name)) parts.push(s.value);
  for (const [k, v] of Object.entries(answers)) if (SPEC_KEYS.test(k) && /\d/.test(v)) parts.push(v);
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
    .slice(0, 80);
}

export async function priceItem(args: {
  store: Store;
  query: string;
  condition: string;
  strategy: Strategy;
  minPrice: number;
}): Promise<PricingResult> {
  const currency = currencyFor(config.EBAY_SITE);
  const { comps, source, note } = await getComps(args.store, args.query);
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

const STRATEGY_LABEL: Record<Strategy, string> = { quick: "quick sale (≈25th percentile)", balanced: "balanced (≈median)", max: "max price (≈75th percentile)" };

/** Honest summary for Telegram. */
export function pricingSummary(p: PricingResult): string {
  const lines: string[] = [];
  if (p.compsUsed.length === 0) {
    lines.push(`📉 I couldn't find recent sold listings for "${p.query}", so I have no market data.`);
  } else {
    lines.push(
      `📊 Based on ${p.compsUsed.length} recent sold listing${p.compsUsed.length === 1 ? "" : "s"} for "${p.query}": median ${money(p.median)} (typical range ${money(p.p25)}–${money(p.p75)}).`,
    );
    if (p.outliersDropped) lines.push(`Ignored ${p.outliersDropped} outlier${p.outliersDropped === 1 ? "" : "s"}.`);
    if (p.soldLast30Days) lines.push(`${p.soldLast30Days} sold in the last 30 days.`);
    if (p.confidence === "low") lines.push(`⚠️ Only ${p.compsUsed.length} comparable sales found: low confidence.`);
    if (p.sourceNote.includes("converted")) lines.push("Some sold prices were in another currency and converted at an approximate rate.");
    if (p.source === "cache") lines.push("(Using saved market data: the live lookup failed or was too slow.)");
  }
  lines.push(`Strategy ${STRATEGY_LABEL[p.strategy]} → start at ${money(p.startPrice)}.`);
  if (p.clampedToMin) lines.push(`That's your minimum of ${money(p.minPrice)}; the market suggested less.`);
  return lines.join("\n");
}
