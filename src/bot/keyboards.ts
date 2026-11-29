import { InlineKeyboard } from "grammy";
import { money } from "../config.js";
import type { ClarifyQuestion } from "../llm/schemas.js";
import { MIN_PCTS, minFromPct, type Suggestion } from "../pricing/limits.js";

/*
 * Callback data (max 64 bytes): "<action>:<itemId>[:args]".
 * Options are referenced by index, never by text.
 */

export const questionKb = (itemId: string, qi: number, q: ClarifyQuestion) => {
  const kb = new InlineKeyboard();
  q.options.slice(0, 4).forEach((o, oi) => kb.text(o.slice(0, 40), `q:${itemId}:${qi}:${oi}`).row());
  return kb.text("Type my own answer", `q:${itemId}:${qi}:x`);
};

/** Listing price suggestions. The strategy also sets the repricing schedule. */
export const priceChoiceKb = (itemId: string, suggestions: Suggestion[]) => {
  const kb = new InlineKeyboard();
  for (const s of suggestions) kb.text(`${s.label}: ${money(s.price)}`, `st:${itemId}:${s.strategy}`).row();
  return kb.text("Cancel", `cx:${itemId}`);
};

/** Minimum as a share of the listing price: "90% (€288)". */
export const minPriceKb = (itemId: string, listPrice: number) => {
  const kb = new InlineKeyboard();
  for (const pct of MIN_PCTS) kb.text(`${pct}% (${money(minFromPct(listPrice, pct))})`, `mp:${itemId}:${pct}`).row();
  return kb.text("No minimum", `mp:${itemId}:0`);
};

/** How the buyer gets it, asked before the draft. */
export const deliveryKb = (itemId: string) =>
  new InlineKeyboard()
    .text("Post it to them", `dl:${itemId}:post`)
    .row()
    .text("Post or collect", `dl:${itemId}:both`)
    .row()
    .text("Collection only", `dl:${itemId}:collect`);

/** /unlist: asked twice before anything changes. */
export const unlistKb = (itemId: string, stage: 1 | 2) =>
  new InlineKeyboard().text(stage === 1 ? "Unlist it" : "Yes, unlist", `ul:${itemId}:${stage}`).text("Cancel", `ux:${itemId}`);

export const approvalKb = (itemId: string) =>
  new InlineKeyboard()
    .text("Approve and publish", `ap:${itemId}`)
    .row()
    .text("Edit price", `ep:${itemId}`)
    .text("Edit minimum", `em:${itemId}`)
    .row()
    .text("Edit text", `et:${itemId}`)
    .row()
    .text("Cancel", `cx:${itemId}`);

/** No market data: the seller types a price, or the lookup runs again (it rebuilds the search). */
export const noPriceKb = (itemId: string) =>
  new InlineKeyboard().text("Search again", `rp:${itemId}`).text("Cancel", `cx:${itemId}`);

export const retryKb = (itemId: string) =>
  new InlineKeyboard().text("Retry", `rt:${itemId}`).text("Cancel", `cx:${itemId}`);

export const publishFailedKb = (itemId: string) =>
  new InlineKeyboard()
    .text("Retry eBay", `ap:${itemId}`)
    .row()
    .text("Publish to mock (simulated)", `pm:${itemId}`)
    .row()
    .text("Cancel", `cx:${itemId}`);

export const offerKb = (itemId: string, amount: number, counter: number | null) => {
  const kb = new InlineKeyboard().text("Accept", `oa:${itemId}:${amount}`);
  if (counter != null) kb.text(`Counter ${counter}`, `oc:${itemId}:${counter}`);
  return kb.text("Decline", `od:${itemId}:${amount}`);
};

/** /simulate_offer: send the suggested reply to the mock buyer, or write your own. */
export const offerReplyKb = (itemId: string) =>
  new InlineKeyboard().text("Send", `os:${itemId}`).text("Edit text", `oe:${itemId}`);

/** /reprice: "-10% (€516)" ... plus Keep price. */
export const repriceKb = (itemId: string, options: { pct: number; price: number }[]) => {
  const kb = new InlineKeyboard();
  options.forEach((o, i) => {
    kb.text(`${o.pct > 0 ? "+" : ""}${o.pct}% (${money(o.price)})`, `rv:${itemId}:${o.price}`);
    if (i % 2 === 1) kb.row();
  });
  if (options.length % 2 === 1) kb.row();
  return kb.text("Keep the price", `rk:${itemId}`);
};

/** /reprice outside the usual range: a second yes before the price changes. */
export const repriceConfirmKb = (itemId: string, price: number, current: number) =>
  new InlineKeyboard()
    .text(`Yes, change to ${money(price)}`, `rc:${itemId}:${price}`)
    .row()
    .text(`No, keep ${money(current)}`, `rk:${itemId}`);

export const liveKb = (itemId: string, url: string | null) => {
  const kb = new InlineKeyboard();
  if (url && url.startsWith("http")) kb.url("Open listing", url).row();
  return kb.text("Status", `ss:${itemId}`).text("End listing", `en:${itemId}`);
};
