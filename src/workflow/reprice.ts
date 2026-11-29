import { minPriceKb, repriceConfirmKb, repriceKb } from "../bot/keyboards.js";
import { money } from "../config.js";
import { HARD_CAP } from "../pricing/limits.js";
import type { Item } from "../types.js";
import { parsePrice } from "./clarify.js";
import { deps } from "./deps.js";
import { listingMarketFor } from "./market.js";

/*
 * /reprice: the seller changes the price of a live listing by hand. Four quick options
 * (-10%, -5%, +5%, +10%) or a typed amount / percentage.
 * A price below the minimum, or more than 15% above or below the current price, needs a
 * second yes; after that the seller sets a new minimum for the new price. Only impossible
 * prices (0, above the hard cap) are refused outright.
 */

export const REPRICE_STEPS = [-10, -5, 5, 10];

export type RepriceOption = { pct: number; price: number };

/** The four quick options (any that would equal the current price are left out). */
export function repriceOptions(current: number): RepriceOption[] {
  return REPRICE_STEPS.map((pct) => ({ pct, price: Math.round(current * (1 + pct / 100)) })).filter(
    (o) => o.price !== current && o.price > 0,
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
  await deps.store.updateItem(item.id, { attributes: { pending: { kind: "reprice" } } });
  const text =
    `${item.attributes.draft?.title ?? "Your item"}\n` +
    `Listed at ${money(current)}${item.minPrice ? `, your minimum is ${money(item.minPrice)}` : ""}.\n\n` +
    "Pick a new price, or type an amount (e.g. 150) or a percentage (e.g. -8% or +5%).";
  await deps.ui.send(item.chatId, text, repriceKb(item.id, repriceOptions(current)));
}

/** A change bigger than this (either way) needs a second yes. */
export const CONFIRM_CHANGE_PCT = 15;

/** Why this price needs a second yes, or null if it doesn't. */
export function needsConfirm(current: number, minPrice: number | null, n: number): string | null {
  if (minPrice && n < minPrice) return `${money(n)} is below your minimum of ${money(minPrice)}.`;
  const change = current > 0 ? ((n - current) / current) * 100 : 0;
  if (Math.abs(change) > CONFIRM_CHANGE_PCT)
    return `${money(n)} is ${Math.round(Math.abs(change))}% ${change > 0 ? "higher" : "lower"} than the current price of ${money(current)}.`;
  return null;
}

/**
 * Changes the price on eBay (or the simulated listing). A price below the minimum or far above
 * the market first asks for a second yes (confirmed = true, or the same price sent again), and
 * afterwards asks for a new minimum. Returns an error message, or null.
 */
export async function applyReprice(itemId: string, price: number, confirmed = false): Promise<string | null> {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  if (item.state !== "LIVE") return "This item isn't listed any more, so its price can't be changed.";
  const current = item.currentPrice ?? item.startPrice ?? 0;
  const n = Math.round(price * 100) / 100;
  if (!(n > 0)) return "The price must be above 0.";
  if (n > HARD_CAP) return `${money(n)} is too high. The most I can list anything at is ${money(HARD_CAP)}.`;
  if (n === current) return `It's already listed at ${money(current)}.`;

  const pending = item.attributes.pending;
  const sentTwice = pending?.kind === "reprice" && pending.confirm === n;
  const why = needsConfirm(current, item.minPrice, n);
  if (why && !confirmed && !sentTwice) {
    await store.updateItem(itemId, { attributes: { pending: { kind: "reprice", confirm: n } } });
    await ui.send(
      item.chatId,
      `${why}\nChange the price to ${money(n)} anyway? If you do, I'll ask you for a new minimum.`,
      repriceConfirmKb(itemId, n, current),
    );
    return null;
  }

  await store.updateItem(itemId, { attributes: { pending: null } });
  const progress = await ui.progress(item.chatId, `Changing the price to ${money(n)}...`);
  const res = await (await listingMarketFor(item)).revisePrice(item.listingId!, n);
  const simulated = res.simulated || Boolean(item.attributes.simulatedListing);
  await store.updateItem(itemId, { currentPrice: n });
  await store.addEvent(itemId, "price_change", { from: current, to: n, reason: "Changed by you", manual: true, simulated });
  if (res.screenshotPath) await ui.sendPhoto(item.chatId, res.screenshotPath, "Price change on eBay (dry run, not saved)").catch(() => {});
  const done = `Price changed from ${money(current)} to ${money(n)}.${simulated ? " This is a dry run, so eBay itself wasn't changed." : ""}`;
  if (!why) {
    await progress.done(done + (item.minPrice ? `\nYour minimum of ${money(item.minPrice)} is unchanged.` : ""));
    return null;
  }
  // Out of the usual range: the old minimum may not fit any more, so the seller sets a new one.
  await progress.done(done);
  await store.updateItem(itemId, { attributes: { pending: { kind: "reprice_min" } } });
  await ui.send(
    item.chatId,
    `Now set a new minimum for ${money(n)}${item.minPrice ? ` (it was ${money(item.minPrice)})` : ""}. ` +
      "Tap one, or type an amount or a percentage, e.g. 85%.",
    minPriceKb(itemId, n),
  );
  return null;
}
