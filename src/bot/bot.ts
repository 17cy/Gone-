import { Bot, type Context } from "grammy";
import { config } from "../config.js";
import type { Item, Strategy } from "../types.js";
import { answerQuestion, askFreeAnswer, askNext, parsePrice, setMinPrice, setStrategy } from "../workflow/clarify.js";
import { deps } from "../workflow/deps.js";
import { startItem } from "../workflow/intake.js";
import { transition, TERMINAL } from "../workflow/machine.js";
import { retryItem } from "./retry.js";
import { PhotoBatcher } from "./photos.js";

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

export function createBot() {
  const bot = new Bot(config.TELEGRAM_BOT_TOKEN!);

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
      "I sell your stuff on eBay: send me a few photos of an item and I'll identify it, price it from recent sold listings and write the listing for you.\nNothing goes live until you tap Approve. Send 2–5 photos to start (add a caption if you like).",
    ),
  );

  // ---- Photos -> new item ----
  const batcher = new PhotoBatcher((chatId, userId, fileIds, note) =>
    bg("intake", () => startItem(chatId, userId, fileIds, note)),
  );
  bot.on(["message:photo", "message:document"], (ctx) => batcher.add(ctx));

  // ---- Clarify callbacks ----
  bot.callbackQuery(/^q:([\w-]+):(\d+):(\d+|x)$/, async (ctx) => {
    const [, itemId, qiS, oiS] = ctx.match;
    const item = await ownedItem(ctx, itemId);
    if (!item) return;
    await ctx.answerCallbackQuery();
    const qi = Number(qiS);
    const q = item.attributes.questions?.[qi];
    if (!q) return;
    if (oiS === "x") return bg("free-answer", () => askFreeAnswer(itemId, qi));
    const answer = q.options[Number(oiS)];
    await ctx.editMessageText(`❓ ${q.text}\n→ ${answer}`).catch(() => {});
    bg("answer", () => answerQuestion(itemId, qi, answer));
  });

  bot.callbackQuery(/^st:([\w-]+):(quick|balanced|max)$/, async (ctx) => {
    const [, itemId, strategy] = ctx.match;
    const item = await ownedItem(ctx, itemId);
    if (!item) return;
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(`Strategy: ${strategy}`).catch(() => {});
    bg("strategy", () => setStrategy(itemId, strategy as Strategy));
  });

  bot.callbackQuery(/^rt:([\w-]+)$/, async (ctx) => {
    const item = await ownedItem(ctx, ctx.match[1]);
    if (!item) return;
    await ctx.answerCallbackQuery({ text: "Retrying…" });
    bg("retry", () => retryItem(item));
  });

  bot.callbackQuery(/^cx:([\w-]+)$/, async (ctx) => {
    const item = await ownedItem(ctx, ctx.match[1]);
    if (!item) return;
    await ctx.answerCallbackQuery();
    if (TERMINAL.includes(item.state) || item.state === "LIVE" || item.state === "PUBLISHING") {
      return void ctx.reply(`This item is ${item.state} and can't be cancelled here.`);
    }
    await transition(item, "CANCELLED", { attributes: { pending: null } });
    await ctx.reply("Cancelled. Send new photos whenever you're ready.");
  });

  // ---- Free-text answers for whatever the bot is waiting on ----
  bot.on("message:text", async (ctx) => {
    if (ctx.message.text.startsWith("/")) return ctx.reply("Unknown command. Try /items or send photos.");
    const item = await pendingItem(ctx.from.id);
    if (!item) return ctx.reply("Send me photos of something you want to sell. /items shows your items.");
    const pending = item.attributes.pending!;
    const text = ctx.message.text.trim();
    switch (pending.kind) {
      case "answer": {
        const qi = (item.attributes.questions ?? []).findIndex((q) => q.id === pending.questionId);
        return bg("answer", () => answerQuestion(item.id, qi, text));
      }
      case "min_price": {
        const n = parsePrice(text);
        if (n == null) return ctx.reply("Please send just a number, e.g. 120.");
        return bg("min", () => setMinPrice(item.id, n));
      }
      default:
        return bg("text", () => handleOtherPending(item, text));
    }
  });

  bot.catch((err) => console.error("Bot error:", err.error));
  return bot;
}

/** Extended in later steps (price/text edits). */
async function handleOtherPending(item: Item, _text: string) {
  await askNext(item.id);
}
