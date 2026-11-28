import type { Bot, Context } from "grammy";
import { money } from "../config.js";
import type { Item } from "../types.js";
import { deps } from "../workflow/deps.js";
import { findUserItem, transition } from "../workflow/machine.js";
import { daysListed, fastForward, runDueChecks } from "../workflow/monitor.js";
import { respondToOffer, simulateOffer } from "../workflow/offers.js";

const bg = (fn: () => Promise<unknown>) => void fn().catch((e) => console.error("[demo]", e));

/** Picks the item named by id/prefix, or the user's most recent LIVE item. */
async function liveItem(ctx: Context, idArg?: string): Promise<Item | null> {
  const user = await deps.store.getOrCreateUser(ctx.from!.id);
  const item = idArg
    ? await findUserItem(user.id, idArg)
    : (await deps.store.listItems(user.id)).find((i) => i.state === "LIVE") ?? null;
  if (!item || item.state !== "LIVE") {
    await ctx.reply("No live item found. Publish one first (or pass an id from /items).");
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
  // /fastforward <days> [itemId]
  bot.command("fastforward", async (ctx) => {
    const [daysArg, idArg] = ctx.match.trim().split(/\s+/);
    const days = Number(daysArg);
    if (!Number.isFinite(days) || days <= 0 || days > 60) return ctx.reply("Usage: /fastforward <days> [item id], e.g. /fastforward 7");
    const item = await liveItem(ctx, idArg);
    if (!item) return;
    await fastForward(item, days);
    const updated = (await deps.store.getItem(item.id))!;
    await ctx.reply(`⏩ (simulated) Moved this item's clock forward ${days} day(s). It has now been listed for ${daysListed(updated)} day(s). Running due checks…`);
    bg(async () => {
      const n = await runDueChecks();
      if (n === 0) {
        const after = (await deps.store.getItem(item.id))!;
        await ctx.reply(`Nothing due yet. Next check on day ${Math.round((Date.parse(after.nextCheckAt ?? "") - Date.parse(after.attributes.liveAt!)) / 86400_000 + (after.attributes.clockOffsetDays ?? 0))}.`);
      }
    });
  });

  // /simulate_offer [amount] [itemId]
  bot.command("simulate_offer", async (ctx) => {
    const [a, b] = ctx.match.trim().split(/\s+/).filter(Boolean);
    const amount = a && /^\d+(\.\d+)?$/.test(a) ? Number(a) : undefined;
    const idArg = amount === undefined ? a : b;
    const item = await liveItem(ctx, idArg);
    if (!item) return;
    bg(() => simulateOffer(item, amount));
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
      `${item.attributes.draft?.title ?? "Item"}\n${item.state} · ${money(item.currentPrice)} (floor ${money(item.minPrice)}) · listed ${daysListed(item)} day(s)${item.attributes.simulatedListing ? " · simulated listing" : ""}\n/status ${item.id.slice(0, 6)} for the full timeline.`,
    );
  });

  bot.callbackQuery(/^en:([\w-]+)$/, async (ctx) => {
    const item = await owned(ctx, ctx.match[1]);
    if (!item || item.state !== "LIVE") return;
    await transition(item, "ENDED", { nextCheckAt: null }, { reason: "user_ended" });
    await ctx.editMessageReplyMarkup().catch(() => {});
    await ctx.reply(
      item.attributes.simulatedListing
        ? "⏹️ Ended (simulated listing). Repricing stopped."
        : "⏹️ Repricing stopped. I don't end eBay listings automatically yet: end it in My eBay too.",
    );
  });
}
