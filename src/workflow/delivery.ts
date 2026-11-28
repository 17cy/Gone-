import { deliveryKb } from "../bot/keyboards.js";
import { config, money } from "../config.js";
import type { Delivery, Item } from "../types.js";
import { deps } from "./deps.js";
import { runDraft } from "./draft.js";
import { guard, transition } from "./machine.js";

/*
 * Delivery, asked for every item after the minimum and before the draft.
 * Postage is always Economy SDS Courier, buyer pays POSTAGE_COST. Collection needs nothing else:
 * eBay uses the item location from the seller's account.
 */

export const DELIVERY_CHOICES: { value: Delivery; button: string }[] = [
  { value: "post", button: "Post it to them" },
  { value: "both", button: "Post or collect" },
  { value: "collect", button: "Collection only" },
];

/** "Delivery: Postage only, Economy SDS Courier, buyer pays €9" for the preview. */
export function deliveryLine(delivery: Delivery | undefined, cost = config.POSTAGE_COST): string {
  const postage = `Economy SDS Courier, buyer pays ${money(cost)}`;
  switch (delivery ?? "post") {
    case "post":
      return `Delivery: Postage only, ${postage}`;
    case "both":
      return `Delivery: Postage (${postage}) or collection in person`;
    case "collect":
      return "Delivery: Collection in person only";
  }
}

export async function askDelivery(item: Item) {
  await deps.store.updateItem(item.id, { attributes: { pending: { kind: "delivery" } } });
  await deps.ui.send(
    item.chatId,
    `How should the buyer get it?\nPosting is by Economy SDS Courier (1 to 3 working days), and the buyer pays ${money(config.POSTAGE_COST)} postage.`,
    deliveryKb(item.id),
  );
}

/** The seller tapped a delivery option: save it and write the draft. */
export async function setDelivery(itemId: string, delivery: Delivery) {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  if (item.state !== "PRICE" || item.attributes.pending?.kind !== "delivery") return; // stale button
  const updated = await store.updateItem(itemId, { attributes: { delivery, pending: null } });
  await store.addEvent(itemId, "delivery", { delivery, postageCost: delivery === "collect" ? null : config.POSTAGE_COST });
  await ui.send(item.chatId, deliveryLine(delivery));
  await transition(updated, "DRAFT");
  await guard(itemId, "draft", () => runDraft(itemId));
}
