import { config } from "../config.js";
import type { ListingStatus, MarketplaceClient, PublishInput, PublishResult, ReviseResult } from "./types.js";

/** Instant fake marketplace. Keeps the whole demo working without eBay. */
export class MockMarketplaceClient implements MarketplaceClient {
  readonly name = "mock";
  private listings = new Map<string, { price: number; title: string; createdAt: number }>();

  async publish(input: PublishInput): Promise<PublishResult> {
    const listingId = `MOCK-${Date.now().toString(36).toUpperCase()}`;
    this.listings.set(listingId, { price: input.draft.price, title: input.draft.title, createdAt: Date.now() });
    return {
      listingId,
      url: `https://www.${config.EBAY_SITE}/itm/${listingId}`,
      simulated: true,
      note: "Mock marketplace: nothing was listed on eBay.",
    };
  }

  async revisePrice(listingId: string, newPrice: number): Promise<ReviseResult> {
    const l = this.listings.get(listingId);
    if (l) l.price = newPrice;
    return { simulated: true };
  }

  async reviseTitle(listingId: string, newTitle: string): Promise<ReviseResult> {
    const l = this.listings.get(listingId);
    if (l) l.title = newTitle;
    return { simulated: true };
  }

  async endListing(listingId: string): Promise<ReviseResult> {
    this.listings.delete(listingId);
    return { simulated: true };
  }

  /**
   * Simulated traction: steady views and watchers but no offers, i.e. demand exists and price is
   * the blocker, so the diagnosis reliably chooses a price drop in the demo.
   */
  async getStatus(listingId: string): Promise<ListingStatus> {
    const l = this.listings.get(listingId);
    const days = l ? 1 + Math.floor((Date.now() - l.createdAt) / 86400_000) : 1;
    return { state: "active", views: 120 + days * 5, watchers: 7, offers: 0 };
  }
}
