/**
 * pnpm e2e:mock — runs the whole workflow offline: canned Claude outputs (LLM_MOCK), seeded price
 * cache, mock marketplace and a fake Telegram UI that prints messages. No tokens needed.
 */
import assert from "node:assert/strict";
import fs from "node:fs";

process.env.LLM_MOCK = "true";
process.env.MARKETPLACE_MODE = "mock";
process.env.APIFY_TOKEN = "";
process.env.OWNER_USER_ID = "42"; // the e2e seller is the owner; scripts/multiUser.ts covers other users

const { LocalStore } = await import("../src/store/local.js");
const { MockMarketplaceClient } = await import("../src/marketplace/mock.js");
const { initDeps, deps } = await import("../src/workflow/deps.js");
const { startItem } = await import("../src/workflow/intake.js");
const { answerQuestion, parsePrice } = await import("../src/workflow/clarify.js");
const { askEditMinimum, chooseSuggestion, parseMin, setMinimum, typedListPrice } = await import("../src/workflow/price.js");
const { recoverInterrupted } = await import("../src/workflow/machine.js");
const { priceSuggestions } = await import("../src/pricing/limits.js");
const { editPrice, editText, previewText } = await import("../src/workflow/draft.js");
const { setDelivery } = await import("../src/workflow/delivery.js");
const { approveAndPublish } = await import("../src/workflow/publish.js");
const { fastForward, runDueChecks } = await import("../src/workflow/monitor.js");
const { simulateOffer, adviseOffer, editOfferReply, sendOfferReply } = await import("../src/workflow/offers.js");
type Ui = import("../src/bot/ui.js").Ui;

const file = "./data/e2e-store.json";
fs.rmSync(file, { force: true });
const store = new LocalStore(file);

// Seed sold comps for the query the workflow will build ("apple iphone 13 128gb"). The cache is per user.
const now = Date.now();
await store.setPriceCache(
  (await store.getOrCreateUser(42)).id,
  "apple iphone 13 128gb",
  "ebay.co.uk",
  [215, 230, 205, 245, 225, 219, 238, 210, 228, 222, 40].map((p, i) => ({
    title: `iPhone 13 128GB sold #${i}`, price: p, currency: "GBP", soldAt: new Date(now - i * 3 * 86400e3).toISOString(),
    condition: "Pre-owned", url: null, site: "ebay.co.uk",
  })),
);

// A real JPEG isn't needed: the mock LLM never reads the bytes.
fs.mkdirSync("debug", { recursive: true });
fs.writeFileSync("debug/e2e.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

const log: string[] = [];
const say = (t: string) => {
  log.push(t);
  console.log(`  BOT> ${t.replace(/\n/g, "\n       ")}`);
};
const fakeUi = {
  send: async (_c: number, t: string) => (say(t), log.length),
  edit: async (_c: number, _m: number, t: string) => say(t),
  progress: async (_c: number, t: string) => (say(`[progress] ${t}`), { update: async (x: string) => say(`[progress] ${x}`), done: async (x: string) => say(x) }),
  sendPhoto: async (_c: number, p: string, cap?: string) => say(`[photo ${p}] ${cap ?? ""}`),
  sendAlbum: async (_c: number, ps: string[]) => say(`[album ${ps.length} photos]`),
  download: async (_f: string, dest: string) => {
    fs.mkdirSync(dest.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
    fs.copyFileSync("debug/e2e.jpg", dest);
    return fs.readFileSync(dest);
  },
} as unknown as Ui;
initDeps({ store, ui: fakeUi, market: new MockMarketplaceClient() });

const step = (s: string) => console.log(`\n== ${s} ==`);
const get = async (id: string) => (await store.getItem(id))!;

step("INTAKE (3 photos)");
await startItem(1, 42, ["a", "b", "c"], "iPhone, works fine");
const user = await store.getOrCreateUser(42);
let item = (await store.listItems(user.id))[0];
assert.equal(item.state, "CLARIFY");
assert.equal(item.attributes.questions?.length, 3);
assert.ok(!item.attributes.questions!.some((q) => /colou?r/i.test(q.text)), "colour is in the photos: not asked");

step("COLOUR QUESTION only when the photos don't show it");
{
  const { colourQuestion } = await import("../src/workflow/clarify.js");
  const base = item.attributes.intake!;
  const q = (id: string, text: string) => ({ id, text, options: ["A", "B"] });
  const noColour = { ...base, key_specs: [] };
  assert.equal(colourQuestion(noColour, [q("works", "Does it work?")])[0].id, "colour", "added when unknown");
  assert.equal(colourQuestion(noColour, [q("c", "Which colour?"), q("works", "Does it work?")]).length, 2, "not added twice");
  assert.equal(colourQuestion(base, [q("c", "Which colour?"), q("works", "Does it work?")]).length, 1, "dropped when known");
  assert.equal(colourQuestion({ ...noColour, category: "Textbook" }, [q("works", "Any notes?")]).length, 1, "books: never");
  assert.equal(colourQuestion({ ...noColour, category: "Games console" }, [])[0]?.id, "colour", "consoles: asked");
}

step("PRICE PARSING");
assert.equal(parsePrice("1Mio"), null, "1Mio is not a price");
assert.equal(parsePrice("2k"), null);
assert.equal(parsePrice("1,200"), 1200);
assert.equal(parsePrice("€120,50"), 120.5);
assert.equal(parsePrice("150 eur"), 150);
assert.deepEqual(parseMin("85%"), { pct: 85 });
assert.deepEqual(parseMin("250"), { amount: 250 });
assert.equal(parseMin("150%"), null);

step("CLARIFY -> PRICE (scrape first, then suggestions)");
for (let qi = 0; qi < 3; qi++) await answerQuestion(item.id, qi, item.attributes.questions![qi].options[0]);
item = await get(item.id);
assert.equal(item.state, "PRICE", `expected PRICE, got ${item.state}`);
assert.equal(item.attributes.pending?.kind, "choose_price");
assert.ok(item.attributes.pricing!.compsUsed.length >= 8, "priced from cached comps");
const sugg = priceSuggestions(item.attributes.pricing);
assert.ok(sugg.length >= 2, "suggestions shown");
console.log(`  suggestions ${sugg.map((x) => `${x.strategy} ${x.price}`).join(", ")}`);

step("RESTART while waiting for the seller");
await recoverInterrupted([item]);
item = await get(item.id);
assert.equal(item.state, "PRICE", "waiting for the seller is not interrupted work");

step("OUTRAGEOUS LISTING PRICE");
assert.match((await typedListPrice(item.id, 1_000_000)) ?? "", /far above the market/);
assert.match((await typedListPrice(item.id, 5000)) ?? "", /far above the market/);

step("CHOOSE balanced, then MINIMUM");
await chooseSuggestion(item.id, "balanced");
item = await get(item.id);
const balanced = sugg.find((x) => x.strategy === "balanced")!.price;
assert.equal(item.startPrice, balanced);
assert.equal(item.attributes.pending?.kind, "min_price");
assert.match((await setMinimum(item.id, { amount: 10_000 })) ?? "", /cannot be above the listing price/);
assert.equal(await setMinimum(item.id, { pct: 90 }), null);
item = await get(item.id);
assert.equal(item.state, "PRICE", "delivery is asked before the draft");
assert.equal(item.attributes.pending?.kind, "delivery");

step("DELIVERY: post or collect");
await setDelivery(item.id, "both");
item = await get(item.id);
assert.equal(item.state, "AWAIT_APPROVAL", `expected AWAIT_APPROVAL, got ${item.state}`);
assert.equal(item.attributes.delivery, "both");
assert.match(previewText(item), /Delivery: Postage \(Economy SDS Courier, buyer pays €9\) or collection in person/);
await setDelivery(item.id, "collect"); // stale button: ignored
assert.equal((await get(item.id)).attributes.delivery, "both");
assert.equal(item.minPrice, Math.floor(balanced * 0.9));
assert.equal(item.attributes.minPct, 90);
assert.ok(item.attributes.draft!.title.length <= 80);
console.log(`  start price ${item.startPrice}, minimum ${item.minPrice} (90%), median ${item.attributes.pricing!.median}`);

step("EDIT PRICE: a percentage minimum follows the price");
assert.match((await editPrice(item.id, 1_000_000)) ?? "", /far above the market/);
assert.equal(await editPrice(item.id, 279), null);
item = await get(item.id);
assert.equal(item.minPrice, Math.floor(279 * 0.9));

step("EDIT MINIMUM at approval: fixed amount");
await askEditMinimum(item.id);
assert.equal((await get(item.id)).attributes.pending?.kind, "edit_min");
assert.equal(await setMinimum(item.id, { amount: 230 }), null);
item = await get(item.id);
assert.equal(item.state, "AWAIT_APPROVAL");
assert.equal(item.minPrice, 230);
assert.equal(item.attributes.minPct, null);
assert.match((await editPrice(item.id, 100)) ?? "", /below your minimum.*Edit minimum/);

step("EDIT TEXT");
await editText(item.id, "shorter title please");
item = await get(item.id);
assert.equal(item.attributes.draft!.price, 279);

step("APPROVE & PUBLISH (mock)");
await approveAndPublish(item);
item = await get(item.id);
assert.equal(item.state, "LIVE");
assert.match(item.listingId!, /^MOCK-/);

step("/simulate_offer");
{
  // 1st: "is it available?", 2nd: 50% lowball -> "lowest is 95%", 3rd: between min and price -> accept, 4th loops.
  const replies: string[] = [];
  for (let i = 0; i < 4; i++) {
    await simulateOffer(await get(item.id));
    const p = (await get(item.id)).attributes.pending;
    assert.ok(p?.kind === "offer_reply");
    assert.equal(p.step, i % 3);
    replies.push(p.reply);
  }
  assert.match(replies[0], /still available/);
  assert.match(replies[1], /lowest I can do is €265/); // 95% of 279
  assert.match(replies[2], /Deal! €255/); // halfway between 230 and 279 (rounded)
  assert.equal(replies[3], replies[0]);
  await editOfferReply(item.id);
  await sendOfferReply(item.id, "Yes, still here!");
  item = await get(item.id);
  assert.equal(item.attributes.pending, null);
  assert.equal(item.state, "LIVE");
}
assert.equal(adviseOffer(200, 279, 230).action, "decline");
assert.equal(adviseOffer(270, 279, 230).action, "accept");
const c = adviseOffer(240, 279, 230);
assert.ok(c.action === "counter" && c.counter >= 230);

step("/reprice: options, typed amount and percentage");
{
  const { repriceOptions, parseReprice, askReprice, applyReprice } = await import("../src/workflow/reprice.js");
  assert.deepEqual(repriceOptions(279).map((o) => o.price), [251, 265, 293, 307]);
  assert.deepEqual(parseReprice("-8%", 279), { price: 257 });
  assert.deepEqual(parseReprice("+5%", 279), { price: 293 });
  assert.ok("error" in parseReprice("8%", 279)!, "unsigned % asks lower or raise");
  assert.deepEqual(parseReprice("€265", 279), { price: 265 });
  assert.equal(parseReprice("cheaper", 279), null);

  const { needsConfirm } = await import("../src/workflow/reprice.js");
  assert.equal(needsConfirm(279, 230, 307), null, "+10% is fine");
  assert.equal(needsConfirm(279, 230, 320), null, "+14.7% is fine");
  assert.match(needsConfirm(279, 230, 330) ?? "", /18% higher/);
  assert.match(needsConfirm(165, 142, 220) ?? "", /33% higher/);
  assert.match(needsConfirm(279, 0, 230) ?? "", /18% lower/);
  assert.match(needsConfirm(279, 260, 251) ?? "", /below your minimum/);

  // In range: changes straight away, minimum unchanged.
  await askReprice(item);
  assert.equal((await get(item.id)).attributes.pending?.kind, "reprice");
  assert.equal(await applyReprice(item.id, 265), null);
  item = await get(item.id);
  assert.equal(item.currentPrice, 265);
  assert.equal(item.minPrice, 230);
  assert.equal(item.attributes.pending ?? null, null);

  // Impossible prices are still refused outright.
  assert.match((await applyReprice(item.id, 1_000_000)) ?? "", /too high/);
  assert.match((await applyReprice(item.id, 0)) ?? "", /above 0/);

  // Below the minimum: asks first, nothing changes until yes; then a new minimum.
  await askReprice(item);
  assert.equal(await applyReprice(item.id, 200), null);
  item = await get(item.id);
  assert.equal(item.currentPrice, 265, "not changed before the yes");
  assert.deepEqual(item.attributes.pending, { kind: "reprice", confirm: 200 });
  assert.equal(await applyReprice(item.id, 200, true), null);
  item = await get(item.id);
  assert.equal(item.currentPrice, 200);
  assert.equal(item.attributes.pending?.kind, "reprice_min");
  assert.equal(await setMinimum(item.id, { pct: 90 }), null);
  item = await get(item.id);
  assert.equal(item.minPrice, 180);
  assert.equal(item.attributes.pending ?? null, null);
  assert.equal(item.state, "LIVE");

  // Far above the market: sending the same price twice also confirms.
  await askReprice(item);
  assert.equal(await applyReprice(item.id, 900), null);
  assert.equal((await get(item.id)).currentPrice, 200);
  assert.equal(await applyReprice(item.id, 900), null);
  item = await get(item.id);
  assert.equal(item.currentPrice, 900);
  assert.equal(item.attributes.pending?.kind, "reprice_min");
  assert.equal(await setMinimum(item.id, { amount: 230 }), null);

  // Back to 279 / 230 (a 69% drop, so it needs the yes) so the scheduled drops start from the same place.
  assert.equal(await applyReprice(item.id, 279), null);
  assert.equal((await get(item.id)).currentPrice, 900, "big drop waits for the yes");
  await applyReprice(item.id, 279, true);
  await setMinimum(item.id, { amount: 230 });
  item = await get(item.id);
  assert.equal(item.currentPrice, 279);
  assert.equal(item.minPrice, 230);
}

step("/unlist: two yeses, then it comes off eBay");
{
  const { askUnlist, confirmUnlist, cancelUnlist, doUnlist, canUnlist } = await import("../src/workflow/unlist.js");
  assert.ok(canUnlist(item));
  await askUnlist(item);
  await doUnlist(item.id); // second yes before the first: ignored
  assert.equal((await get(item.id)).state, "LIVE", "nothing before both yeses");
  await cancelUnlist(item.id);
  assert.equal((await get(item.id)).attributes.pending ?? null, null);
  await confirmUnlist(item.id); // stale first yes after cancel: ignored
  assert.equal((await get(item.id)).attributes.pending ?? null, null);
  assert.equal((await get(item.id)).state, "LIVE");

  // The full path on a second listed item, so the main item keeps going below.
  const other = await store.createItem({ userId: item.userId, chatId: item.chatId, attributes: { draft: item.attributes.draft } });
  let o = await store.updateItem(other.id, { state: "LIVE", listingId: "MOCK-UNLIST", nextCheckAt: new Date().toISOString(), attributes: { simulatedListing: true } });
  await askUnlist(o);
  await confirmUnlist(o.id);
  assert.deepEqual((await get(o.id)).attributes.pending, { kind: "unlist", stage: 2 });
  await doUnlist(o.id);
  o = await get(o.id);
  assert.equal(o.state, "ENDED");
  assert.equal(o.nextCheckAt, null, "repricing stopped");
  assert.equal(o.attributes.endedListingId, "MOCK-UNLIST");
  assert.ok(!canUnlist(o), "can't unlist twice");
  assert.ok((await store.listEvents(o.id)).some((e) => e.type === "ended"));
}

step("/fastforward 7");
await fastForward(item, 7);
assert.ok((await runDueChecks()) >= 1);
item = await get(item.id);
console.log(`  price now ${item.currentPrice}`);
assert.ok(item.currentPrice! < 279 && item.currentPrice! >= 230, "dropped, not below floor");

step("/fastforward 7 (day 14)");
await fastForward(item, 7);
await runDueChecks();
item = await get(item.id);
assert.ok(item.currentPrice! >= 230);

step("/fastforward 7 (day 21)");
await fastForward(item, 7);
await runDueChecks();
item = await get(item.id);
assert.equal(item.state, "ENDED");

const events = await store.listEvents(item.id);
console.log(`\n${events.length} events: ${[...new Set(events.map((e) => e.type))].join(", ")}`);
// ---- No market data: seller types the price; large prices need a second send ----
{
  console.log("\n== NO MARKET DATA ==");
  await store.setPriceCache((await store.getOrCreateUser(43)).id, "apple iphone 13 128gb", "ebay.co.uk", []);
  await startItem(1, 43, ["a"], "");
  const u = await store.getOrCreateUser(43);
  let it = (await store.listItems(u.id))[0];
  for (let qi = 0; qi < 3; qi++) await answerQuestion(it.id, qi, it.attributes.questions![qi].options[0]);
  it = await get(it.id);
  assert.equal(it.state, "PRICE");
  assert.equal(priceSuggestions(it.attributes.pricing).length, 0);
  assert.match((await typedListPrice(it.id, 1_000_000)) ?? "", /too high/);
  assert.match((await typedListPrice(it.id, 3000)) ?? "", /Send 3000 again to confirm/);
  assert.equal(await typedListPrice(it.id, 3000), null, "second send confirms");
  it = await get(it.id);
  assert.equal(it.startPrice, 3000);
  assert.equal(it.attributes.pending?.kind, "min_price");
  console.log("no market data: OK");
}

// ---- /demo seed: ready-made item at the approval step, then publish (mock) and reprice ----
{
  console.log("\n== /demo ==");
  const { seedDemoItem } = await import("../src/bot/demoSeed.js");
  const { previewText } = await import("../src/workflow/draft.js");
  const demo = await seedDemoItem(4242, 4242);
  assert.equal(demo.state, "AWAIT_APPROVAL");
  const text = previewText(demo);
  say(text);
  assert.match(text, /demo data/);
  assert.match(text, /€120/);
  await approveAndPublish(demo);
  const live = (await store.getItem(demo.id))!;
  assert.equal(live.state, "LIVE");
  await fastForward(live, 7);
  await runDueChecks();
  const after = (await store.getItem(demo.id))!;
  assert.ok((after.currentPrice ?? 0) >= 90, "never below the demo floor");
  console.log(`  demo price now ${after.currentPrice}`);
  console.log("e2e /demo: OK");
}

fs.rmSync(file, { force: true });
console.log("\ne2e (mock): OK");
process.exit(0);
