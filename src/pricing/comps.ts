import { ApifyClient } from "apify-client";
import { config } from "../config.js";
import type { Store } from "../store/types.js";
import { buildInput, parseItem, supportsSite } from "./apifyAdapter.js";
import type { Comp } from "./math.js";

const LIVE_BUDGET_MS = 25_000;

export interface CompsResult {
  comps: Comp[];
  source: "live" | "cache" | "none";
  note: string;
}

export const normaliseQuery = (q: string) =>
  q
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.+-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Rough FX into the listing currency. Configurable; shown to the user as approximate. */
export function convert(amount: number, from: string, to: string): number {
  if (from === to) return amount;
  const toEur: Record<string, number> = { EUR: 1, GBP: config.GBP_EUR_RATE, USD: config.USD_EUR_RATE };
  if (!(from in toEur) || !(to in toEur)) return amount;
  return (amount * toEur[from]) / toEur[to];
}

type SiteOutcome = { site: string; comps: Comp[]; from: "live" | "cache" | "none"; detail: string };

/**
 * Sold comps for a query across PRICE_SITES. Per site: primary actor, then fallback actor,
 * within a shared 25 s budget; then the cache. A live run that times out keeps going in the
 * background and fills the cache for the next attempt.
 */
export async function getComps(store: Store, userId: string, rawQuery: string): Promise<CompsResult> {
  const query = normaliseQuery(rawQuery);
  const sites = config.PRICE_SITES;
  const outcomes = await Promise.all(sites.map((site) => compsForSite(store, userId, query, site)));

  const comps = outcomes.flatMap((o) => o.comps);
  const live = outcomes.filter((o) => o.from === "live").map((o) => o.site);
  const cached = outcomes.filter((o) => o.from === "cache").map((o) => o.site);
  const source = live.length ? "live" : cached.length ? "cache" : "none";
  const note = outcomes.map((o) => `${o.site}: ${o.detail}`).join("; ");
  return { comps, source, note };
}

async function compsForSite(store: Store, userId: string, query: string, site: string): Promise<SiteOutcome> {
  const deadline = Date.now() + LIVE_BUDGET_MS;
  const actors = [config.APIFY_SOLD_ACTOR_ID, config.APIFY_SOLD_ACTOR_ID_FALLBACK].filter(
    (a): a is string => Boolean(a) && supportsSite(a!, site),
  );
  const errors: string[] = [];

  if (config.APIFY_TOKEN && actors.length) {
    const client = new ApifyClient({ token: config.APIFY_TOKEN });
    for (const actorId of actors) {
      const waitSecs = Math.floor((deadline - Date.now()) / 1000);
      if (waitSecs < 3) {
        errors.push(`${actorId}: out of time`);
        break;
      }
      try {
        const comps = await runActor(client, store, userId, actorId, query, site, waitSecs);
        if (comps.length) return { site, comps, from: "live", detail: `${comps.length} live via ${actorId}` };
        errors.push(`${actorId}: 0 results`);
      } catch (e) {
        errors.push(`${actorId}: ${e instanceof Error ? e.message : e}`);
      }
    }
  } else {
    errors.push(config.APIFY_TOKEN ? "no actor supports this site" : "Apify not configured");
  }

  console.warn(`[comps] ${site} "${query}" live failed: ${errors.join(" | ")}`);
  const cached = await store.getPriceCache(userId, query, site);
  if (cached && Array.isArray(cached.payload) && cached.payload.length) {
    const age = Math.round((Date.now() - Date.parse(cached.createdAt)) / 3600_000);
    return { site, comps: cached.payload as Comp[], from: "cache", detail: `${cached.payload.length} cached (${age}h old)` };
  }
  return { site, comps: [], from: "none", detail: `no data (${errors[errors.length - 1] ?? "unknown"})` };
}

async function runActor(client: ApifyClient, store: Store, userId: string, actorId: string, query: string, site: string, waitSecs: number) {
  const input = buildInput(actorId, query, site);
  const run = await client.actor(actorId).call(input, { waitSecs, log: null });
  const collect = async (datasetId: string) => {
    const { items } = await client.dataset(datasetId).listItems({ limit: 200 });
    const comps = items.map((i) => parseItem(i, site)).filter((c): c is Comp => c !== null);
    if (comps.length) await store.setPriceCache(userId, query, site, comps);
    return comps;
  };

  if (run.status === "SUCCEEDED") return collect(run.defaultDatasetId);
  if (run.status === "RUNNING" || run.status === "READY") {
    // Let it finish in the background and fill the cache for the next try.
    client
      .run(run.id)
      .waitForFinish({ waitSecs: 300 })
      .then((r) => (r.status === "SUCCEEDED" ? collect(r.defaultDatasetId) : null))
      .then((c) => c && console.log(`[comps] background run for "${query}" on ${site} cached ${c.length} comps`))
      .catch(() => {});
    throw new Error(`still running after ${waitSecs}s`);
  }
  throw new Error(`run ${run.status}`);
}
