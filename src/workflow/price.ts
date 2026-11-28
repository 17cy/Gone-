import { minPriceKb, priceChoiceKb } from "../bot/keyboards.js";
import { money } from "../config.js";
import { buildQuery, priceItem, pricingSummary } from "../pricing/index.js";
import { checkListPrice, checkMinPrice, CONFIRM_ABOVE, minSuggestions, priceSuggestions } from "../pricing/limits.js";
import type { Item, Strategy } from "../types.js";
import { deps } from "./deps.js";
import { runDraft } from "./draft.js";
import { guard, transition } from "./machine.js";

/*
 * PRICE, in three steps:
 *   1. scrape sold listings once and show the market with three suggested prices
 *   2. the seller taps one (or types their own); it is checked against the market
 *   3. the seller sets a minimum (at most the listing price); then DRAFT
 */

export async function runPricing(itemId: string) {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  const query = buildQuery(item.attributes.intake, item.attributes.answers, `${item.brand ?? ""} ${item.model ?? ""}`.trim());
  const progress = await ui.progress(item.chatId, `Checking recent sold listings for "${query}"...`);

  // Strategy and minimum are chosen after the seller sees the market, so price neutrally here.
  const pricing = await priceItem({ store, query, condition: item.condition ?? "good", strategy: "balanced", minPrice: 0 });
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

  await store.updateItem(itemId, { attributes: { pricing, pending: { kind: "choose_price" } } });
  const suggestions = priceSuggestions(pricing);
  if (!suggestions.length) {
    await progress.done(`${pricingSummary(pricing)}\n\nWhat price should I list it at? Reply with a number, e.g. 150.`);
    return;
  }
  await progress.done(`${pricingSummary(pricing)}\n\nPick a listing price, or type your own.`);
  await ui.send(item.chatId, "Listing price:", priceChoiceKb(itemId, suggestions));
}

/** The seller tapped a suggestion. Uses the stored market data: no second scrape. */
export async function chooseSuggestion(itemId: string, strategy: Strategy) {
  const item = (await deps.store.getItem(itemId))!;
  if (!waitingFor(item, "choose_price")) return;
  const s = priceSuggestions(item.attributes.pricing).find((x) => x.strategy === strategy);
  if (!s) return;
  await setListPrice(item, s.price, strategy);
}

/** The seller typed a listing price. Returns a message if it was not accepted. */
export async function typedListPrice(itemId: string, n: number): Promise<string | null> {
  const item = (await deps.store.getItem(itemId))!;
  if (!waitingFor(item, "choose_price")) return null;
  const err = await confirmListPrice(item, n, null);
  if (err) return err;
  await setListPrice(item, n, null);
  return null;
}

/**
 * Shared check for a listing price: market cap, minimum, and a second send to confirm
 * large prices when there is no market data. Returns a message, or null if accepted.
 */
export async function confirmListPrice(item: Item, n: number, minPrice: number | null): Promise<string | null> {
  const pricing = item.attributes.pricing;
  const err = checkListPrice(n, pricing, minPrice);
  if (err) return err;
  const pending = item.attributes.pending;
  const unchecked = pricing?.p75 == null && n > CONFIRM_ABOVE;
  if (unchecked && (pending?.kind === "choose_price" || pending?.kind === "edit_price") && pending.confirm !== n) {
    await deps.store.updateItem(item.id, { attributes: { pending: { ...pending, confirm: n } } });
    return `${money(n)} is high and I have no market data to check it. Send ${n} again to confirm, or send a different price.`;
  }
  return null;
}

async function setListPrice(item: Item, price: number, strategy: Strategy | null) {
  const { store, ui } = deps;
  await store.updateItem(item.id, {
    startPrice: price,
    currentPrice: price,
    strategy: strategy ?? "balanced",
    attributes: { pending: { kind: "min_price" } },
  });
  await store.addEvent(item.id, "list_price", { price, strategy: strategy ?? "own" });
  await ui.send(
    item.chatId,
    `Listing price: ${money(price)}.\n\nWhat is the lowest price you would accept? If it does not sell, I lower the price over time, but never below this. Tap one or type a number.`,
    minPriceKb(item.id, minSuggestions(price)),
  );
}

/** Sets the minimum, then writes the draft. Returns a message if it was not accepted. */
export async function setMinPrice(itemId: string, value: number): Promise<string | null> {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  if (!waitingFor(item, "min_price") || item.startPrice == null) return null;
  const err = checkMinPrice(value, item.startPrice);
  if (err) return err;
  const updated = await store.updateItem(itemId, { minPrice: value, attributes: { pending: null } });
  await store.addEvent(itemId, "min_price", { minPrice: value });
  await ui.send(item.chatId, value > 0 ? `Minimum set to ${money(value)}.` : "No minimum set.");
  await transition(updated, "DRAFT");
  await guard(itemId, "draft", () => runDraft(itemId));
  return null;
}

const waitingFor = (item: Item, kind: "choose_price" | "min_price") =>
  item.state === "PRICE" && item.attributes.pending?.kind === kind;
