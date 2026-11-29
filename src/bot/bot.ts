import https from "node:https";
import { Bot, type Context } from "grammy";
import { config, isOwner, money } from "../config.js";
import type { Delivery, Item, Strategy } from "../types.js";
import { answerQuestion, askFreeAnswer, parsePrice } from "../workflow/clarify.js";
import { setDelivery } from "../workflow/delivery.js";
import { deps } from "../workflow/deps.js";
import { editPrice, editText } from "../workflow/draft.js";
import { startItem } from "../workflow/intake.js";
import { sendOfferReply } from "../workflow/offers.js";
import { searchUserItems, TERMINAL, transition } from "../workflow/machine.js";
import { askEditMinimum, chooseSuggestion, parseMin, runPricing, setMinimum, typedListPrice } from "../workflow/price.js";
import { approveAndPublish } from "../workflow/publish.js";
import { applyReprice, parseReprice } from "../workflow/reprice.js";
import { registerDemoCommands } from "./demoCommands.js";
import { itemsText } from "./itemsList.js";
import { statusText } from "./statusView.js";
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
  const waiting = items.filter((i) => i.attributes.pending && !TERMINAL.includes(i.state));
  return waiting.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0] ?? null;
}

const PAUSED = "Gone! is paused right now.";

/** The payload of "/start <payload>" (what t.me/<bot>?start=<payload> sends), or null. */
export const startPayload = (text: string | undefined) => /^\/start(?:@\w+)?\s+(\S+)/.exec(text ?? "")?.[1] ?? null;

/** Photo items this user started since local midnight. /demo items don't count: they cost nothing. */
async function itemsStartedToday(telegramId: number) {
  const user = await deps.store.getOrCreateUser(telegramId);
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const items = await deps.store.listItems(user.id);
  return items.filter((i) => !i.attributes.demoSeed && Date.parse(i.createdAt) >= midnight.getTime()).length;
}

const itemName = (i: Item) => i.attributes.draft?.title ?? i.attributes.intake?.product_name ?? "Untitled item";

export function createBot() {
  // IPv4 only: on some networks api.telegram.org's IPv6 address hangs, and grammY's agent
  // would wait on it forever (getMe never returns, so polling never starts).
  const bot = new Bot(config.TELEGRAM_BOT_TOKEN!, {
    client: { baseFetchConfig: { agent: new https.Agent({ keepAlive: true, family: 4 }), compress: true } },
  });

  // Log every update's kind (never its content) to make delivery problems visible.
  bot.use(async (ctx, next) => {
    const m = ctx.message;
    const kind = ctx.callbackQuery
      ? `callback ${ctx.callbackQuery.data?.split(":")[0]}`
      : m?.photo ? "photo" : m?.document ? `document ${m.document.mime_type}` : m?.text ? (m.text.startsWith("/") ? m.text.split(" ")[0] : "text") : Object.keys(ctx.update).filter((k) => k !== "update_id").join(",");
    const id = String(ctx.from?.id ?? "?");
    console.log(`[update] …${id.slice(-4)} ${kind}${m?.media_group_id ? " (album)" : ""}`);
    return next();
  });

  // KILL_SWITCH: answer everything with one line and do nothing else.
  bot.use(async (ctx, next) => {
    if (!config.KILL_SWITCH) return next();
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: PAUSED }).catch(() => {});
    else if (ctx.message) await ctx.reply(PAUSED);
  });

  // Signup: a known user goes straight through. An unknown one gets a user record on their first
  // message, or, when INVITE_CODE is set, only when they open t.me/<bot>?start=<code>.
  bot.use(async (ctx, next) => {
    const id = ctx.from?.id;
    if (!id) return;
    if (await deps.store.findUser(id)) return next();
    if (ctx.callbackQuery) {
      await ctx.answerCallbackQuery({ text: "Send /start first." }).catch(() => {});
      return;
    }
    if (!ctx.message) return;
    if (config.INVITE_CODE && startPayload(ctx.message.text) !== config.INVITE_CODE) {
      await ctx.reply("Gone! is invite-only right now. Open it with the invite link you were given.");
      return;
    }
    await deps.store.getOrCreateUser(id);
    console.log(`[signup] new user …${String(id).slice(-4)}`);
    return next();
  });

  bot.command("start", (ctx) =>
    ctx.reply(
      "I'm Gone. I sell your old stuff on eBay for you.\n\nSend 2 to 5 photos of what you're letting go. I'll ask a few quick questions, and the rest is on me.\n\nYou always get the final say before anything goes live. Try /demo to see how it works.",
    ),
  );

  bot.command("items", async (ctx) => {
    const user = await deps.store.getOrCreateUser(ctx.from!.id);
    const items = (await deps.store.listItems(user.id)).slice(0, 30);
    if (!items.length) return ctx.reply("No items yet. Send photos to start.");
    await ctx.reply(`${itemsText(items, itemName)}\n\nType /status and a keyword to see one item, e.g. /status macbook.`);
  });

  bot.command("status", async (ctx) => {
    const user = await deps.store.getOrCreateUser(ctx.from!.id);
    const arg = ctx.match.trim();
    const matches = arg ? await searchUserItems(user.id, arg) : (await deps.store.listItems(user.id)).slice(0, 1);
    const item = matches[0];
    if (!item) return ctx.reply(arg ? `Nothing matches "${arg}". /items shows your items.` : "No items yet. Send photos to start.");
    const events = await deps.store.listEvents(item.id);
    const more = matches.length > 1 ? `\n\n${matches.length - 1} more item${matches.length > 2 ? "s" : ""} match "${arg}". This is the newest; add a word to narrow it down, e.g. /status ${arg} 256gb.` : "";
    await ctx.reply(statusText(item, events, itemName(item)) + more);
  });

  registerDemoCommands(bot);
  registerDemoSeed(bot);

  // ---- Photos -> new item ----
  const batcher = new PhotoBatcher((chatId, userId, fileIds, note) => {
    console.log(`[photos] batch of ${fileIds.length} from …${String(userId).slice(-4)}`);
    bg("intake", async () => {
      const cap = config.MAX_ITEMS_PER_USER_PER_DAY;
      if (!isOwner(userId) && (await itemsStartedToday(userId)) >= cap) {
        await deps.ui.send(chatId, `That's ${cap} new item${cap === 1 ? "" : "s"} today, the daily limit. Send these photos again tomorrow.`);
        return;
      }
      await startItem(chatId, userId, fileIds, note);
    });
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
    const live =
      (item.state === "PRICE" && kind === "min_price") ||
      (item.state === "AWAIT_APPROVAL" && kind === "edit_min") ||
      (item.state === "LIVE" && kind === "reprice_min");
    if (!live) return; // stale button
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg("min", async () => {
      const err = await setMinimum(itemId, { pct: Number(pct) });
      if (err) await ctx.reply(err);
    });
  });

  // ---- Delivery, before the draft ----
  bot.callbackQuery(/^dl:([\w-]+):(post|both|collect)$/, async (ctx) => {
    const [, itemId, choice] = ctx.match;
    const item = await ownedItem(ctx, itemId);
    if (!item) return;
    await ctx.answerCallbackQuery();
    if (item.state !== "PRICE" || item.attributes.pending?.kind !== "delivery") return; // stale button
    await ctx.editMessageReplyMarkup().catch(() => {});
    bg("delivery", () => setDelivery(itemId, choice as Delivery));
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
    if (ctx.message.text.startsWith("/")) return ctx.reply("Unknown command. Try /demo, /items, /status, /reprice or send photos.");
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
      case "edit_min":
      case "reprice_min": {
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
      case "unlist":
        return ctx.reply("Tap one of the buttons above to unlist it, or Cancel.");
      case "delivery":
        return ctx.reply("Tap one of the buttons above: Post it to them, Post or collect, or Collection only.");
      case "edit_text":
        return bg("edit-text", () => editText(item.id, text));
      case "offer_reply":
        if (!pending.editing) return ctx.reply("Tap Send or Edit text above to reply to the buyer.");
        return bg("offer-reply", () => sendOfferReply(item.id, text));
      case "reprice": {
        const r = parseReprice(text, item.currentPrice ?? item.startPrice ?? 0);
        if (r == null) return ctx.reply("Send an amount like 150, or a percentage like -8% or +5%.");
        if ("error" in r) return ctx.reply(r.error);
        return bg("reprice", async () => {
          const err = await applyReprice(item.id, r.price);
          if (err) await ctx.reply(err);
        });
      }
    }
  });

  bot.catch((err) => console.error("Bot error:", err.error));
  return bot;
}
