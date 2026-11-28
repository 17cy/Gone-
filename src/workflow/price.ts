import { deps } from "./deps.js";

/** Placeholder until step 3 (Apify pricing). */
export async function runPricing(itemId: string) {
  const item = (await deps.store.getItem(itemId))!;
  await deps.ui.send(item.chatId, "Thanks! Pricing comes in the next build step.");
}
