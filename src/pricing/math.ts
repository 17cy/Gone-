import type { Strategy } from "../types.js";

export interface Comp {
  title: string;
  price: number; // in listing currency, item price only
  currency: string;
  soldAt: string | null; // ISO date if known
  condition: string | null;
  url: string | null;
  site: string;
}

export interface PricingResult {
  query: string;
  /** Our item's condition; only sales in a similar condition are used. */
  condition: string;
  currency: string;
  source: "live" | "cache" | "none";
  sourceNote: string;
  compsFound: number;
  compsUsed: Comp[];
  outliersDropped: number;
  conditionFiltered: boolean;
  p25: number | null;
  median: number | null;
  p75: number | null;
  soldLast30Days: number;
  confidence: "high" | "medium" | "low" | "none";
  strategy: Strategy;
  minPrice: number;
  startPrice: number;
  /** True when the strategy price was below the user's minimum and got raised. */
  clampedToMin: boolean;
}

export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function dropOutliers<T extends { price: number }>(xs: T[]): { kept: T[]; dropped: number } {
  if (xs.length < 4) return { kept: xs, dropped: 0 };
  const sorted = xs.map((x) => x.price).sort((a, b) => a - b);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;
  const lo = q1 - 1.5 * iqr;
  const hi = q3 + 1.5 * iqr;
  const kept = xs.filter((x) => x.price >= lo && x.price <= hi);
  return { kept, dropped: xs.length - kept.length };
}

type Group = "new" | "used" | "refurbished" | "parts";

/** What a sold listing was, from eBay's condition and the title. */
function compGroup(c: { condition: string | null; title: string }): Group {
  const cond = (c.condition ?? "").toLowerCase();
  const title = c.title.toLowerCase();
  if (/parts|not working|faulty/.test(cond) || /for parts|spares|not working|faulty|broken|crack|smashed|damaged|icloud lock|blacklist/.test(title)) return "parts";
  if (/refurb/.test(cond) || /refurb/.test(title)) return "refurbished";
  if (/never used|open box|new other/.test(cond) || (/\bnew\b/.test(cond) && !/pre-owned|used/.test(cond))) return "new";
  return "used";
}

/** Which sold listings are comparable to our condition. */
const OURS: Record<string, Group> = { new: "new", "like new": "used", good: "used", fair: "used", poor: "parts" };

/** "used", "new" or "for parts or damaged": shown to the seller. */
export function conditionGroup(ours: string): string {
  const g = OURS[ours] ?? "used";
  return g === "parts" ? "for parts or damaged" : g;
}

/** Similar condition only: new with new, used with plain pre-owned, poor with parts/damaged. */
export function matchesCondition(c: { condition: string | null; title: string }, ours: string): boolean {
  return compGroup(c) === (OURS[ours] ?? "used");
}

/** Nice listing price: whole units, ending in 9 for >= 20 (e.g. 249), halves below. */
export function nicePrice(n: number): number {
  if (n < 20) return Math.max(1, Math.round(n * 2) / 2);
  const r = Math.round(n);
  const nine = r - (r % 10) + 9;
  return Math.abs(nine - n) <= 5 ? nine : r;
}

export function priceFromComps(args: {
  query: string;
  comps: Comp[];
  currency: string;
  condition: string;
  strategy: Strategy;
  minPrice: number;
  source: PricingResult["source"];
  sourceNote: string;
  now?: Date;
}): PricingResult {
  const now = args.now ?? new Date();
  const valid = args.comps.filter((c) => Number.isFinite(c.price) && c.price > 0);

  // Similar condition only, even if that leaves little data (confidence then says so).
  const pool = valid.filter((c) => matchesCondition(c, args.condition));
  const conditionFiltered = pool.length < valid.length;

  const { kept, dropped } = dropOutliers(pool);
  const sorted = kept.map((c) => c.price).sort((a, b) => a - b);
  const p25 = sorted.length ? quantile(sorted, 0.25) : null;
  const median = sorted.length ? quantile(sorted, 0.5) : null;
  const p75 = sorted.length ? quantile(sorted, 0.75) : null;

  const cutoff = now.getTime() - 30 * 86400_000;
  const soldLast30Days = kept.filter((c) => c.soldAt && new Date(c.soldAt).getTime() >= cutoff).length;

  const n = kept.length;
  const confidence: PricingResult["confidence"] = n === 0 ? "none" : n < 5 ? "low" : n < 12 ? "medium" : "high";

  const target =
    median == null ? args.minPrice : args.strategy === "quick" ? p25! : args.strategy === "max" ? p75! : median;
  let startPrice = nicePrice(target);
  let clampedToMin = false;
  if (startPrice < args.minPrice) {
    startPrice = args.minPrice;
    clampedToMin = true;
  }

  return {
    query: args.query,
    condition: args.condition,
    currency: args.currency,
    source: args.source,
    sourceNote: args.sourceNote,
    compsFound: args.comps.length,
    compsUsed: kept,
    outliersDropped: dropped,
    conditionFiltered,
    p25: p25 == null ? null : round2(p25),
    median: median == null ? null : round2(median),
    p75: p75 == null ? null : round2(p75),
    soldLast30Days,
    confidence,
    strategy: args.strategy,
    minPrice: args.minPrice,
    startPrice,
    clampedToMin,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
