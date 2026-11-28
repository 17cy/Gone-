import { InlineKeyboard } from "grammy";
import { money } from "../config.js";
import type { ClarifyQuestion } from "../llm/schemas.js";
import type { Suggestion } from "../pricing/limits.js";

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

export const minPriceKb = (itemId: string, options: number[]) => {
  const kb = new InlineKeyboard();
  for (const n of options) kb.text(money(n), `mn:${itemId}:${n}`);
  return kb.row().text("No minimum", `mn:${itemId}:0`);
};

export const approvalKb = (itemId: string) =>
  new InlineKeyboard()
    .text("Approve and publish", `ap:${itemId}`)
    .row()
    .text("Edit price", `ep:${itemId}`)
    .text("Edit text", `et:${itemId}`)
    .row()
    .text("Cancel", `cx:${itemId}`);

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

export const liveKb = (itemId: string, url: string | null) => {
  const kb = new InlineKeyboard();
  if (url && url.startsWith("http")) kb.url("Open listing", url).row();
  return kb.text("Status", `ss:${itemId}`).text("End listing", `en:${itemId}`);
};
