import { offerKb } from "../bot/keyboards.js";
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

/** /simulate_offer: a fake buyer offer plus the agent's recommendation. */
export async function simulateOffer(item: Item, amount?: number) {
  const current = item.currentPrice ?? item.startPrice ?? 0;
  const floor = item.minPrice ?? 0;
  const offer = amount ?? Math.round(current * (0.7 + Math.random() * 0.25));
  const advice = adviseOffer(offer, current, floor);
  await deps.store.addEvent(item.id, "simulated_offer", { amount: offer, recommendation: advice.action, counter: "counter" in advice ? advice.counter : null });
  const rec =
    advice.action === "accept" ? "Accept" : advice.action === "counter" ? `Counter at ${money(advice.counter)}` : "Decline";
  await deps.ui.send(
    item.chatId,
    `Simulated: a buyer offered ${money(offer)} for "${item.attributes.draft?.title ?? "your item"}" (asking ${money(current)}).\nMy recommendation: ${rec}. ${advice.reason}`,
    offerKb(item.id, offer, advice.action === "counter" ? advice.counter : null),
  );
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
