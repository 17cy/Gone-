import "dotenv/config";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === "" ? def : ["1", "true", "yes", "on"].includes(v.toLowerCase())));

const optStr = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== "" ? v.trim() : undefined));

const csv = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );

const EnvSchema = z.object({
  TELEGRAM_BOT_TOKEN: optStr,
  /** The one Telegram user whose items go to real eBay. Everyone else publishes to the mock marketplace. */
  OWNER_USER_ID: optStr.transform((v) => (v && /^\d+$/.test(v) ? Number(v) : undefined)),
  /** If set, new users must open t.me/<bot>?start=<code> before they can use the bot. */
  INVITE_CODE: optStr,
  /** New items (photo batches) a user can start per calendar day. The owner has no cap. */
  MAX_ITEMS_PER_USER_PER_DAY: optStr.transform((v) => (v && Number.isFinite(Number(v)) ? Number(v) : 3)),
  /** true = the bot only replies "Gone! is paused right now." */
  KILL_SWITCH: bool(false),

  ANTHROPIC_API_KEY: optStr,
  ANTHROPIC_MODEL: optStr.transform((v) => v ?? "claude-opus-5-5"),
  /** Testing only: canned Claude outputs, no API calls. */
  LLM_MOCK: bool(false),

  APIFY_TOKEN: optStr,
  APIFY_SOLD_ACTOR_ID: optStr.transform((v) => v ?? "caffein.dev/ebay-sold-listings"),
  APIFY_SOLD_ACTOR_ID_FALLBACK: optStr.transform((v) => v ?? "crawloop/ebay-sold-listings-scraper"),
  PRICE_SITES: csv.transform((s) => (s.length ? s : ["ebay.co.uk"])),

  /** Approximate FX used to convert comps into the listing currency. */
  GBP_EUR_RATE: optStr.transform((v) => Number(v ?? 1.17)),
  USD_EUR_RATE: optStr.transform((v) => Number(v ?? 0.92)),

  MARKETPLACE_MODE: z.enum(["mock", "browser"]).default("mock"),
  DRY_RUN: bool(true),
  EBAY_SITE: optStr.transform((v) => v ?? "ebay.ie"),
  /** What the buyer pays for postage (Economy SDS Courier) on every listing that posts. */
  POSTAGE_COST: optStr.transform((v) => Number(v ?? 9)),
  /** Item location on every listing (eBay doesn't keep it between listings). */
  ITEM_CITY: optStr,
  ITEM_POSTCODE: optStr,
  /** Keep the Chrome profile (eBay session cookies) local, never in a synced folder like OneDrive. */
  EBAY_PROFILE_DIR: optStr.transform((v) => v ?? path.join(process.env.LOCALAPPDATA ?? os.homedir(), "ebay-agent", "chrome-profile")),
  CDP_PORT: optStr.transform((v) => Number(v ?? 9222)),
  CHROME_PATH: optStr,
});

export type Config = z.infer<typeof EnvSchema>;

function load(): Config {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    console.error(`Invalid configuration (see .env.example):\n${msg}`);
    process.exit(1);
  }
  return parsed.data;
}

export const config = load();

/** Currency of the site we list on. */
export const currencyFor = (site: string) => (site.endsWith(".co.uk") ? "GBP" : site.endsWith(".com") ? "USD" : "EUR");
export const currencySymbol = (site: string) => ({ GBP: "£", USD: "$", EUR: "€" })[currencyFor(site)];
export const money = (n: number | null | undefined, site = config.EBAY_SITE) =>
  n == null ? "?" : `${currencySymbol(site)}${n.toFixed(n % 1 === 0 ? 0 : 2)}`;

export const isOwner = (telegramId: number | undefined) => config.OWNER_USER_ID != null && telegramId === config.OWNER_USER_ID;

export const features = {
  llm: () => config.LLM_MOCK || Boolean(config.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
  apify: () => Boolean(config.APIFY_TOKEN && config.APIFY_SOLD_ACTOR_ID),
};
