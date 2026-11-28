import type { Bot } from "grammy";
import type { Comp, PricingResult } from "../pricing/math.js";
import { deps } from "../workflow/deps.js";
import { sendPreview } from "../workflow/draft.js";

/**
 * /demo: creates a ready-made item at AWAIT_APPROVAL (no photos, no Claude or Apify calls),
 * so the stage demo works even if upload or the network is slow. All numbers are demo data
 * and the preview says so.
 */
const START = 120;
const FLOOR = 90;
const DEMO_SOLD = [112, 118, 125, 109, 121, 130, 115, 119, 124, 117, 122, 45];

export function registerDemoSeed(bot: Bot) {
  bot.command("demo", async (ctx) => {
    await ctx.reply("Demo item loaded (demo data, no photos). This is the listing I drafted:");
    const item = await seedDemoItem(ctx.from!.id, ctx.chat!.id);
    await sendPreview(item);
  });
}

/** Creates the demo item for a Telegram user and returns it (state AWAIT_APPROVAL). */
export async function seedDemoItem(telegramId: number, chatId: number) {
    const user = await deps.store.getOrCreateUser(telegramId);
    const now = Date.now();
    const comps: Comp[] = DEMO_SOLD.slice(0, -1).map((price, i) => ({
      title: `Sony WH-1000XM4 headphones (demo sale ${i + 1})`,
      price,
      currency: "EUR",
      soldAt: new Date(now - (i + 1) * 2.5 * 86400e3).toISOString(),
      condition: "Pre-owned",
      url: null,
      site: "ebay.ie",
    }));
    const sorted = comps.map((c) => c.price).sort((a, b) => a - b);
    const pick = (q: number) => sorted[Math.round((sorted.length - 1) * q)];
    const pricing: PricingResult = {
      query: "sony wh-1000xm4",
      condition: "like new",
      currency: "EUR",
      source: "cache",
      sourceNote: "Demo data",
      compsFound: DEMO_SOLD.length,
      compsUsed: comps,
      outliersDropped: 1,
      conditionFiltered: true,
      p25: pick(0.25),
      median: pick(0.5),
      p75: pick(0.75),
      soldLast30Days: comps.length,
      confidence: "high",
      strategy: "balanced",
      minPrice: FLOOR,
      startPrice: START,
      clampedToMin: false,
    };
    const item = await deps.store.createItem({
      userId: user.id,
      chatId,
      state: "AWAIT_APPROVAL",
      brand: "Sony",
      model: "WH-1000XM4",
      category: "Headphones",
      condition: "like new",
      minPrice: FLOOR,
      strategy: "balanced",
      startPrice: START,
      currentPrice: START,
      photoUrls: [],
      attributes: {
        demoSeed: true,
        photoPaths: [],
        sellerNote: "Mum's headphones, used for a year, in the box",
        pricing,
        draft: {
          title: "Sony WH-1000XM4 Wireless Noise Cancelling Headphones Black Boxed",
          category_suggestion: "Sound & Vision > Headphones",
          item_specifics: [
            { name: "Brand", value: "Sony" },
            { name: "Model", value: "WH-1000XM4" },
            { name: "Colour", value: "Black" },
            { name: "Connectivity", value: "Bluetooth" },
          ],
          condition: "like new",
          description:
            "Sony WH-1000XM4 wireless noise-cancelling headphones in black.\nUsed for about a year, like-new condition, no marks on the headband.\nComes in the original case with the charging cable and audio cable.\nBattery still lasts a full day.",
          search_keywords: ["sony xm4", "noise cancelling headphones", "wh-1000xm4"],
          price: START,
          format: "FIXED_PRICE",
        },
      },
    });
    await deps.store.addEvent(item.id, "demo_seed", { price: START, floor: FLOOR });
    return item;
}
