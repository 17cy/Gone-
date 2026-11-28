import { config, features } from "./config.js";
import { createBot } from "./bot/bot.js";
import { getStore } from "./store/index.js";

async function main() {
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
  process.once("SIGINT", () => bot.stop());
  process.once("SIGTERM", () => bot.stop());
  await bot.start({ onStart: (me) => console.log(`Bot @${me.username} running (long polling)`) });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
