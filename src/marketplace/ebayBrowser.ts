import type { ListingStatus, MarketplaceClient, PublishResult, ReviseResult } from "./types.js";
import { MarketplaceError } from "./types.js";

/** Placeholder until step 6. */
export class EbayBrowserClient implements MarketplaceClient {
  readonly name = "ebay-browser";
  async publish(): Promise<PublishResult> {
    throw new MarketplaceError("The eBay browser client isn't built yet. Use MARKETPLACE_MODE=mock.");
  }
  async revisePrice(): Promise<ReviseResult> {
    throw new MarketplaceError("Not built yet");
  }
  async getStatus(): Promise<ListingStatus> {
    return { state: "unknown" };
  }
}
