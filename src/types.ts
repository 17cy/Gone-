export const ITEM_STATES = [
  "INTAKE",
  "CLARIFY",
  "PRICE",
  "DRAFT",
  "AWAIT_APPROVAL",
  "PUBLISHING",
  "LIVE",
  "SOLD",
  "ENDED",
  "CANCELLED",
  "FAILED",
] as const;
export type ItemState = (typeof ITEM_STATES)[number];

export type Strategy = "quick" | "balanced" | "max";

export interface User {
  id: string;
  telegramId: number;
  defaultStrategy: Strategy;
  createdAt: string;
}

/** Free-text input the bot is waiting for from this user. */
export type PendingInput =
  | { kind: "answer"; questionId: string }
  /** Price suggestions are on screen; a typed number is the seller's own listing price. */
  | { kind: "choose_price"; confirm?: number }
  | { kind: "min_price" }
  /** Changing the minimum at the approval step. */
  | { kind: "edit_min" }
  | { kind: "edit_price"; confirm?: number }
  | { kind: "edit_text" }
  /** /reprice on a live listing: a typed amount or percentage. */
  | { kind: "reprice"; confirm?: number }
  /** After a price outside the usual range: the new minimum. */
  | { kind: "reprice_min" }
  /** Before the draft: how the buyer gets the item (buttons only). */
  | { kind: "delivery" }
  /** /unlist: waiting for the first (1) or second (2) yes. Buttons only. */
  | { kind: "unlist"; stage: 1 | 2 }
  /** /simulate_offer: a suggested reply to a mock buyer is on screen. editing: the seller tapped Edit text. */
  | { kind: "offer_reply"; reply: string; step: number; editing?: boolean };

/** post: postage only. both: postage or collection. collect: collection only. */
export type Delivery = "post" | "both" | "collect";

export interface Item {
  id: string;
  userId: string;
  chatId: number;
  state: ItemState;
  brand: string | null;
  model: string | null;
  category: string | null;
  condition: string | null;
  /** Step outputs live here: intake, questions, answers, pricing, draft, clock, etc. */
  attributes: ItemAttributes;
  photoUrls: string[];
  minPrice: number | null;
  strategy: Strategy | null;
  startPrice: number | null;
  currentPrice: number | null;
  listingId: string | null;
  listingUrl: string | null;
  nextCheckAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ItemAttributes {
  /** Local file paths of the photos (used for Claude and for eBay upload). */
  photoPaths?: string[];
  intake?: import("./llm/schemas.js").IntakeResult;
  questions?: import("./llm/schemas.js").ClarifyQuestion[];
  answers?: Record<string, string>;
  pricing?: import("./pricing/math.js").PricingResult;
  draft?: import("./llm/schemas.js").ListingDraft;
  pending?: PendingInput | null;
  /** /simulate_offer cycle: 0 "is it available?", 1 lowball, 2 offer between minimum and price. */
  offerSimStep?: number;
  /** Days the item's internal clock has been fast-forwarded (demo). */
  clockOffsetDays?: number;
  /** When the listing went live (real time). */
  liveAt?: string;
  /** How many scheduled reprice steps have run. */
  repriceStep?: number;
  /** Telegram message id of the latest preview, so it can be edited. */
  previewMessageId?: number;
  /** Minimum as a percentage of the listing price (e.g. 90). It follows price edits. Null for a typed amount. */
  minPct?: number | null;
  /** How the buyer gets the item. Postage is always Economy SDS Courier at POSTAGE_COST, buyer pays. */
  delivery?: Delivery;
  /** The eBay listing id the bot ended itself (so /unlist doesn't try to end it again). */
  endedListingId?: string;
  [k: string]: unknown;
}

export interface ItemEvent {
  id: string;
  itemId: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}
