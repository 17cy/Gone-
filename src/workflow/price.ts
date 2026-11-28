import { buildQuery, priceItem, pricingSummary } from "../pricing/index.js";
import { deps } from "./deps.js";
import { runDraft } from "./draft.js";
import { guard, transition } from "./machine.js";

/** PRICE: sold comps -> start price. Then DRAFT. */
export async function runPricing(itemId: string) {
  const { store, ui } = deps;
  let item = (await store.getItem(itemId))!;
  const intake = item.attributes.intake;
  const query = buildQuery(intake, item.attributes.answers, `${item.brand ?? ""} ${item.model ?? ""}`.trim());
  const progress = await ui.progress(item.chatId, `Checking recent sold listings for "${query}"…`);

  const pricing = await priceItem({
    store,
    query,
    condition: item.condition ?? "good",
    strategy: item.strategy ?? "balanced",
    minPrice: item.minPrice ?? 0,
  });
  await store.addEvent(itemId, "comps", {
    query,
    source: pricing.source,
    note: pricing.sourceNote,
    n: pricing.compsUsed.length,
    p25: pricing.p25,
    median: pricing.median,
    p75: pricing.p75,
    comps: pricing.compsUsed.slice(0, 30).map((c) => ({ title: c.title, price: c.price, soldAt: c.soldAt, url: c.url })),
  });

  // No market data and no minimum: we can't pick a number honestly, so ask.
  if (pricing.compsUsed.length === 0 && pricing.startPrice <= 0) {
    item = await store.updateItem(itemId, { attributes: { pricing, pending: { kind: "edit_price" } } });
    await progress.done(`${pricingSummary(pricing).split("\n")[0]}\nWhat price should I list it at? Reply with a number.`);
    return;
  }

  item = await store.updateItem(itemId, { startPrice: pricing.startPrice, currentPrice: pricing.startPrice, attributes: { pricing } });
  await progress.done(pricingSummary(pricing));
  item = await transition(item, "DRAFT");
  await guard(itemId, "draft", () => runDraft(itemId));
}
