import { repriceKb } from "../bot/keyboards.js";
import { money } from "../config.js";
import { checkListPrice } from "../pricing/limits.js";
import type { Item } from "../types.js";
import { parsePrice } from "./clarify.js";
import { deps } from "./deps.js";

/*
 * /reprice: the seller changes the price of a live listing by hand. Four quick options
 * (-10%, -5%, +5%, +10%) or a typed amount / percentage. The minimum is never crossed and
 * outrageous prices are refused, same as when the price was first set.
 */

export const REPRICE_STEPS = [-10, -5, 5, 10];

export type RepriceOption = { pct: number; price: number };

/** The quick options that are allowed: not below the minimum, not the current price. */
export function repriceOptions(current: number, minPrice: number | null): RepriceOption[] {
  return REPRICE_STEPS.map((pct) => ({ pct, price: Math.round(current * (1 + pct / 100)) })).filter(
    (o) => o.price !== current && o.price > 0 && (minPrice == null || o.price >= minPrice),
  );
}

/**
 * "540", "€540" -> that price. "-8%" / "+8%" -> current price changed by that much.
 * A percentage without a sign is ambiguous, so it asks again.
 */
export function parseReprice(text: string, current: number): { price: number } | { error: string } | null {
  const t = text.trim().replace(/\s+/g, "");
  const pct = t.match(/^([+-])?(\d{1,2}(?:[.,]\d+)?)%$/);
  if (pct) {
    const n = Number(pct[2].replace(",", "."));
    if (!pct[1]) return { error: `Lower or raise? Type -${n}% to lower the price or +${n}% to raise it.` };
    return { price: Math.round(current * (1 + (pct[1] === "-" ? -n : n) / 100)) };
  }
  const n = parsePrice(text);
  return n == null ? null : { price: n };
}

export async function askReprice(item: Item) {
  const current = item.currentPrice ?? item.startPrice ?? 0;
  const options = repriceOptions(current, item.minPrice);
  const hidden = options.length < REPRICE_STEPS.length && item.minPrice;
  await deps.store.updateItem(item.id, { attributes: { pending: { kind: "reprice" } } });
  const text =
    `${item.attributes.draft?.title ?? "Your item"}\n` +
    `Listed at ${money(current)}${item.minPrice ? `, your minimum is ${money(item.minPrice)}` : ""}.\n\n` +
    "Pick a new price, or type an amount (e.g. 150) or a percentage (e.g. -8% or +5%)." +
    (hidden ? "\nSome lower options are hidden because they would go below your minimum." : "");
  await deps.ui.send(item.chatId, text, repriceKb(item.id, options));
}

/** Applies the new price on eBay (or the simulated listing). Returns an error message, or null. */
export async function applyReprice(itemId: string, price: number): Promise<string | null> {
  const { store, ui, market } = deps;
  const item = (await store.getItem(itemId))!;
  if (item.state !== "LIVE") return "This item isn't listed any more, so its price can't be changed.";
  const current = item.currentPrice ?? item.startPrice ?? 0;
  const n = Math.round(price * 100) / 100;
  if (n === current) return `It's already listed at ${money(current)}.`;
  const err = checkListPrice(n, item.attributes.pricing, item.minPrice);
  if (err) return err;

  await store.updateItem(itemId, { attributes: { pending: null } });
  const progress = await ui.progress(item.chatId, `Changing the price to ${money(n)}...`);
  const res = await market.revisePrice(item.listingId!, n);
  const simulated = res.simulated || Boolean(item.attributes.simulatedListing);
  await store.updateItem(itemId, { currentPrice: n });
  await store.addEvent(itemId, "price_change", { from: current, to: n, reason: "Changed by you", manual: true, simulated });
  if (res.screenshotPath) await ui.sendPhoto(item.chatId, res.screenshotPath, "Price change on eBay (dry run, not saved)").catch(() => {});
  await progress.done(
    `Price changed from ${money(current)} to ${money(n)}.${simulated ? " This is a dry run, so eBay itself wasn't changed." : ""}` +
      (item.minPrice ? `\nYour minimum of ${money(item.minPrice)} is unchanged.` : ""),
  );
  return null;
}
