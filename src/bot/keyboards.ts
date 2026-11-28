import { InlineKeyboard } from "grammy";
import type { ClarifyQuestion } from "../llm/schemas.js";

/*
 * Callback data (max 64 bytes): "<action>:<itemId>[:args]".
 * Options are referenced by index, never by text.
 */

export const questionKb = (itemId: string, qi: number, q: ClarifyQuestion) => {
  const kb = new InlineKeyboard();
  q.options.slice(0, 4).forEach((o, oi) => kb.text(o.slice(0, 40), `q:${itemId}:${qi}:${oi}`).row());
  return kb.text("✏️ Type my own answer", `q:${itemId}:${qi}:x`);
};

export const strategyKb = (itemId: string) =>
  new InlineKeyboard()
    .text("⚡ Quick sale", `st:${itemId}:quick`)
    .text("⚖️ Balanced", `st:${itemId}:balanced`)
    .text("💰 Max price", `st:${itemId}:max`);

export const approvalKb = (itemId: string) =>
  new InlineKeyboard()
    .text("✅ Approve & publish", `ap:${itemId}`)
    .row()
    .text("✏️ Edit price", `ep:${itemId}`)
    .text("✏️ Edit text", `et:${itemId}`)
    .row()
    .text("❌ Cancel", `cx:${itemId}`);

export const retryKb = (itemId: string) =>
  new InlineKeyboard().text("🔁 Retry", `rt:${itemId}`).text("❌ Cancel", `cx:${itemId}`);

export const publishFailedKb = (itemId: string) =>
  new InlineKeyboard()
    .text("🔁 Retry eBay", `ap:${itemId}`)
    .row()
    .text("🧪 Publish to mock (simulated)", `pm:${itemId}`)
    .row()
    .text("❌ Cancel", `cx:${itemId}`);

export const offerKb = (itemId: string, amount: number, counter: number | null) => {
  const kb = new InlineKeyboard().text("🤝 Accept", `oa:${itemId}:${amount}`);
  if (counter != null) kb.text(`↩️ Counter ${counter}`, `oc:${itemId}:${counter}`);
  return kb.text("❌ Decline", `od:${itemId}:${amount}`);
};

export const liveKb = (itemId: string, url: string | null) => {
  const kb = new InlineKeyboard();
  if (url && url.startsWith("http")) kb.url("Open listing", url).row();
  return kb.text("📈 Status", `ss:${itemId}`).text("🛑 End listing", `en:${itemId}`);
};
