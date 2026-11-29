import { liveKb, publishFailedKb } from "../bot/keyboards.js";
import { config, money } from "../config.js";
import { getMockMarketplace } from "../marketplace/index.js";
import {
  LoggedOutError,
  MarketplaceError,
  UnsupportedCategoryError,
  type MarketplaceClient,
} from "../marketplace/types.js";
import type { Item } from "../types.js";
import { deps } from "./deps.js";
import { transition } from "./machine.js";
import { isOwnerItem } from "./market.js";
import { firstCheckAt } from "./monitor.js";

const inFlight = new Set<string>();

/**
 * Only called from the "Approve & publish" callback of the owning user.
 * `useMock` is the user's explicit choice after a browser failure. Only OWNER_USER_ID's items
 * reach the real marketplace; everyone else publishes to the mock one (demo mode).
 */
export async function approveAndPublish(snapshot: Item, opts: { useMock?: boolean } = {}) {
  if (inFlight.has(snapshot.id)) return; // double tap
  inFlight.add(snapshot.id);
  try {
    await publishOnce(snapshot.id, opts);
  } finally {
    inFlight.delete(snapshot.id);
  }
}

async function publishOnce(itemId: string, opts: { useMock?: boolean }) {
  const { store, ui } = deps;
  let item = (await store.getItem(itemId))!; // fresh state, not the callback's snapshot
  if (item.state !== "AWAIT_APPROVAL") {
    await ui.send(item.chatId, `Can't publish: the item is ${item.state}.`);
    return;
  }
  const draft = item.attributes.draft;
  if (!draft) throw new Error("No draft to publish");
  if (item.minPrice != null && draft.price < item.minPrice) {
    await ui.send(item.chatId, `The price ${money(draft.price)} is below your minimum ${money(item.minPrice)}. Edit the price first.`);
    return;
  }

  const demo = !opts.useMock && !(await isOwnerItem(item)); // not the owner: always the mock marketplace
  const market: MarketplaceClient = opts.useMock || demo ? getMockMarketplace() : deps.market;
  await store.addEvent(item.id, "approved", { marketplace: market.name, dryRun: config.DRY_RUN });
  item = await transition(item, "PUBLISHING");
  const progress = await ui.progress(
    item.chatId,
    demo ? "Publishing (demo mode)..." : market.name === "mock" ? "Publishing to the mock marketplace..." : `Filling in the eBay form in Chrome${config.DRY_RUN ? " (dry run, I stop before listing)" : ""}...`,
  );

  try {
    const res = await market.publish({
      itemId: item.id,
      draft,
      photoPaths: item.attributes.photoPaths ?? [],
      delivery: item.attributes.delivery ?? "post",
      postageCost: config.POSTAGE_COST,
      knownFacts: [
        ...(item.attributes.intake?.key_specs ?? []),
        ...(item.brand ? [{ name: "Brand", value: item.brand }] : []),
        ...(item.model ? [{ name: "Model", value: item.model }] : []),
      ],
    });
    const now = new Date();
    item = await transition(
      item,
      "LIVE",
      {
        listingId: res.listingId,
        listingUrl: res.url,
        currentPrice: draft.price,
        nextCheckAt: firstCheckAt(now, item.strategy ?? "balanced").toISOString(),
        attributes: { liveAt: now.toISOString(), repriceStep: 0, clockOffsetDays: 0, simulatedListing: res.simulated, marketplace: market.name },
      },
      { listingId: res.listingId, simulated: res.simulated },
    );
    if (res.screenshotPath) await ui.sendPhoto(item.chatId, res.screenshotPath, "eBay review page (dry run, not listed)").catch(() => {});
    if (!res.simulated) {
      // A real listing: a short celebration, then the link on its own message with the buttons.
      // It is already live, so a Telegram hiccup here must not reach the "publish failed" handler.
      await progress.done("Published! 🎉").catch(() => {});
      await ui
        .send(
          item.chatId,
          `${res.url}\nPrice ${money(draft.price)}, minimum ${money(item.minPrice)}. I check it on a schedule and lower the price if it does not sell, never below your minimum.`,
          liveKb(item.id, res.url),
        )
        .catch((e) => console.error("[bot] couldn't send the listing link:", e instanceof Error ? e.message : e));
      return;
    }
    const head = res.simulated
      ? demo
        ? `Published in demo mode. This is a practice listing, nothing is on eBay.`
        : market.name === "mock"
        ? `Published to the mock marketplace. This is simulated, not on eBay.`
        : `Dry run done. I filled the eBay form and stopped before listing. Nothing is on eBay.`
      : `Live on eBay: ${res.url}`;
    await progress.done(
      `${head}\nPrice ${money(draft.price)}, minimum ${money(item.minPrice)}. I check it on a schedule and lower the price if it does not sell, never below your minimum.${res.simulated ? "\nRepricing for this item is simulated." : ""}`,
      liveKb(item.id, res.simulated ? null : res.url),
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await store.addEvent(item.id, "error", { step: "publish", message: msg });
    item = await transition(item, "AWAIT_APPROVAL", {}, { reason: "publish_failed" });
    const shot = e instanceof LoggedOutError || e instanceof MarketplaceError ? e.screenshotPath : undefined;
    if (shot) await ui.sendPhoto(item.chatId, shot, "Where it stopped").catch(() => {});
    const text =
      e instanceof LoggedOutError
        ? "eBay is logged out in the automation Chrome window. Log in there yourself, then tap Retry eBay. Nothing was published."
        : e instanceof UnsupportedCategoryError
          ? msg
          : `Publishing failed: ${msg}\nNothing was listed. Retry, or publish to the mock marketplace for the demo.`;
    await progress.done(text, publishFailedKb(item.id));
  }
}
