/**
 * pnpm selftest — offline checks of the price math and repricing rules (no network, no tokens).
 */
import assert from "node:assert/strict";
import fs from "node:fs";

process.env.APIFY_TOKEN = ""; // offline: never spend Apify credits here
const { priceItem, pricingSummary } = await import("../src/pricing/index.js");
const { LocalStore } = await import("../src/store/local.js");

const file = "./data/selftest-store.json";
fs.rmSync(file, { force: true });
const store = new LocalStore(file);
const now = Date.now();
const prices = [210, 225, 199, 240, 230, 215, 205, 260, 222, 218, 35, 999];
for (const site of ["ebay.co.uk"]) {
  await store.setPriceCache(
    "iphone 13 128gb",
    site,
    prices.map((p, i) => ({
      title: `iPhone 13 128GB #${i}`,
      price: p,
      currency: "GBP",
      soldAt: new Date(now - i * 4 * 86400e3).toISOString(),
      condition: i === 3 ? "Brand New" : "Pre-owned",
      url: null,
      site,
    })),
  );
}

for (const strategy of ["quick", "balanced", "max"] as const) {
  const p = await priceItem({ store, query: "iPhone 13 128GB", condition: "good", strategy, minPrice: 200 });
  console.log(strategy, { p25: p.p25, median: p.median, p75: p.p75, start: p.startPrice, outliers: p.outliersDropped, condFilter: p.conditionFiltered, last30: p.soldLast30Days });
  assert.equal(p.source, "cache");
  assert.ok(!p.compsUsed.some((c) => c.title.endsWith("#10") || c.title.endsWith("#11")), "35 and 999 are dropped as outliers");
  assert.ok(p.conditionFiltered, "brand-new comp filtered out for a used item");
  assert.ok(p.startPrice >= 200);
  if (strategy === "balanced") console.log(pricingSummary(p));
}

const high = await priceItem({ store, query: "iPhone 13 128GB", condition: "good", strategy: "quick", minPrice: 400 });
assert.equal(high.startPrice, 400);
assert.ok(high.clampedToMin);

fs.rmSync(file, { force: true });
console.log("\nselftest: price math OK");
process.exit(0);
