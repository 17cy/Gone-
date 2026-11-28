import { deps } from "./deps.js";

/** Placeholder until step 4. */
export async function runDraft(itemId: string) {
  const item = (await deps.store.getItem(itemId))!;
  await deps.ui.send(item.chatId, "Drafting comes in the next build step.");
}
