import { approvalKb } from "../bot/keyboards.js";
import { money } from "../config.js";
import { callStructured } from "../llm/client.js";
import { DRAFT_SYSTEM, EDIT_TEXT_SYSTEM } from "../llm/prompts.js";
import { ListingDraft as DraftSchema, TextEdit, type ListingDraft } from "../llm/schemas.js";
import type { Item } from "../types.js";
import { deliveryLine } from "./delivery.js";
import { deps } from "./deps.js";
import { transition } from "./machine.js";
import { isOwnerItem } from "./market.js";
import { confirmListPrice } from "./price.js";
import { minFromPct } from "../pricing/limits.js";

/** Trims a title to 80 chars on a word boundary. eBay rejects longer titles. */
export function fitTitle(t: string): string {
  const tidy = (s: string) => s.trim().replace(/[\s,;:\-–|/&+]+$/, "").trim();
  const clean = tidy(t.replace(/\s+/g, " "));
  if (clean.length <= 80) return clean;
  const cut = clean.slice(0, 80);
  const sp = cut.lastIndexOf(" ");
  return tidy(sp > 50 ? cut.slice(0, sp) : cut);
}

export function draftInput(item: Item): string {
  const a = item.attributes;
  const q = a.questions ?? [];
  const answers = q.map((x) => `- ${x.text} → ${a.answers?.[x.id] ?? "(not answered)"}`).join("\n");
  return [
    `Recognised from photos:\n${JSON.stringify(a.intake, null, 1)}`,
    `Seller's answers:\n${answers || "(none)"}`,
    `Seller's note: ${a.sellerNote ?? "(none)"}`,
    `Marketplace: ${item.attributes.pricing ? `eBay, currency ${a.pricing!.currency}` : "eBay"}. Format: Buy It Now.`,
  ].join("\n\n");
}

/** DRAFT: one Claude call writes the listing; code sets the price. Then AWAIT_APPROVAL. */
export async function runDraft(itemId: string) {
  const { store, ui } = deps;
  let item = (await store.getItem(itemId))!;
  const progress = await ui.progress(item.chatId, "Writing your listing...");
  const out = await callStructured({
    label: "draft",
    schema: DraftSchema,
    system: DRAFT_SYSTEM,
    effort: "low",
    content: draftInput(item),
  });
  const draft: ListingDraft = { ...out, title: fitTitle(out.title), price: item.startPrice ?? 0, format: "FIXED_PRICE" };
  item = await store.updateItem(itemId, { attributes: { draft } });
  await store.addEvent(itemId, "draft", { title: draft.title, price: draft.price });
  await progress.done("Draft ready.");
  item = await transition(item, "AWAIT_APPROVAL");
  await sendPreview(item);
}

export function previewText(item: Item, demo = false): string {
  const d = item.attributes.draft!;
  const specifics = d.item_specifics.map((s) => `${s.name}: ${s.value}`).join(" · ");
  const p = item.attributes.pricing;
  return [
    d.title,
    `Price: ${money(d.price)}, Buy It Now`,
    `Your minimum: ${money(item.minPrice)}${item.attributes.minPct ? ` (${item.attributes.minPct}%)` : ""}`,
    p && p.compsUsed.length
      ? `Market median: ${money(p.median == null ? null : Math.round(p.median))} from ${p.compsUsed.length} sold${item.attributes.demoSeed ? " (demo data)" : ""}`
      : "No market data",
    `Condition: ${d.condition}`,
    deliveryLine(item.attributes.delivery),
    `Category: ${d.category_suggestion.replace(/\.$/, "")}`,
    specifics ? `Specifics: ${specifics}` : "",
    `${DIVIDER}DESCRIPTION\n`,
    d.description,
    DIVIDER,
    demo
      ? "Ready to publish (demo mode). Approving puts it on a practice marketplace, not on eBay."
      : "Nothing is published until you tap Approve.",
  ]
    .filter((l) => l !== null)
    .join("\n")
    .slice(0, 4000);
}

/** Sets the eBay description apart from the listing details in the Telegram preview. */
const DIVIDER = "\n──────────────\n";

export async function sendPreview(item: Item) {
  const { ui, store } = deps;
  await ui.sendAlbum(item.chatId, item.attributes.photoPaths ?? []);
  const demo = !(await isOwnerItem(item)); // only the owner's items go to real eBay
  const msgId = await ui.send(item.chatId, previewText(item, demo), approvalKb(item.id));
  await store.updateItem(item.id, { attributes: { previewMessageId: msgId } });
}

/** Edit price (approval step): at or above the minimum, and within the market cap. */
export async function editPrice(itemId: string, price: number): Promise<string | null> {
  const { store } = deps;
  const item = (await store.getItem(itemId))!;
  if (item.state !== "AWAIT_APPROVAL") return null;
  const pct = item.attributes.minPct ?? null;
  const err = await confirmListPrice(item, price, pct ? null : (item.minPrice ?? 0));
  if (err) return pct || !item.minPrice || price >= item.minPrice ? err : `${err} Or tap Edit minimum to lower it.`;
  const draft = item.attributes.draft;
  const minPrice = pct ? minFromPct(price, pct) : item.minPrice;
  const updated = await store.updateItem(itemId, {
    startPrice: price,
    currentPrice: price,
    minPrice,
    attributes: { pending: null, ...(draft ? { draft: { ...draft, price } } : {}) },
  });
  await store.addEvent(itemId, "price_edit", { from: draft?.price ?? null, to: price, minPrice });
  await sendPreview(updated);
  return null;
}

/** Edit text: a short follow-up prompt that regenerates only title/description. */
export async function editText(itemId: string, instruction: string) {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  const d = item.attributes.draft!;
  const progress = await ui.progress(item.chatId, "Updating the text...");
  const out = await callStructured({
    label: "edit_text",
    schema: TextEdit,
    system: EDIT_TEXT_SYSTEM,
    effort: "low",
    content: `Current title: ${d.title}\n\nCurrent description:\n${d.description}\n\nSeller's instruction: ${instruction}`,
  });
  const draft = { ...d, title: fitTitle(out.title), description: out.description };
  const updated = await store.updateItem(itemId, { attributes: { draft, pending: null } });
  await store.addEvent(itemId, "text_edit", { instruction, title: draft.title });
  await progress.done("Text updated.");
  await sendPreview(updated);
}
