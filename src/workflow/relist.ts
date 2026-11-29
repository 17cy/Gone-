import { liveKb, relistKb } from "../bot/keyboards.js";
import { config, money } from "../config.js";
import { LoggedOutError, MarketplaceError } from "../marketplace/types.js";
import type { Item } from "../types.js";
import { deps } from "./deps.js";
import { transition } from "./machine.js";
import { firstCheckAt } from "./monitor.js";

/*
 * /relist: end the current listing and put the item up again as a new listing, same text,
 * photos and delivery, at the current price. Asked twice. The new listing only goes up once the
 * old one has ended (eBay doesn't allow the same item listed twice).
 * An item the bot marked ENDED (repricing finished, or a relist failed half way) can be relisted too;
 * its eBay listing is ended first unless the bot already ended that exact listing.
 */

const inFlight = new Set<string>();

/** First ask. */
export async function askRelist(item: Item) {
  await deps.store.updateItem(item.id, { attributes: { pending: { kind: "relist", stage: 1 } } });
  const price = money(item.currentPrice ?? item.startPrice);
  await deps.ui.send(
    item.chatId,
    item.state === "LIVE"
      ? `Relist ${item.attributes.draft?.title ?? "this item"}?\nThe current listing ends and it goes up again as a new listing at ${price}.`
      : `List ${item.attributes.draft?.title ?? "this item"} again at ${price}?`,
    relistKb(item.id, 1),
  );
}

/** First yes: ask once more. */
export async function confirmRelist(itemId: string) {
  const item = (await deps.store.getItem(itemId))!;
  if (item.attributes.pending?.kind !== "relist" || item.attributes.pending.stage !== 1) return;
  await deps.store.updateItem(itemId, { attributes: { pending: { kind: "relist", stage: 2 } } });
  await deps.ui.send(
    item.chatId,
    item.state === "LIVE"
      ? "Are you sure? Its watchers and views stay with the old listing, and this can't be undone."
      : "Are you sure?",
    relistKb(itemId, 2),
  );
}

export async function cancelRelist(itemId: string) {
  const item = (await deps.store.getItem(itemId))!;
  if (item.attributes.pending?.kind === "relist") await deps.store.updateItem(itemId, { attributes: { pending: null } });
  await deps.ui.send(item.chatId, "OK, nothing changed.");
}

/** Second yes: end the old listing (if live), then list again. */
export async function doRelist(itemId: string) {
  if (inFlight.has(itemId)) return;
  inFlight.add(itemId);
  try {
    await relistOnce(itemId);
  } finally {
    inFlight.delete(itemId);
  }
}

async function relistOnce(itemId: string) {
  const { store, ui, market } = deps;
  let item = (await store.getItem(itemId))!;
  if (item.attributes.pending?.kind !== "relist" || item.attributes.pending.stage !== 2) return;
  if (item.state !== "LIVE" && item.state !== "ENDED") return;
  const draft = item.attributes.draft;
  if (!draft) return ui.send(item.chatId, "This item has no listing text to relist.");
  item = await store.updateItem(itemId, { attributes: { pending: null } });
  const price = item.currentPrice ?? item.startPrice ?? draft.price;
  const needsEnd = Boolean(item.listingId && item.attributes.endedListingId !== item.listingId);
  const progress = await ui.progress(item.chatId, needsEnd ? "Ending the current listing on eBay..." : "Listing it again...");

  // 1. End the old listing. Stop here if that isn't confirmed: never two listings of one item.
  // An ENDED item may still be live on eBay (the repricing schedule ends without ending the
  // listing), so only skip this when we ended this exact listing ourselves.
  if (item.listingId && item.attributes.endedListingId !== item.listingId) {
    try {
      const res = await market.endListing(item.listingId);
      await store.addEvent(itemId, "ended", { listingId: item.listingId, simulated: res.simulated, reason: "relist" });
      item = await store.updateItem(itemId, { attributes: { endedListingId: item.listingId } });
      if (item.state === "LIVE") item = await transition(item, "ENDED", { nextCheckAt: null }, { reason: "relist" });
    } catch (e) {
      await store.addEvent(itemId, "error", { step: "end", message: e instanceof Error ? e.message : String(e) });
      const shot = e instanceof LoggedOutError || e instanceof MarketplaceError ? e.screenshotPath : undefined;
      if (shot) await ui.sendPhoto(item.chatId, shot, "Where it stopped").catch(() => {});
      return progress.done(
        e instanceof LoggedOutError
          ? "eBay is logged out in the automation Chrome window. Log in there yourself, then try /relist again. Your listing is unchanged."
          : `I couldn't end the current listing: ${e instanceof Error ? e.message : e}\nYour listing is unchanged.`,
      );
    }
  }

  // 2. List it again.
  await progress.update("Listing it again on eBay...");
  try {
    const res = await market.publish({
      itemId,
      draft: { ...draft, price },
      photoPaths: item.attributes.photoPaths ?? [],
      delivery: item.attributes.delivery ?? "post",
      postageCost: config.POSTAGE_COST,
    });
    const now = new Date();
    item = await transition(
      item,
      "LIVE",
      {
        listingId: res.listingId,
        listingUrl: res.url,
        currentPrice: price,
        nextCheckAt: firstCheckAt(now, item.strategy ?? "balanced").toISOString(),
        attributes: { liveAt: now.toISOString(), repriceStep: 0, clockOffsetDays: 0, simulatedListing: res.simulated, marketplace: market.name },
      },
      { listingId: res.listingId, simulated: res.simulated, relisted: true },
    );
    await store.addEvent(itemId, "relisted", { listingId: res.listingId, price, simulated: res.simulated });
    await progress.done(
      res.simulated
        ? `Relisted at ${money(price)}. This was ${market.name === "mock" ? "on the mock marketplace" : "a dry run"}, so nothing changed on eBay.`
        : `Relisted at ${money(price)}: ${res.url}`,
      liveKb(item.id, res.simulated ? null : res.url),
    );
  } catch (e) {
    await store.addEvent(itemId, "error", { step: "relist", message: e instanceof Error ? e.message : String(e) });
    const shot = e instanceof LoggedOutError || e instanceof MarketplaceError ? e.screenshotPath : undefined;
    if (shot) await ui.sendPhoto(item.chatId, shot, "Where it stopped").catch(() => {});
    await progress.done(
      `The old listing has ended, but listing it again failed: ${e instanceof Error ? e.message : e}\nSend /relist ${draft.title.split(" ").slice(0, 2).join(" ").toLowerCase()} to try again.`,
    );
  }
}
