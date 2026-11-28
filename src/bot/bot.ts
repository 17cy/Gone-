import { Bot, type Context } from "grammy";
import { config, money } from "../config.js";
import type { Item, Strategy } from "../types.js";
import { answerQuestion, askFreeAnswer, parsePrice } from "../workflow/clarify.js";
import { deps } from "../workflow/deps.js";
import { editPrice, editText } from "../workflow/draft.js";
import { startItem } from "../workflow/intake.js";
import { findUserItem, shortId, TERMINAL, transition } from "../workflow/machine.js";
import { askEditMinimum, chooseSuggestion, parseMin, runPricing, setMinimum, typedListPrice } from "../workflow/price.js";
import { approveAndPublish } from "../workflow/publish.js";
import { registerDemoCommands } from "./demoCommands.js";
import { registerDemoSeed } from "./demoSeed.js";
import { PhotoBatcher } from "./photos.js";
import { retryItem } from "./retry.js";

/** Long operations run in the background so polling never stalls on Claude/Apify/eBay. */
export const bg = (label: string, fn: () => Promise<unknown>) => {
  fn().catch((e) => console.error(`[bg:${label}]`, e));
};

/** Loads an item from callback data and checks the tapping user owns it. */
async function ownedItem(ctx: Context, itemId: string): Promise<Item | null> {
  const item = await deps.store.getItem(itemId);
  const user = await deps.store.getOrCreateUser(ctx.from!.id);
  if (!item || item.userId !== user.id) {
    await ctx.answerCallbackQuery({ text: "That item isn't yours or no longer exists." });
    return null;
  }
  return item;
}

async function pendingItem(telegramId: number): Promise<Item | null> {
  const user = await deps.store.getOrCreateUser(telegramId);
  const items = await deps.store.listItems(user.id);
  return items.find((i) => i.attributes.pending && !TERMINAL.includes(i.state)) ?? null;
}

const itemName = (i: Item) => i.attributes.draft?.title ?? i.attributes.intake?.product_name ?? "Untitled item";

export function createBot() {
  const bot = new Bot(config.TELEGRAM_BOT_TOKEN!);

  // Log every update's kind (never its content) to make delivery problems visible.
  bot.use(async (ctx, next) => {
    const m = ctx.message;
    const kind = ctx.callbackQuery
      ? `callback ${ctx.callbackQuery.data?.split(":")[0]}`
      : m?.photo ? "photo" : m?.document ? `document ${m.document.mime_type}` : m?.text ? (m.text.startsWith("/") ? m.text.split(" ")[0] : "text") : Object.keys(ctx.update).filter((k) => k !== "update_id").join(",");
    const id = String(ctx.from?.id ?? "?");
    console.log(`[update] …${id.slice(-4)} ${kind}${m?.media_group_id ? " (album)" : ""}${config.ALLOWED_USER_IDS.includes(ctx.from?.id ?? -1) ? "" : " NOT ALLOWED"}`);
    return next();
  });

  // Allowlist: unknown users only learn their own ID so the owner can add it.
  bot.use(async (ctx, next) => {
    const id = ctx.from?.id;
    if (id && config.ALLOWED_USER_IDS.includes(id)) return next();
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: "Not allowed" }).catch(() => {});
    else if (ctx.message)
      await ctx.reply(`This bot is private. Your Telegram user ID is ${id}. Add it to ALLOWED_USER_IDS to use it.`);
  });

  bot.command("start", (ctx) =>
    ctx.reply(
      "I'm Gone. I sell your things on eBay.\n\nSend 2 to 5 photos of an item. I identify it, show you what it sells for, write the listing, and lower the price over time until it sells, never below your minimum.\n\nNothing goes live until you tap Approve. Try /demo for an example.",
    ),
  );

  bot.command("items", async (ctx) => {
    const user = await deps.store.getOrCreateUser(ctx.from!.id);
    const items = (await deps.store.listItems(user.id)).slice(0, 20);
    if (!items.length) return ctx.reply("No items yet. Send photos to start.");
    const lines = items.map(
      (i) => `${shortId(i.id)}  ${i.state}  ${money(i.currentPrice ?? i.startPrice)}  ${itemName(i).slice(0, 45)}`,
    );
    await ctx.reply(`${lines.join("\n")}\n\n/status <id> shows an item's timeline.`);
  });

  bot.command("status", async (ctx) => {
    const user = await deps.store.getOrCreateUser(ctx.from!.id);
    const arg = ctx.match.trim();
    const item = arg ? await findUserItem(user.id, arg) : (await deps.store.listItems(user.id))[0];
    if (!item) return ctx.reply("Item not found. Use /items to see IDs.");
    const events = await deps.store.listEvents(item.id);
    const lines = events.slice(-25).map((e) => `${e.createdAt.slice(5, 16).replace("T", " ")}  ${describeEvent(e.type, e.payload)}`);
    await ctx.reply(
      [
        itemName(item),
        `State: ${item.state}. Price: ${money(item.currentPrice ?? item.startPrice)}. Minimum: ${money(item.minPrice)}.`,
        item.listingUrl ? `Listing: ${item.listingUrl}${item.attributes.simulatedListing ? " (simulated)" : ""}` : "",
        item.nextCheckAt && item.state === "LIVE" ? `Next price check: ${item.nextCheckAt.slice(0, 16).replace("T", " ")} (item clock +${item.attributes.clockOffsetDays ?? 0}d)` : "",
        "",
        ...lines,
      ]
        .filter((l) => l !== "")
        .join("\n")
        .slice(0, 4000),
    );
  });

  registerDemoCommands(bot);
  registerDemoSeed(bot);

  // ---- Photos -> new item ----
  const batcher = new PhotoBatcher((chatId, userId, fileIds, note) => {
    console.log(`[photos] batch of ${fileIds.length} from …${String(userId).slice(-4)}`);
    bg("intake", () => startItem(chatId, userId, fileIds, note));
  });
  bot.on(["message:photo", "message:document"], (ctx) => batcher.add(ctx));

  // ---- Clarify ----
  bot.callbackQuery(/^q:([\w-]+):(\d+):(\d+|x)$/, async (ctx) => {
    const [, itemId, qiS, oiS] = ctx.match;
    const item = await ownedItem(ctx, itemId);
    if (!item) return;
    await ctx.answerCallbackQuery();
    const qi = Number(qiS);
    const q = item.attributes.questions?.[qi];
    if (!q || item.attributes.answers?.[q.id] !== undefined) return; // stale button
    if (oiS === "x") return bg("free-answer", () => askFreeAnswer(itemId, qi));
    const answer = q.options[Number(oiS)];
    await ctx.editMessageText(`${q.text}\nAnswer: ${answer}`).catch(() => {});
    bg("answer", () => answerQuestion(itemId, qi, answer));
  });

  // ---- Price: suggestion tap, then minimum ----
  bot.callbackQuery(/^st:([\w-]+):(quick|balanced|max)$/, async (ctx) => {
    const [, itemId, strategy] = ctx.match;
    const item = await ownedItem(ctx, itemId);
    if (!item) return;
    await ctx.answerCallbackQuery();
    if (item.state !== "PRICE" || item.attributes.pending?.kind !== "choose_price") return; // stale button
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg("choose-price", () => chooseSuggestion(itemId, strategy as Strategy));
  });

  // Minimum as a percentage of the listing price (0 = no minimum). Works before the draft and at approval.
  bot.callbackQuery(/^mp:([\w-]+):(\d{1,3})$/, async (ctx) => {
    const [, itemId, pct] = ctx.match;
    const item = await ownedItem(ctx, itemId);
    if (!item) return;
    await ctx.answerCallbackQuery();
    const kind = item.attributes.pending?.kind;
    const live = (item.state === "PRICE" && kind === "min_price") || (item.state === "AWAIT_APPROVAL" && kind === "edit_min");
    if (!live) return; // stale button
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg("min", async () => {
      const err = await setMinimum(itemId, { pct: Number(pct) });
      if (err) await ctx.reply(err);
    });
  });

  bot.callbackQuery(/^em:([\w-]+)$/, async (ctx) => {
    const item = await ownedItem(ctx, ctx.match[1]);
    if (!item) return;
    await ctx.answerCallbackQuery();
    if (item.state !== "AWAIT_APPROVAL") return;
    bg("edit-min", () => askEditMinimum(item.id));
  });

  // ---- Approval (the only path to publishing) ----
  bot.callbackQuery(/^ap:([\w-]+)$/, async (ctx) => {
    const item = await ownedItem(ctx, ctx.match[1]);
    if (!item) return;
    if (item.state !== "AWAIT_APPROVAL") return ctx.answerCallbackQuery({ text: `Already ${item.state}` });
    await ctx.answerCallbackQuery({ text: "Publishing" });
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg("publish", () => approveAndPublish(item));
  });

  bot.callbackQuery(/^pm:([\w-]+)$/, async (ctx) => {
    const item = await ownedItem(ctx, ctx.match[1]);
    if (!item) return;
    if (item.state !== "AWAIT_APPROVAL") return ctx.answerCallbackQuery({ text: `Already ${item.state}` });
    await ctx.answerCallbackQuery({ text: "Publishing to mock" });
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg("publish-mock", () => approveAndPublish(item, { useMock: true }));
  });

  bot.callbackQuery(/^ep:([\w-]+)$/, async (ctx) => {
    const item = await ownedItem(ctx, ctx.match[1]);
    if (!item) return;
    await ctx.answerCallbackQuery();
    if (item.state !== "AWAIT_APPROVAL") return;
    await deps.store.updateItem(item.id, { attributes: { pending: { kind: "edit_price" } } });
    const pct = item.attributes.minPct;
    await ctx.reply(
      pct
        ? `Send the new price. Your minimum stays at ${pct}% of it.`
        : `Send the new price. Your minimum is ${money(item.minPrice)}.`,
    );
  });

  bot.callbackQuery(/^et:([\w-]+)$/, async (ctx) => {
    const item = await ownedItem(ctx, ctx.match[1]);
    if (!item) return;
    await ctx.answerCallbackQuery();
    if (item.state !== "AWAIT_APPROVAL") return;
    await deps.store.updateItem(item.id, { attributes: { pending: { kind: "edit_text" } } });
    await ctx.reply('What should change? For example: "mention the charger is included" or "shorter title".');
  });

  bot.callbackQuery(/^rt:([\w-]+)$/, async (ctx) => {
    const item = await ownedItem(ctx, ctx.match[1]);
    if (!item) return;
    await ctx.answerCallbackQuery({ text: "Retrying" });
    bg("retry", () => retryItem(item));
  });

  bot.callbackQuery(/^rp:([\w-]+)$/, async (ctx) => {
    const item = await ownedItem(ctx, ctx.match[1]);
    if (!item) return;
    await ctx.answerCallbackQuery();
    if (item.state !== "PRICE" || item.attributes.pending?.kind !== "choose_price") return;
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg("reprice", () => runPricing(item.id));
  });

  bot.callbackQuery(/^cx:([\w-]+)$/, async (ctx) => {
    const item = await ownedItem(ctx, ctx.match[1]);
    if (!item) return;
    await ctx.answerCallbackQuery();
    if (TERMINAL.includes(item.state) || item.state === "LIVE" || item.state === "PUBLISHING") {
      return void ctx.reply(`This item is ${item.state} and can't be cancelled here.`);
    }
    await transition(item, "CANCELLED", { attributes: { pending: null } });
    await ctx.editMessageReplyMarkup().catch(() => {});
    await ctx.reply("Cancelled. Send new photos whenever you're ready.");
  });

  // ---- Free-text answers for whatever the bot is waiting on ----
  bot.on("message:text", async (ctx) => {
    if (ctx.message.text.startsWith("/")) return ctx.reply("Unknown command. Try /demo, /items, /status or send photos.");
    const item = await pendingItem(ctx.from.id);
    if (!item) return ctx.reply("Send me photos of something you want to sell. /items shows your items.");
    const pending = item.attributes.pending!;
    const text = ctx.message.text.trim();
    switch (pending.kind) {
      case "answer": {
        const qi = (item.attributes.questions ?? []).findIndex((q) => q.id === pending.questionId);
        return bg("answer", () => answerQuestion(item.id, qi, text));
      }
      case "choose_price": {
        const n = parsePrice(text);
        if (n == null) return ctx.reply("Send just a number, for example 150.");
        return bg("list-price", async () => {
          const err = await typedListPrice(item.id, n);
          if (err) await ctx.reply(err);
        });
      }
      case "min_price":
      case "edit_min": {
        const input = parseMin(text);
        if (input == null) return ctx.reply("Send an amount like 250, a percentage like 85%, or 0 for no minimum.");
        return bg("min", async () => {
          const err = await setMinimum(item.id, input);
          if (err) await ctx.reply(err);
        });
      }
      case "edit_price": {
        const n = parsePrice(text);
        if (n == null) return ctx.reply("Send just a number, for example 149.");
        return bg("edit-price", async () => {
          const err = await editPrice(item.id, n);
          if (err) await ctx.reply(err);
        });
      }
      case "edit_text":
        return bg("edit-text", () => editText(item.id, text));
    }
  });

  bot.catch((err) => console.error("Bot error:", err.error));
  return bot;
}

function describeEvent(type: string, p: Record<string, unknown>): string {
  switch (type) {
    case "state":
      return `state: ${p.to}${p.reason ? ` (${p.reason})` : ""}`;
    case "comps":
      return `comps: ${p.n} used, median ${money(p.median as number | null)} (${p.source})`;
    case "price_change":
      return `price ${money(p.from as number)} to ${money(p.to as number)}${p.simulated ? " (simulated)" : ""}: ${p.reason ?? ""}`;
    case "error":
      return `error in ${p.step}: ${String(p.message).slice(0, 80)}`;
    case "answer":
      return `answer: ${p.answer}`;
    case "simulated_offer":
      return `offer ${money(p.amount as number)} (simulated), advice: ${p.recommendation}`;
    default:
      return type;
  }
}
