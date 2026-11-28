import { approvalKb } from "../bot/keyboards.js";
import { money } from "../config.js";
import { callStructured } from "../llm/client.js";
import { DRAFT_SYSTEM, EDIT_TEXT_SYSTEM } from "../llm/prompts.js";
import { ListingDraft as DraftSchema, TextEdit, type ListingDraft } from "../llm/schemas.js";
import type { Item } from "../types.js";
import { deps } from "./deps.js";
import { guard, transition } from "./machine.js";

/** Trims a title to 80 chars on a word boundary. eBay rejects longer titles. */
export function fitTitle(t: string): string {
  const clean = t.replace(/\s+/g, " ").trim();
  if (clean.length <= 80) return clean;
  const cut = clean.slice(0, 80);
  const sp = cut.lastIndexOf(" ");
  return (sp > 50 ? cut.slice(0, sp) : cut).trim();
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
  const progress = await ui.progress(item.chatId, "Writing your listing…");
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
  await progress.done("📝 Draft ready. Here's the preview:");
  item = await transition(item, "AWAIT_APPROVAL");
  await sendPreview(item);
}

export function previewText(item: Item): string {
  const d = item.attributes.draft!;
  const specifics = d.item_specifics.map((s) => `${s.name}: ${s.value}`).join(" · ");
  const p = item.attributes.pricing;
  return [
    `🏷️ ${d.title}`,
    `💶 ${money(d.price)} Buy It Now   ·   your minimum ${money(item.minPrice)}`,
    p && p.compsUsed.length
      ? `(market median ${money(p.median)} from ${p.compsUsed.length} sold${item.attributes.demoSeed ? ", demo data" : ""})`
      : "(no market data)",
    `Condition: ${d.condition}   ·   Category: ${d.category_suggestion}`,
    specifics ? `Specifics: ${specifics}` : "",
    "",
    d.description,
    "",
    "Nothing is published until you tap Approve.",
  ]
    .filter((l) => l !== null)
    .join("\n")
    .slice(0, 4000);
}

export async function sendPreview(item: Item) {
  const { ui, store } = deps;
  await ui.sendAlbum(item.chatId, item.attributes.photoPaths ?? []);
  const msgId = await ui.send(item.chatId, previewText(item), approvalKb(item.id));
  await store.updateItem(item.id, { attributes: { previewMessageId: msgId } });
}

/** Edit price: must stay at or above the user's minimum. */
export async function editPrice(itemId: string, price: number): Promise<string | null> {
  const { store } = deps;
  const item = (await store.getItem(itemId))!;
  if (item.minPrice != null && price < item.minPrice) {
    return `That's below your minimum of ${money(item.minPrice)}. Send a higher price.`;
  }
  const draft = item.attributes.draft;
  const updated = await store.updateItem(itemId, {
    startPrice: price,
    currentPrice: price,
    attributes: { pending: null, ...(draft ? { draft: { ...draft, price } } : {}) },
  });
  await store.addEvent(itemId, "price_edit", { from: draft?.price ?? null, to: price });
  if (updated.state === "PRICE") {
    // No market data case: the user picked the price, continue to the draft.
    await transition(updated, "DRAFT");
    await guard(itemId, "draft", () => runDraft(itemId));
  } else {
    await sendPreview(updated);
  }
  return null;
}

/** Edit text: a short follow-up prompt that regenerates only title/description. */
export async function editText(itemId: string, instruction: string) {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  const d = item.attributes.draft!;
  const progress = await ui.progress(item.chatId, "Updating the text…");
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
  await progress.done("✏️ Updated.");
  await sendPreview(updated);
}
