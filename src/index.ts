import { config, features } from "./config.js";
import { createBot } from "./bot/bot.js";
import { getStore } from "./store/index.js";
import { Ui } from "./bot/ui.js";
import { initDeps } from "./workflow/deps.js";
import { recoverInterrupted } from "./workflow/machine.js";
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
  process.once("SIGINT", () => bot.stop());
  process.once("SIGTERM", () => bot.stop());
  await bot.start({ onStart: (me) => console.log(`Bot @${me.username} running (long polling)`) });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
