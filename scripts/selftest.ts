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
    "selftest",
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
  const p = await priceItem({ store, userId: "selftest", query: "iPhone 13 128GB", condition: "good", strategy, minPrice: 200 });
  console.log(strategy, { p25: p.p25, median: p.median, p75: p.p75, start: p.startPrice, outliers: p.outliersDropped, condFilter: p.conditionFiltered, last30: p.soldLast30Days });
  assert.equal(p.source, "cache");
  assert.ok(!p.compsUsed.some((c) => c.title.endsWith("#10") || c.title.endsWith("#11")), "35 and 999 are dropped as outliers");
  assert.ok(p.conditionFiltered, "brand-new comp filtered out for a used item");
  assert.ok(p.startPrice >= 200);
  if (strategy === "balanced") console.log(pricingSummary(p));
}

const high = await priceItem({ store, userId: "selftest", query: "iPhone 13 128GB", condition: "good", strategy: "quick", minPrice: 400 });
assert.equal(high.startPrice, 400);
assert.ok(high.clampedToMin);

// Exact model and similar condition (titles taken from real ebay.co.uk sales).
const { isSameProduct } = await import("../src/pricing/index.js");
const { matchesCondition } = await import("../src/pricing/math.js");
const q15 = "Apple iPhone 15 128GB";
assert.ok(isSameProduct("iPhone 15 Black 128GB Genuine Unlocked", q15, "Apple"), "brand may be missing");
assert.ok(isSameProduct("Apple iPhone 15 - 128 GB Unlocked", q15, "Apple"), "'128 GB' counts as 128GB");
assert.ok(!isSameProduct("Apple iPhone 13 128GB Unlocked", q15, "Apple"), "other model");
assert.ok(!isSameProduct("Apple iPhone 15 Pro 128GB", q15, "Apple"), "other variant");
assert.ok(!isSameProduct("Apple iPhone 15 - 128GB 256GB 512GB - All Colours", q15, "Apple"), "multi-variant shop listing");
assert.ok(!isSameProduct("Apple iPhone 15 Black Bar Smartphone", q15, "Apple"), "storage not stated");
// Other electronics (real ebay.co.uk titles).
const s23 = "Samsung Galaxy S23 128GB";
assert.ok(isSameProduct("Samsung Galaxy S23 128GB 8GB RAM Dual SIM 50MP Bar Phone Black", s23, "Samsung"), "RAM is not a second storage size");
assert.ok(!isSameProduct("NEW Samsung Galaxy S23 5G 128GB/256GB Unlocked Android Smartphone", s23, "Samsung"), "two storage sizes");
assert.ok(!isSameProduct("Samsung Galaxy S23 FE 128GB Grey Unlocked", s23, "Samsung"), "FE is another model");
assert.ok(!isSameProduct("Samsung Galaxy S22 5G - S23 5G - S24 5G -128GB - S25 5G Unlocked", s23, "Samsung"), "names other models");
const mba = 'Apple MacBook Air M2 13" 256GB';
assert.ok(isSameProduct("Apple MacBook Air 13.6in M2 8GB 256GB SSD Midnight Blue", mba, "Apple"), "13.6in counts as 13 inch; 8GB is RAM");
assert.ok(!isSameProduct("Apple Macbook Air M3 13inch 256GB", mba, "Apple"), "M3 is another model");
assert.ok(!isSameProduct("MacBook Air 13\" M2 (2022) A2681 Logic Board 256GB", mba, "Apple"), "a logic board is a part");
const xm4 = "Sony WH-1000XM4";
assert.ok(isSameProduct("Sony WH1000XM4 Bluetooth Headphones Blue w/ Zip Carry Case", xm4, "Sony"), "hyphen optional; a case is fine");
assert.ok(!isSameProduct("Soft Memory Foam Ear Pads For Sony WH-1000XM4", xm4, "Sony"), "accessory for the product");
assert.ok(!isSameProduct("Nintendo Switch OLED Bundle inc Mario Kart 8", "Nintendo Switch OLED", "Nintendo"), "bundle");
assert.ok(isSameProduct("Nintendo Switch OLED Model HEG-001 Handheld Console - 64GB - White", "Nintendo Switch OLED", "Nintendo"));

const used = { condition: "Pre-owned", title: "Apple iPhone 15 128GB Black" };
assert.ok(matchesCondition(used, "like new") && matchesCondition(used, "good"));
assert.ok(!matchesCondition({ condition: "Excellent - Refurbished", title: "Apple iPhone 15 128GB" }, "like new"), "refurbished is not used");
assert.ok(!matchesCondition({ condition: "Opened – never used", title: "Apple iPhone 15 128GB" }, "like new"), "unused is not used");
assert.ok(!matchesCondition({ condition: "Pre-owned", title: "Apple iPhone 15 128GB Cracked Back Glass" }, "good"), "damaged is not good");
assert.ok(matchesCondition({ condition: "Pre-owned", title: "Apple iPhone 15 128GB Cracked Back Glass" }, "poor"));
assert.ok(matchesCondition({ condition: "Opened – never used", title: "Apple iPhone 15 128GB" }, "new"));

fs.rmSync(file, { force: true });
console.log("\nselftest: price math OK");
process.exit(0);
