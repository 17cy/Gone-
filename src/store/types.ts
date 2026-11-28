import type { Item, ItemEvent, User } from "../types.js";

export type NewItem = Pick<Item, "userId" | "chatId"> & Partial<Item>;
export type ItemPatch = Partial<Omit<Item, "id" | "createdAt">>;

export interface PriceCacheEntry {
  payload: unknown;
  createdAt: string;
}

/** One interface, two implementations: Supabase (Postgres + Storage) and a local JSON-file store. */
export interface Store {
  readonly kind: "supabase" | "local";
  getOrCreateUser(telegramId: number): Promise<User>;
  updateUser(id: string, patch: Partial<Pick<User, "defaultStrategy">>): Promise<void>;

  createItem(item: NewItem): Promise<Item>;
  getItem(id: string): Promise<Item | null>;
  /** Patch shallow-merges; `attributes` is merged one level deep. */
  updateItem(id: string, patch: ItemPatch): Promise<Item>;
  listItems(userId: string): Promise<Item[]>;
  /** Items in the given states (all users). */
  listItemsByState(states: string[]): Promise<Item[]>;
  /** LIVE items whose next_check_at <= now. */
  listDueItems(now: Date): Promise<Item[]>;

  addEvent(itemId: string, type: string, payload?: Record<string, unknown>): Promise<void>;
  listEvents(itemId: string): Promise<ItemEvent[]>;

  getPriceCache(query: string, site: string): Promise<PriceCacheEntry | null>;
  setPriceCache(query: string, site: string, payload: unknown): Promise<void>;

  /** Stores a photo; returns a URL (Supabase) or null (local only). */
  uploadPhoto(itemId: string, index: number, data: Buffer): Promise<string | null>;
}
