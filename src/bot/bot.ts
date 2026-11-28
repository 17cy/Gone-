import { Bot, type Context } from "grammy";
import { config } from "../config.js";
import { PhotoBatcher } from "./photos.js";

export function createBot() {
  const bot = new Bot(config.TELEGRAM_BOT_TOKEN);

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
      "I sell your stuff on eBay: send me a few photos of an item and I'll identify it, price it from recent sold listings and write the listing for you.\nNothing goes live until you tap Approve. Send 2–5 photos to start.",
    ),
  );

  const batcher = new PhotoBatcher((chatId, _userId, fileIds) => {
    bot.api.sendMessage(chatId, `Got ${fileIds.length} photo(s) as one item.`).catch(console.error);
  });
  bot.on(["message:photo", "message:document"], (ctx: Context) => batcher.add(ctx));

  bot.catch((err) => console.error("Bot error:", err.error));
  return bot;
}
