/**
 * pnpm avatar — renders assets/avatar.html (the G! mark) to assets/avatar.jpg.
 * pnpm avatar --upload — also sets it as the Telegram bot's profile photo.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { Api, InputFile } from "grammy";
import { config } from "../src/config.js";

const html = path.resolve("assets/avatar.html");
const out = path.resolve("assets/avatar.jpg");

const chrome = [
  config.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].find((p) => p && fs.existsSync(p));
if (!chrome) throw new Error("Chrome not found. Set CHROME_PATH in .env.");

const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 640, height: 640 } });
await page.goto(pathToFileURL(html).href, { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: out, type: "jpeg", quality: 95 });
await browser.close();
console.log(`Rendered ${out}`);

if (process.argv.includes("--upload")) {
  if (!config.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN is not set.");
  const api = new Api(config.TELEGRAM_BOT_TOKEN);
  await api.setMyProfilePhoto({ type: "static", photo: new InputFile(out) });
  console.log("Bot profile photo updated.");
}
