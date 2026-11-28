import { money } from "../config.js";
import type { Strategy } from "../types.js";
import { nicePrice, type PricingResult } from "./math.js";

/** Nothing a private seller lists here costs more than this. */
export const HARD_CAP = 20_000;
/** Without market data, prices above this must be sent twice. */
export const CONFIRM_ABOVE = 1_500;

export type Suggestion = { strategy: Strategy; label: string; price: number };

/** Three listing prices from the sold quantiles. Duplicates (tight markets) are dropped. */
export function priceSuggestions(p: PricingResult | undefined): Suggestion[] {
  if (!p || p.p25 == null || p.median == null || p.p75 == null) return [];
  const raw: Suggestion[] = [
    { strategy: "quick", label: "Quick sale", price: nicePrice(p.p25) },
    { strategy: "balanced", label: "Typical price", price: nicePrice(p.median) },
    { strategy: "max", label: "High price", price: nicePrice(p.p75) },
  ];
  return raw.filter((s, i) => raw.findIndex((x) => x.price === s.price) === i);
}

/** Minimum options, as a share of the listing price. */
export const MIN_PCTS = [95, 90, 80] as const;

/** Minimum in money for a percentage of the listing price (rounded down to whole units). */
export const minFromPct = (listPrice: number, pct: number) => Math.floor((listPrice * pct) / 100);

/** Highest listing price we accept: 2x the upper sold quartile when we have data. */
export function maxListPrice(p: PricingResult | undefined): number {
  return p?.p75 != null ? Math.min(HARD_CAP, Math.ceil(p.p75 * 2)) : HARD_CAP;
}

/** Returns a message if the listing price is not acceptable, else null. */
export function checkListPrice(n: number, p: PricingResult | undefined, minPrice: number | null): string | null {
  if (!(n > 0)) return "The price must be above 0.";
  const cap = maxListPrice(p);
  if (n > cap) {
    return p?.p75 != null
      ? `${money(n)} is far above the market. Most sold between ${money(p.p25)} and ${money(p.p75)}. Send a price up to ${money(cap)}.`
      : `${money(n)} is too high. Send a price up to ${money(cap)}.`;
  }
  if (minPrice != null && n < minPrice) return `That is below your minimum of ${money(minPrice)}. Send a higher price.`;
  return null;
}

/** Returns a message if the minimum is not acceptable, else null. */
export function checkMinPrice(n: number, listPrice: number): string | null {
  if (n < 0) return "The minimum cannot be negative.";
  if (n > listPrice) return `The minimum cannot be above the listing price of ${money(listPrice)}. Send a lower number, or 0 for no minimum.`;
  return null;
}
