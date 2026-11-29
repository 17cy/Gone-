import type { Bot, Context } from "grammy";
import { money } from "../config.js";
import type { Item } from "../types.js";
import { deps } from "../workflow/deps.js";
import { findUserItem, searchUserItems } from "../workflow/machine.js";
import { daysListed } from "../workflow/monitor.js";
import { editOfferReply, respondToOffer, sendOfferReply, simulateOffer } from "../workflow/offers.js";
import { askUnlist, cancelUnlist, canUnlist, confirmUnlist, doUnlist } from "../workflow/unlist.js";
import { applyReprice, askReprice } from "../workflow/reprice.js";

const bg = (fn: () => Promise<unknown>) => void fn().catch((e) => console.error("[demo]", e));

/** Picks the item named by id/prefix, or the user's most recent LIVE item. */
async function liveItem(ctx: Context, idArg?: string): Promise<Item | null> {
  const user = await deps.store.getOrCreateUser(ctx.from!.id);
  const item = idArg
    ? await findUserItem(user.id, idArg)
    : (await deps.store.listItems(user.id)).find((i) => i.state === "LIVE") ?? null;
  if (!item || item.state !== "LIVE") {
    await ctx.reply("No live item found. Publish one first.");
    return null;
  }
  return item;
}

async function owned(ctx: Context, itemId: string): Promise<Item | null> {
  const item = await deps.store.getItem(itemId);
  const user = await deps.store.getOrCreateUser(ctx.from!.id);
  if (!item || item.userId !== user.id) {
    await ctx.answerCallbackQuery({ text: "Not your item." });
    return null;
  }
  await ctx.answerCallbackQuery();
  return item;
}

export function registerDemoCommands(bot: Bot) {
  // /reprice [keyword]: change a live listing's price by hand.
  bot.command("reprice", async (ctx) => {
    const user = await deps.store.getOrCreateUser(ctx.from!.id);
    const arg = ctx.match.trim();
    const pool = arg ? await searchUserItems(user.id, arg) : await deps.store.listItems(user.id);
    const live = pool.filter((i) => i.state === "LIVE");
    if (!live.length) {
      return ctx.reply(
        arg && pool.length
          ? `"${arg}" isn't listed right now, so its price can't be changed.`
          : arg
            ? `Nothing matches "${arg}". /items shows your items.`
            : "You have no listed items. /items shows your items.",
      );
    }
    if (live.length > 1)
      await ctx.reply(`${live.length} listed items match${arg ? ` "${arg}"` : ""}. This is the newest; add a word to pick another, e.g. /reprice ${arg || "macbook"} 256gb.`);
    bg(() => askReprice(live[0]));
  });

  bot.callbackQuery(/^rv:([\w-]+):(\d+(?:\.\d+)?)$/, async (ctx) => {
    const item = await owned(ctx, ctx.match[1]);
    if (!item) return;
    if (item.attributes.pending?.kind !== "reprice") return;
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg(async () => {
      const err = await applyReprice(item.id, Number(ctx.match[2]));
      if (err) await ctx.reply(err);
    });
  });

  // "Yes, change to €X" after a price below the minimum or far above the market.
  bot.callbackQuery(/^rc:([\w-]+):(\d+(?:\.\d+)?)$/, async (ctx) => {
    const item = await owned(ctx, ctx.match[1]);
    if (!item) return;
    const pending = item.attributes.pending;
    if (pending?.kind !== "reprice" || pending.confirm !== Number(ctx.match[2])) return; // stale button
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg(async () => {
      const err = await applyReprice(item.id, Number(ctx.match[2]), true);
      if (err) await ctx.reply(err);
    });
  });

  bot.callbackQuery(/^rk:([\w-]+)$/, async (ctx) => {
    const item = await owned(ctx, ctx.match[1]);
    if (!item) return;
    if (item.attributes.pending?.kind === "reprice") await deps.store.updateItem(item.id, { attributes: { pending: null } });
    await ctx.editMessageReplyMarkup().catch(() => {});
    await ctx.reply(`Price stays at ${money(item.currentPrice ?? item.startPrice)}.`);
  });

  // /unlist [keyword]: take a listing off eBay, after two yeses.
  bot.command("unlist", async (ctx) => {
    const user = await deps.store.getOrCreateUser(ctx.from!.id);
    const arg = ctx.match.trim();
    const pool = arg ? await searchUserItems(user.id, arg) : await deps.store.listItems(user.id);
    const up = pool.filter(canUnlist);
    if (!up.length) {
      return ctx.reply(
        arg && pool.length
          ? `"${arg}" isn't listed right now, so there's nothing to unlist.`
          : arg
            ? `Nothing matches "${arg}". /items shows your items.`
            : "You have no listed items. /items shows your items.",
      );
    }
    if (up.length > 1)
      await ctx.reply(`${up.length} listed items match${arg ? ` "${arg}"` : ""}. This is the newest; add a word to pick another, e.g. /unlist ${arg || "macbook"} 256gb.`);
    bg(() => askUnlist(up[0]));
  });

  bot.callbackQuery(/^ul:([\w-]+):([12])$/, async (ctx) => {
    const item = await owned(ctx, ctx.match[1]);
    if (!item) return;
    const pending = item.attributes.pending;
    const stage = Number(ctx.match[2]);
    if (pending?.kind !== "unlist" || pending.stage !== stage) return; // stale button
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg(() => (stage === 1 ? confirmUnlist(item.id) : doUnlist(item.id)));
  });

  bot.callbackQuery(/^ux:([\w-]+)$/, async (ctx) => {
    const item = await owned(ctx, ctx.match[1]);
    if (!item) return;
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg(() => cancelUnlist(item.id));
  });

  // /simulate_offer [itemId]: 1st "is it available?", 2nd a lowball, 3rd a fair offer, then loops.
  bot.command("simulate_offer", async (ctx) => {
    const idArg = ctx.match.trim().split(/\s+/).filter(Boolean)[0];
    const item = await liveItem(ctx, idArg);
    if (!item) return;
    bg(() => simulateOffer(item));
  });

  bot.callbackQuery(/^o([se]):([\w-]+)$/, async (ctx) => {
    const item = await owned(ctx, ctx.match[2]);
    if (!item) return;
    if (item.attributes.pending?.kind !== "offer_reply") return; // stale button
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg(() => (ctx.match[1] === "s" ? sendOfferReply(item.id) : editOfferReply(item.id)));
  });

  bot.callbackQuery(/^o([acd]):([\w-]+):(\d+(?:\.\d+)?)$/, async (ctx) => {
    const [, act, itemId, amt] = ctx.match;
    const item = await owned(ctx, itemId);
    if (!item) return;
    await ctx.editMessageReplyMarkup().catch(() => {});
    const action = act === "a" ? "accept" : act === "c" ? "counter" : "decline";
    bg(() => respondToOffer(item, action, Number(amt)));
  });

  bot.callbackQuery(/^ss:([\w-]+)$/, async (ctx) => {
    const item = await owned(ctx, ctx.match[1]);
    if (!item) return;
    await ctx.reply(
      `${item.attributes.draft?.title ?? "Item"}\n${item.state} · ${money(item.currentPrice)} (minimum ${money(item.minPrice)}) · listed ${daysListed(item)} day(s)${item.attributes.simulatedListing ? " · simulated listing" : ""}\n/status shows the full timeline.`,
    );
  });

  bot.callbackQuery(/^en:([\w-]+)$/, async (ctx) => {
    // Same as /unlist: two yeses, then the listing comes off eBay and repricing stops.
    const item = await owned(ctx, ctx.match[1]);
    if (!item) return;
    if (!canUnlist(item)) return void (await ctx.reply("It isn't listed any more."));
    await askUnlist(item);
  });
}
