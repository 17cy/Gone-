import { minPriceKb, noPriceKb, priceChoiceKb } from "../bot/keyboards.js";
import { money } from "../config.js";
import { buildQuery, priceItem, pricingSummary } from "../pricing/index.js";
import { checkListPrice, checkMinPrice, CONFIRM_ABOVE, minFromPct, priceSuggestions } from "../pricing/limits.js";
import type { Item, Strategy } from "../types.js";
import { deps } from "./deps.js";
import { parsePrice } from "./clarify.js";
import { askDelivery } from "./delivery.js";
import { sendPreview } from "./draft.js";

/*
 * PRICE, in three steps:
 *   1. scrape sold listings once and show the market with three suggested prices
 *   2. the seller taps one (or types their own); it is checked against the market
 *   3. the seller sets a minimum (at most the listing price)
 *   4. the seller picks how the buyer gets it (delivery.ts); then DRAFT
 */

export async function runPricing(itemId: string) {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  const query = buildQuery(item.attributes.intake, item.attributes.answers, `${item.brand ?? ""} ${item.model ?? ""}`.trim());
  const progress = await ui.progress(item.chatId, `Checking recent sold listings for "${query}"...`);

  // Strategy and minimum are chosen after the seller sees the market, so price neutrally here.
  const pricing = await priceItem({ store, userId: item.userId, query, brand: item.attributes.intake?.brand ?? item.brand, condition: item.condition ?? "good", strategy: "balanced", minPrice: 0 });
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
    await progress.done(`${pricingSummary(pricing)}\n\nType the price to list it at (e.g. 150), or search again.`, noPriceKb(itemId));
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
    `Listing price: ${money(price)}.\n\nHow low would you go? If it does not sell, I lower the price over time, but never below this. Tap one, or type an amount or a percentage, e.g. 85%.`,
    minPriceKb(item.id, price),
  );
}

export type MinInput = { pct: number } | { amount: number };

/** "90%" -> percentage of the listing price; "250" -> fixed amount. Null if neither. */
export function parseMin(text: string): MinInput | null {
  const m = text.trim().match(/^(\d{1,3}(?:[.,]\d+)?)\s*%$/);
  if (m) {
    const pct = Number(m[1].replace(",", "."));
    return pct >= 0 && pct <= 100 ? { pct } : null;
  }
  const amount = parsePrice(text);
  return amount == null ? null : { amount };
}

/**
 * Sets the minimum, as a percentage of the listing price or a fixed amount.
 * In PRICE it then asks about delivery; at the approval step it shows the updated preview.
 * Returns a message if it was not accepted.
 */
export async function setMinimum(itemId: string, input: MinInput): Promise<string | null> {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  const inPrice = waitingFor(item, "min_price");
  const atApproval = item.state === "AWAIT_APPROVAL";
  const afterReprice = item.state === "LIVE" && item.attributes.pending?.kind === "reprice_min";
  if ((!inPrice && !atApproval && !afterReprice) || item.startPrice == null) return null;
  const listPrice = item.currentPrice ?? item.startPrice;
  const value = "pct" in input ? minFromPct(listPrice, input.pct) : input.amount;
  const err = checkMinPrice(value, listPrice);
  if (err) return err;
  const minPct = "pct" in input && input.pct > 0 ? input.pct : null;
  const updated = await store.updateItem(itemId, { minPrice: value, attributes: { pending: null, minPct } });
  await store.addEvent(itemId, "min_price", { minPrice: value, minPct });
  await ui.send(item.chatId, value > 0 ? `Minimum set to ${money(value)}${minPct ? ` (${minPct}% of the price)` : ""}.` : "No minimum set.");
  if (afterReprice) return null; // the listing stays live; automatic price drops now stop at the new minimum
  if (atApproval) {
    await sendPreview(updated);
    return null;
  }
  await askDelivery(updated);
  return null;
}

/** Approval step: show the minimum options again for the current price. */
export async function askEditMinimum(itemId: string) {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  if (item.state !== "AWAIT_APPROVAL") return;
  const listPrice = item.currentPrice ?? item.startPrice ?? 0;
  await store.updateItem(itemId, { attributes: { pending: { kind: "edit_min" } } });
  await ui.send(
    item.chatId,
    `Price is ${money(listPrice)}. Your minimum is ${money(item.minPrice)}.\nHow low would you go? Tap one, or type an amount or a percentage, e.g. 85%.`,
    minPriceKb(itemId, listPrice),
  );
}

const waitingFor = (item: Item, kind: "choose_price" | "min_price") =>
  item.state === "PRICE" && item.attributes.pending?.kind === kind;
