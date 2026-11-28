import { config } from "../config.js";
import { MockMarketplaceClient } from "./mock.js";
import type { MarketplaceClient } from "./types.js";

let mock: MockMarketplaceClient | null = null;
export const getMockMarketplace = () => (mock ??= new MockMarketplaceClient());

let browser: MarketplaceClient | null = null;

/** MARKETPLACE_MODE=browser|mock */
export async function getMarketplace(): Promise<MarketplaceClient> {
  if (config.MARKETPLACE_MODE === "mock") return getMockMarketplace();
  if (!browser) {
    const { EbayBrowserClient } = await import("./ebayBrowser.js");
    browser = new EbayBrowserClient();
  }
  return browser;
}
