import { retryKb } from "../bot/keyboards.js";
import { LlmError } from "../llm/client.js";
import type { ItemPatch } from "../store/types.js";
import type { Item, ItemState } from "../types.js";
import { deps } from "./deps.js";

/**
 * INTAKE -> CLARIFY -> PRICE -> DRAFT -> AWAIT_APPROVAL -> PUBLISHING -> LIVE -> (repricing) -> SOLD
 * Any working step can go to FAILED (with a Retry button) or CANCELLED.
 */
const ALLOWED: Record<ItemState, ItemState[]> = {
  INTAKE: ["CLARIFY"],
  CLARIFY: ["PRICE"],
  PRICE: ["DRAFT", "CLARIFY"],
  DRAFT: ["AWAIT_APPROVAL"],
  AWAIT_APPROVAL: ["PUBLISHING", "DRAFT"],
  PUBLISHING: ["LIVE", "AWAIT_APPROVAL"],
  LIVE: ["SOLD", "ENDED"],
  FAILED: ["INTAKE", "CLARIFY", "PRICE", "DRAFT", "AWAIT_APPROVAL", "PUBLISHING"],
  SOLD: [],
  // /relist puts an ended listing up again.
  ENDED: ["LIVE"],
  CANCELLED: [],
};
const ALWAYS: ItemState[] = ["FAILED", "CANCELLED"];
export const TERMINAL: ItemState[] = ["SOLD", "ENDED", "CANCELLED"];

export async function transition(item: Item, to: ItemState, patch: ItemPatch = {}, payload: Record<string, unknown> = {}) {
  const from = item.state;
  if (from !== to && !ALLOWED[from].includes(to) && !(ALWAYS.includes(to) && !TERMINAL.includes(from))) {
    throw new Error(`Invalid transition ${from} -> ${to}`);
  }
  // Any free-text input the bot was waiting for belongs to the old state.
  const attributes = from !== to ? { ...patch.attributes, pending: null } : patch.attributes;
  const updated = await deps.store.updateItem(item.id, { ...patch, ...(attributes ? { attributes } : {}), state: to });
  if (from !== to) await deps.store.addEvent(item.id, "state", { from, to, ...payload });
  return updated;
}

export type Step = "intake" | "clarify" | "price" | "draft" | "publish";

/**
 * Runs a workflow step; on error moves the item to FAILED, logs an event and
 * shows the user a clear message with a Retry button. Never retries in a loop.
 */
export async function guard(itemId: string, step: Step, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[${step}] item ${itemId}:`, e);
    const item = await deps.store.getItem(itemId);
    if (!item) return;
    await deps.store.addEvent(itemId, "error", { step, message: msg });
    if (!TERMINAL.includes(item.state)) {
      await transition(item, "FAILED", { attributes: { failedStep: step } }, { step });
    }
    const friendly = e instanceof LlmError ? msg : `Something went wrong while doing the ${step} step: ${msg}`;
    await deps.ui.send(item.chatId, friendly, retryKb(itemId)).catch(() => {});
  }
}

export const shortId = (id: string) => id.slice(0, 6);

/** Finds an item by full id or short prefix, restricted to the user's own items. */
export async function findUserItem(userId: string, idOrPrefix: string): Promise<Item | null> {
  const items = await deps.store.listItems(userId);
  return items.find((i) => i.id === idOrPrefix) ?? items.find((i) => i.id.startsWith(idOrPrefix)) ?? null;
}

/**
 * Items whose name has every word of the keyword ("macbook", "iphone 15"), newest first.
 * An item id or id prefix also works.
 */
export async function searchUserItems(userId: string, keyword: string): Promise<Item[]> {
  const items = await deps.store.listItems(userId);
  const byId = items.find((i) => i.id === keyword) ?? (keyword.length >= 4 ? items.find((i) => i.id.startsWith(keyword)) : undefined);
  if (byId) return [byId];
  const words = keyword.toLowerCase().split(/\s+/).filter(Boolean);
  const text = (i: Item) =>
    [i.attributes.draft?.title, i.attributes.intake?.product_name, i.attributes.intake?.brand, i.attributes.intake?.model, i.brand, i.model]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  return items.filter((i) => words.every((w) => text(i).includes(w)));
}

/**
 * After a restart, items caught mid-step have no running job. Put them in FAILED with a Retry
 * button. An interrupted PUBLISHING may or may not have listed, so the user is told to check eBay.
 */
export async function recoverInterrupted(items: Item[]) {
  const stepOf: Partial<Record<ItemState, Step>> = { INTAKE: "intake", PRICE: "price", DRAFT: "draft", PUBLISHING: "publish" };
  for (const item of items) {
    const step = stepOf[item.state];
    if (!step) continue;
    // PRICE waiting on the seller (price choice or minimum) is not interrupted work.
    if (item.state === "PRICE" && item.attributes.pending) continue;
    await transition(item, "FAILED", { attributes: { failedStep: step } }, { reason: "restart" });
    const extra = item.state === "PUBLISHING" ? " Publishing was interrupted: check your eBay account before retrying, it may already be listed." : "";
    await deps.ui.send(item.chatId, `I restarted while working on an item (step: ${step}).${extra}`, retryKb(item.id)).catch(() => {});
  }
}
