import { unlistKb } from "../bot/keyboards.js";
import { money } from "../config.js";
import { LoggedOutError, MarketplaceError } from "../marketplace/types.js";
import type { Item } from "../types.js";
import { deps } from "./deps.js";
import { transition } from "./machine.js";
import { listingMarketFor } from "./market.js";

/*
 * /unlist: take a listing down on eBay, after two yeses. The item ends and repricing stops.
 * An item the bot already marked ENDED (repricing finished) may still be live on eBay, so it can be
 * unlisted too; the bot only skips eBay when it ended that exact listing itself.
 */

const inFlight = new Set<string>();

const title = (item: Item) => item.attributes.draft?.title ?? "this item";

/** Still up on eBay (or the mock): live, or ended by the schedule without ending the listing. */
export function canUnlist(item: Item): boolean {
  if (!item.listingId || item.attributes.endedListingId === item.listingId) return false;
  return item.state === "LIVE" || (item.state === "ENDED" && !item.attributes.simulatedListing);
}

/** First ask. */
export async function askUnlist(item: Item) {
  await deps.store.updateItem(item.id, { attributes: { pending: { kind: "unlist", stage: 1 } } });
  await deps.ui.send(
    item.chatId,
    `Unlist ${title(item)}?\nIt comes off eBay${item.state === "LIVE" ? ` (listed at ${money(item.currentPrice ?? item.startPrice)})` : ""} and I stop repricing it.`,
    unlistKb(item.id, 1),
  );
}

/** First yes: ask once more. */
export async function confirmUnlist(itemId: string) {
  const item = (await deps.store.getItem(itemId))!;
  if (item.attributes.pending?.kind !== "unlist" || item.attributes.pending.stage !== 1) return;
  await deps.store.updateItem(itemId, { attributes: { pending: { kind: "unlist", stage: 2 } } });
  await deps.ui.send(item.chatId, "Are you sure? Buyers can't buy it after this, and this can't be undone.", unlistKb(itemId, 2));
}

export async function cancelUnlist(itemId: string) {
  const item = (await deps.store.getItem(itemId))!;
  if (item.attributes.pending?.kind === "unlist") await deps.store.updateItem(itemId, { attributes: { pending: null } });
  await deps.ui.send(item.chatId, "OK, it stays listed.");
}

/** Second yes: end the listing on eBay, then mark the item ended. */
export async function doUnlist(itemId: string) {
  if (inFlight.has(itemId)) return;
  inFlight.add(itemId);
  try {
    await unlistOnce(itemId);
  } finally {
    inFlight.delete(itemId);
  }
}

async function unlistOnce(itemId: string) {
  const { store, ui } = deps;
  let item = (await store.getItem(itemId))!;
  if (item.attributes.pending?.kind !== "unlist" || item.attributes.pending.stage !== 2) return;
  item = await store.updateItem(itemId, { attributes: { pending: null } });
  if (!canUnlist(item)) return ui.send(item.chatId, "It isn't listed any more.");
  const progress = await ui.progress(item.chatId, "Taking it off eBay...");
  try {
    const res = await (await listingMarketFor(item)).endListing(item.listingId!);
    await store.addEvent(itemId, "ended", { listingId: item.listingId, simulated: res.simulated, reason: "unlist" });
    item = await store.updateItem(itemId, { nextCheckAt: null, attributes: { endedListingId: item.listingId! } });
    if (item.state === "LIVE") item = await transition(item, "ENDED", { nextCheckAt: null }, { reason: "unlist" });
    await progress.done(
      res.simulated
        ? `Unlisted ${title(item)}. It was a test listing, so nothing changed on eBay.`
        : `Unlisted ${title(item)}. It's off eBay and I've stopped repricing it.`,
    );
  } catch (e) {
    await store.addEvent(itemId, "error", { step: "unlist", message: e instanceof Error ? e.message : String(e) });
    const shot = e instanceof LoggedOutError || e instanceof MarketplaceError ? e.screenshotPath : undefined;
    if (shot) await ui.sendPhoto(item.chatId, shot, "Where it stopped").catch(() => {});
    await progress.done(
      e instanceof LoggedOutError
        ? "eBay is logged out in the automation Chrome window. Log in there yourself, then try /unlist again. It's still listed."
        : `I couldn't take it off eBay: ${e instanceof Error ? e.message : e}\nIt's still listed. You can also end it in My eBay.`,
    );
  }
}
