import path from "node:path";
import { tooSmallForEbay } from "../imageSize.js";
import { callStructured, imageBlocks } from "../llm/client.js";
import { INTAKE_SYSTEM } from "../llm/prompts.js";
import { IntakeResult } from "../llm/schemas.js";
import { startClarify } from "./clarify.js";
import { deps } from "./deps.js";
import { guard, transition } from "./machine.js";

/** New photo batch from Telegram: create the item, store photos, run vision. */
export async function startItem(chatId: number, telegramUserId: number, fileIds: string[], note?: string) {
  const { store, ui } = deps;
  const user = await store.getOrCreateUser(telegramUserId);
  const item = await store.createItem({ userId: user.id, chatId, attributes: { sellerNote: note ?? null } });
  await store.addEvent(item.id, "created", { photos: fileIds.length });

  await guard(item.id, "intake", async () => {
    const progress = await ui.progress(chatId, `Got ${fileIds.length} photo(s). Looking at them...`);
    const photoPaths: string[] = [];
    const photoUrls: string[] = [];
    let tooSmall = 0;
    for (const [i, fid] of fileIds.entries()) {
      const dest = path.join("data", "photos", item.id, `${i}.jpg`);
      const buf = await ui.download(fid, dest);
      // eBay refuses small photos at the very end, so leave them out now.
      if (tooSmallForEbay(buf)) {
        tooSmall++;
        continue;
      }
      photoPaths.push(dest);
      const url = await store.uploadPhoto(item.id, photoPaths.length - 1, buf);
      if (url) photoUrls.push(url);
    }
    if (!photoPaths.length) {
      await store.addEvent(item.id, "photos_too_small", { photos: fileIds.length });
      await progress.done(`${fileIds.length === 1 ? "This photo is" : "These photos are"} too small for eBay. Please send bigger ones.`);
      await transition(item, "CANCELLED");
      return;
    }
    if (tooSmall) {
      await store.addEvent(item.id, "photos_too_small", { photos: tooSmall });
      await ui.send(chatId, `${tooSmall === 1 ? "1 photo was" : `${tooSmall} photos were`} too small for eBay, so I left ${tooSmall === 1 ? "it" : "them"} out.`);
    }
    await store.updateItem(item.id, { photoUrls, attributes: { photoPaths } });
    await runIntake(item.id, progress);
  });
}

export async function runIntake(itemId: string, progress?: { done(t: string): Promise<void> }) {
  const { store, ui } = deps;
  let item = (await store.getItem(itemId))!;
  const photoPaths = item.attributes.photoPaths ?? [];
  if (!photoPaths.length) throw new Error("No photos stored for this item");
  const note = typeof item.attributes.sellerNote === "string" ? item.attributes.sellerNote : null;

  const intake = await callStructured({
    label: "intake",
    schema: IntakeResult,
    system: INTAKE_SYSTEM,
    effort: "medium",
    content: [
      ...imageBlocks(photoPaths),
      { type: "text", text: note ? `Seller's note: ${note}` : "Identify this item." },
    ],
  });

  item = await store.updateItem(itemId, {
    brand: intake.brand,
    model: intake.model,
    category: intake.category,
    condition: intake.condition,
    attributes: { intake },
  });
  await store.addEvent(itemId, "intake", { intake });

  const text = intakeSummary(intake);
  if (progress) await progress.done(text);
  else await ui.send(item.chatId, text);

  item = await transition(item, "CLARIFY");
  await guard(itemId, "clarify", () => startClarify(itemId));
}

export function intakeSummary(i: IntakeResult): string {
  const unsure = (Object.entries(i.confidence) as [string, number][])
    .filter(([, v]) => v < 0.6)
    .map(([k]) => k);
  const lines = [
    `I think this is: ${i.product_name}${i.category ? ` (${i.category})` : ""}`,
    `Condition from photos: ${i.condition}`,
  ];
  if (i.defects.length) lines.push(`Defects I can see: ${i.defects.join(", ")}`);
  if (i.accessories.length) lines.push(`Included in photos: ${i.accessories.join(", ")}`);
  if (i.key_specs.length) lines.push(`Specs: ${i.key_specs.map((s) => `${s.name} ${s.value}`).join(", ")}`);
  if (unsure.length) lines.push(`Not sure about: ${unsure.join(", ")}`);
  return lines.join("\n");
}
