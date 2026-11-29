import { offerReplyKb } from "../bot/keyboards.js";
import { money } from "../config.js";
import type { Item } from "../types.js";
import { deps } from "./deps.js";
import { transition } from "./machine.js";

export type OfferAdvice =
  | { action: "accept"; reason: string }
  | { action: "counter"; counter: number; reason: string }
  | { action: "decline"; reason: string };

/** Rules only, no LLM: the floor is never crossed. */
export function adviseOffer(offer: number, current: number, floor: number): OfferAdvice {
  const acceptLine = Math.max(floor, current * 0.92);
  if (offer >= acceptLine) return { action: "accept", reason: `It is within 8% of your asking price and above your minimum.` };
  if (offer >= floor) {
    const counter = Math.max(floor, Math.round((offer + current) / 2));
    if (counter <= offer) return { action: "accept", reason: "Countering wouldn't gain anything." };
    return { action: "counter", counter, reason: `It is above your minimum. Meeting halfway at ${money(counter)} keeps most of the value.` };
  }
  return { action: "decline", reason: `It is below your minimum of ${money(floor)}.` };
}

export const OFFER_SIM_STEPS = 3;

/** What the mock buyer says at each step of the /simulate_offer cycle, and the suggested reply. */
export function offerScenario(step: number, current: number, floor: number) {
  switch (step % OFFER_SIM_STEPS) {
    case 0:
      return {
        buyer: "Hi, is it still available?",
        reply: "Yes, it's still available! Let me know if you have any questions.",
        amount: null,
      };
    case 1: {
      const offer = Math.round(current * 0.5);
      const lowest = Math.max(floor, Math.round(current * 0.95));
      return {
        buyer: `Would you take ${money(offer)}?`,
        reply: `Sorry, that's a bit too low. The lowest I can do is ${money(lowest)}.`,
        amount: offer,
      };
    }
    default: {
      // Halfway between the minimum and the asking price: above the floor, below the price.
      const offer = floor > 0 && floor < current ? Math.round((floor + current) / 2) : Math.round(current * 0.97);
      return {
        buyer: `Could you do ${money(offer)}?`,
        reply: `Deal! ${money(offer)} works for me.`,
        amount: offer,
      };
    }
  }
}

/**
 * /simulate_offer: one step of a 3-step mock buyer chat, then it loops.
 * 1st "is it available?", 2nd a 50% lowball, 3rd an offer between the minimum and the price.
 * Each shows a suggested reply with Send / Edit text.
 */
export async function simulateOffer(item: Item) {
  const current = item.currentPrice ?? item.startPrice ?? 0;
  const floor = item.minPrice ?? 0;
  const step = (item.attributes.offerSimStep ?? 0) % OFFER_SIM_STEPS;
  const s = offerScenario(step, current, floor);
  await deps.store.updateItem(item.id, {
    attributes: { offerSimStep: (step + 1) % OFFER_SIM_STEPS, pending: { kind: "offer_reply", reply: s.reply, step } },
  });
  await deps.store.addEvent(item.id, "simulated_offer", { step: step + 1, amount: s.amount, suggestion: s.reply });
  await deps.ui.send(
    item.chatId,
    `Simulated buyer (${step + 1}/${OFFER_SIM_STEPS}) about "${item.attributes.draft?.title ?? "your item"}" (asking ${money(current)}):\n"${s.buyer}"\n\nSuggested reply:\n"${s.reply}"`,
    offerReplyKb(item.id),
  );
}

/** Send: the suggested reply (or the seller's own text) goes to the mock buyer. */
export async function sendOfferReply(itemId: string, text?: string) {
  const item = await deps.store.getItem(itemId);
  const pending = item?.attributes.pending;
  if (!item || pending?.kind !== "offer_reply") return; // stale button
  const reply = text ?? pending.reply;
  await deps.store.updateItem(item.id, { attributes: { pending: null } });
  await deps.store.addEvent(item.id, "simulated_offer_response", { step: pending.step + 1, reply, edited: text != null, simulated: true });
  await deps.ui.send(item.chatId, `Simulated: sent to the buyer:\n"${reply}"\n\n/simulate_offer for the next buyer message.`);
}

/** Edit text: wait for the seller to type their own reply. */
export async function editOfferReply(itemId: string) {
  const item = await deps.store.getItem(itemId);
  const pending = item?.attributes.pending;
  if (!item || pending?.kind !== "offer_reply") return;
  await deps.store.updateItem(item.id, { attributes: { pending: { ...pending, editing: true } } });
  await deps.ui.send(item.chatId, "Type your reply to the buyer and I'll send it.");
}

export async function respondToOffer(item: Item, action: "accept" | "counter" | "decline", amount: number) {
  if (item.state !== "LIVE") {
    await deps.ui.send(item.chatId, `The item is ${item.state}; the offer is no longer open.`);
    return;
  }
  if (action !== "decline" && amount < (item.minPrice ?? 0)) {
    await deps.ui.send(item.chatId, `${money(amount)} is below your minimum, so I won't do that.`);
    return;
  }
  await deps.store.addEvent(item.id, "simulated_offer_response", { action, amount, simulated: true });
  if (action === "accept") {
    await transition(item, "SOLD", { currentPrice: amount, nextCheckAt: null }, { simulated: true });
    await deps.ui.send(item.chatId, `Simulated: offer accepted, sold for ${money(amount)}. Repricing stopped.`);
  } else if (action === "counter") {
    await deps.ui.send(item.chatId, `Simulated: counter-offer of ${money(amount)} sent to the buyer.`);
  } else {
    await deps.ui.send(item.chatId, `Simulated: offer declined. The price stays at ${money(item.currentPrice)}.`);
  }
}
