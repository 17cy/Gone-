import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { config } from "../config.js";
import type { Item, ItemEvent, Strategy, User } from "../types.js";
import type { ItemPatch, NewItem, PriceCacheEntry, Store } from "./types.js";

type Row = Record<string, any>;

const toItem = (r: Row): Item => ({
  id: r.id,
  userId: r.user_id,
  chatId: Number(r.chat_id),
  state: r.state,
  brand: r.brand,
  model: r.model,
  category: r.category,
  condition: r.condition,
  attributes: r.attributes ?? {},
  photoUrls: r.photo_urls ?? [],
  minPrice: r.min_price == null ? null : Number(r.min_price),
  strategy: r.strategy,
  startPrice: r.start_price == null ? null : Number(r.start_price),
  currentPrice: r.current_price == null ? null : Number(r.current_price),
  listingId: r.listing_id,
  listingUrl: r.listing_url,
  nextCheckAt: r.next_check_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const COLS: Record<string, string> = {
  userId: "user_id", chatId: "chat_id", state: "state", brand: "brand", model: "model", category: "category",
  condition: "condition", attributes: "attributes", photoUrls: "photo_urls", minPrice: "min_price", strategy: "strategy",
  startPrice: "start_price", currentPrice: "current_price", listingId: "listing_id", listingUrl: "listing_url",
  nextCheckAt: "next_check_at",
};
const toRow = (p: Partial<Item>): Row => {
  const row: Row = {};
  for (const [k, v] of Object.entries(p)) if (COLS[k] && v !== undefined) row[COLS[k]] = v;
  return row;
};

/** Throws on error. `data` may still be null for maybeSingle() lookups; callers check that. */
function check<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`Supabase ${what}: ${res.error.message}`);
  return res.data as T;
}

/** Postgres + Storage. Requires the migration in supabase/migrations. */
export class SupabaseStore implements Store {
  readonly kind = "supabase" as const;
  private db: SupabaseClient;

  constructor() {
    this.db = createClient(config.SUPABASE_URL!, config.SUPABASE_SERVICE_KEY!, { auth: { persistSession: false } });
  }

  async getOrCreateUser(telegramId: number): Promise<User> {
    const existing: Row | null = check(await this.db.from("users").select("*").eq("telegram_id", telegramId).maybeSingle(), "get user");
    const r =
      existing ??
      check(
        await this.db.from("users").upsert({ telegram_id: telegramId }, { onConflict: "telegram_id" }).select().single(),
        "create user",
      );
    return { id: r.id, telegramId: Number(r.telegram_id), defaultStrategy: r.default_strategy as Strategy, createdAt: r.created_at };
  }

  async updateUser(id: string, patch: Partial<Pick<User, "defaultStrategy">>) {
    if (patch.defaultStrategy) check(await this.db.from("users").update({ default_strategy: patch.defaultStrategy }).eq("id", id), "update user");
  }

  async createItem(n: NewItem): Promise<Item> {
    return toItem(check(await this.db.from("items").insert(toRow(n)).select().single(), "create item"));
  }

  async getItem(id: string) {
    const r: Row | null = check(await this.db.from("items").select("*").eq("id", id).maybeSingle(), "get item");
    return r ? toItem(r) : null;
  }

  async updateItem(id: string, patch: ItemPatch): Promise<Item> {
    const row = toRow(patch);
    if (patch.attributes) {
      // Merge attributes one level deep, like the local store.
      const current = await this.getItem(id);
      if (!current) throw new Error(`Item ${id} not found`);
      row.attributes = { ...current.attributes, ...patch.attributes };
    }
    row.updated_at = new Date().toISOString();
    return toItem(check(await this.db.from("items").update(row).eq("id", id).select().single(), "update item"));
  }

  async listItems(userId: string) {
    const rows = check(await this.db.from("items").select("*").eq("user_id", userId).order("created_at", { ascending: false }).limit(100), "list items");
    return rows.map(toItem);
  }

  async listItemsByState(states: string[]) {
    return check(await this.db.from("items").select("*").in("state", states), "items by state").map(toItem);
  }

  async listDueItems(now: Date) {
    const rows = check(
      await this.db.from("items").select("*").eq("state", "LIVE").lte("next_check_at", now.toISOString()),
      "due items",
    );
    return rows.map(toItem);
  }

  async addEvent(itemId: string, type: string, payload: Record<string, unknown> = {}) {
    check(await this.db.from("events").insert({ item_id: itemId, type, payload }), "add event");
  }

  async listEvents(itemId: string): Promise<ItemEvent[]> {
    const rows = check(await this.db.from("events").select("*").eq("item_id", itemId).order("created_at"), "list events");
    return rows.map((r: Row) => ({ id: r.id, itemId: r.item_id, type: r.type, payload: r.payload, createdAt: r.created_at }));
  }

  async getPriceCache(query: string, site: string): Promise<PriceCacheEntry | null> {
    const r: Row | null = check(await this.db.from("price_cache").select("*").eq("query", query).eq("site", site).maybeSingle(), "get cache");
    return r ? { payload: r.payload, createdAt: r.created_at } : null;
  }

  async setPriceCache(query: string, site: string, payload: unknown) {
    check(
      await this.db.from("price_cache").upsert({ query, site, payload, created_at: new Date().toISOString() }, { onConflict: "query,site" }),
      "set cache",
    );
  }

  /** Uploads to the private bucket and returns a 7-day signed URL. Failure is non-fatal. */
  async uploadPhoto(itemId: string, index: number, data: Buffer): Promise<string | null> {
    const key = `${itemId}/${index}.jpg`;
    const up = await this.db.storage.from(config.SUPABASE_BUCKET).upload(key, data, { contentType: "image/jpeg", upsert: true });
    if (up.error) {
      console.warn(`[supabase] photo upload failed: ${up.error.message}`);
      return null;
    }
    const signed = await this.db.storage.from(config.SUPABASE_BUCKET).createSignedUrl(key, 7 * 86400);
    return signed.data?.signedUrl ?? key;
  }
}
