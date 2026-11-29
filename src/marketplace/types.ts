import type { ListingDraft } from "../llm/schemas.js";

export interface PublishInput {
  itemId: string;
  draft: ListingDraft;
  photoPaths: string[];
  /** Defaults to postage only. */
  delivery?: import("../types.js").Delivery;
  /** What the buyer pays for postage (Economy SDS Courier). */
  postageCost?: number;
}

export interface PublishResult {
  listingId: string;
  url: string;
  /** True when nothing was actually listed (DRY_RUN or mock). */
  simulated: boolean;
  /** Screenshot of the final/review page, if any. */
  screenshotPath?: string;
  note?: string;
}

export interface ReviseResult {
  simulated: boolean;
  screenshotPath?: string;
}

export interface ListingStatus {
  state: "active" | "sold" | "ended" | "unknown";
  views?: number;
  watchers?: number;
  offers?: number;
}

/** One interface for every way of selling: mock, eBay via browser, later the official eBay API. */
export interface MarketplaceClient {
  readonly name: string;
  publish(input: PublishInput): Promise<PublishResult>;
  revisePrice(listingId: string, newPrice: number): Promise<ReviseResult>;
  reviseTitle?(listingId: string, newTitle: string): Promise<ReviseResult>;
  getStatus(listingId: string): Promise<ListingStatus>;
  /** Ends a live listing early (before relisting it). Throws if eBay doesn't confirm it ended. */
  endListing(listingId: string): Promise<ReviseResult>;
}

/** Raised when the eBay session is logged out; the user must log in manually. */
export class LoggedOutError extends Error {
  constructor(public screenshotPath?: string) {
    super("eBay is logged out in the automation Chrome window.");
  }
}

/** A step of the browser flow failed. Carries a screenshot for Telegram. */
export class MarketplaceError extends Error {
  constructor(
    message: string,
    public screenshotPath?: string,
  ) {
    super(message);
  }
}

/** The item's category isn't covered by the scripted happy path. Raised before touching eBay. */
export class UnsupportedCategoryError extends Error {}
