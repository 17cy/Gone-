import { config, features } from "./config.js";
import { createBot } from "./bot/bot.js";
import { getStore } from "./store/index.js";
import { Ui } from "./bot/ui.js";
import { initDeps } from "./workflow/deps.js";
import { recoverInterrupted } from "./workflow/machine.js";
import { startScheduler } from "./workflow/monitor.js";
import { getMarketplace } from "./marketplace/index.js";

async function main() {
  if (!config.TELEGRAM_BOT_TOKEN) {
    console.error("TELEGRAM_BOT_TOKEN is required (see .env.example).");
    process.exit(1);
  }
  const store = await getStore();
  console.log(
    [
      `store=${store.kind}`,
      `marketplace=${config.MARKETPLACE_MODE}`,
      `dry_run=${config.DRY_RUN}`,
      `claude=${features.llm() ? config.ANTHROPIC_MODEL : "OFF (no ANTHROPIC_API_KEY)"}`,
      `apify=${features.apify() ? "on" : "OFF (cache only)"}`,
      `allowed_users=${config.ALLOWED_USER_IDS.length}`,
    ].join("  "),
  );
  const bot = createBot();
  initDeps({ store, ui: new Ui(bot.api), market: await getMarketplace() });
  await recoverInterrupted(await store.listItemsByState(["INTAKE", "PRICE", "DRAFT", "PUBLISHING"]));
  await bot.api
    .setMyCommands([
      { command: "start", description: "What Gone! does" },
      { command: "demo", description: "A quick example on how it works" },
      { command: "items", description: "Your items with status and price" },
      { command: "status", description: "Check for specific item: /status (keyword)" },
      { command: "reprice", description: "To modify listing price: /reprice (keyword)" },
      { command: "relist", description: "To relist a live item: /relist (keyword)" },
      { command: "simulate_offer", description: "Demo: fake buyer offer, e.g. /simulate_offer 200" },
    ])
    .catch((e) => console.warn("setMyCommands failed:", e.message));
  const timer = startScheduler();
  const stop = () => {
    clearInterval(timer);
    bot.stop();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await bot.start({ onStart: (me) => console.log(`Gone! bot @${me.username} running (long polling)`) });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
