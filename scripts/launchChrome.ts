/**
 * pnpm chrome — starts a dedicated Chrome (separate profile in EBAY_PROFILE_DIR) with remote
 * debugging on CDP_PORT and opens eBay. Log in there yourself once; the bot reuses the session.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { config } from "../src/config.js";

const candidates = [
  config.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].filter(Boolean) as string[];
const chrome = candidates.find((p) => fs.existsSync(p));
if (!chrome) {
  console.error("Chrome not found. Set CHROME_PATH in .env.");
  process.exit(1);
}

const profile = path.resolve(config.EBAY_PROFILE_DIR);
fs.mkdirSync(profile, { recursive: true });
const child = spawn(
  chrome,
  [
    `--remote-debugging-port=${config.CDP_PORT}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    `https://www.${config.EBAY_SITE}/`,
  ],
  { detached: true, stdio: "ignore" },
);
child.unref();
console.log(`Chrome started with profile ${profile} and CDP on port ${config.CDP_PORT}.`);
console.log(`Log in to ${config.EBAY_SITE} in that window (you do the login, 2FA and any captcha). Keep it open while the bot runs.`);
