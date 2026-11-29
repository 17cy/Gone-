/**
 * pnpm price "iphone 13 128gb" [--condition good] [--strategy balanced|quick|max] [--min 100]
 * Runs the PRICE step in isolation: Apify (primary -> fallback -> cache) + price math.
 */
import { parseArgs } from "node:util";
import { config, money } from "../src/config.js";
import { priceItem, pricingSummary } from "../src/pricing/index.js";
import { getStore } from "../src/store/index.js";
import type { Strategy } from "../src/types.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    condition: { type: "string", default: "good" },
    strategy: { type: "string", default: "balanced" },
    min: { type: "string", default: "0" },
  },
});
const query = positionals.join(" ");
if (!query) {
  console.error('Usage: pnpm price "iphone 13 128gb" [--condition good] [--strategy balanced] [--min 100]');
  process.exit(1);
}

const store = await getStore();
console.log(`Query "${query}" on ${config.PRICE_SITES.join(", ")} via ${config.APIFY_SOLD_ACTOR_ID} -> ${config.APIFY_SOLD_ACTOR_ID_FALLBACK} (store=${store.kind})`);
const t0 = Date.now();
const p = await priceItem({
  store,
  userId: "cli",
  query,
  condition: values.condition!,
  strategy: values.strategy as Strategy,
  minPrice: Number(values.min),
});
console.log(`\nTook ${((Date.now() - t0) / 1000).toFixed(1)}s. Source: ${p.source}. ${p.sourceNote}`);
console.log(`Found ${p.compsFound}, used ${p.compsUsed.length}, outliers dropped ${p.outliersDropped}, condition filter ${p.conditionFiltered ? "on" : "off"}, confidence ${p.confidence}`);
for (const c of p.compsUsed.slice(0, 10)) console.log(`  ${money(c.price).padStart(9)}  ${c.soldAt?.slice(0, 10) ?? "          "}  ${c.title.slice(0, 70)}`);
console.log(`\n${pricingSummary(p)}`);
process.exit(0);
