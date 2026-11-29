import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Item, ItemEvent, User } from "../types.js";
import type { ItemPatch, NewItem, PriceCacheEntry, Store } from "./types.js";

interface Data {
  users: User[];
  items: Item[];
  events: ItemEvent[];
  priceCache: Record<string, PriceCacheEntry>;
}

/**
 * In-memory store, snapshotted to ./data/store.json after every write so a restart
 * doesn't lose users or items. Users, items, events and the price cache all live here.
 */
export class LocalStore implements Store {
  readonly kind = "local" as const;
  private data: Data;

  constructor(private file = "./data/store.json") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.data = fs.existsSync(file)
      ? (JSON.parse(fs.readFileSync(file, "utf8")) as Data)
      : { users: [], items: [], events: [], priceCache: {} };
  }

  /**
   * Atomic write via rename. OneDrive/antivirus can briefly lock the file on Windows (EPERM/EBUSY),
   * so retry a few times, then fall back to a direct write.
   */
  private save() {
    const json = JSON.stringify(this.data, null, 1);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, json);
    for (let i = 0; i < 5; i++) {
      try {
        fs.renameSync(tmp, this.file);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (i + 1));
      }
    }
    fs.writeFileSync(this.file, json);
    fs.rmSync(tmp, { force: true });
  }

  async findUser(telegramId: number) {
    const u = this.data.users.find((x) => x.telegramId === telegramId);
    return u ? structuredClone(u) : null;
  }

  async getUserById(id: string) {
    const u = this.data.users.find((x) => x.id === id);
    return u ? structuredClone(u) : null;
  }

  async getOrCreateUser(telegramId: number): Promise<User> {
    let u = this.data.users.find((x) => x.telegramId === telegramId);
    if (!u) {
      u = { id: randomUUID(), telegramId, defaultStrategy: "balanced", createdAt: new Date().toISOString() };
      this.data.users.push(u);
      this.save();
    }
    return u;
  }

  async updateUser(id: string, patch: Partial<Pick<User, "defaultStrategy">>) {
    const u = this.data.users.find((x) => x.id === id);
    if (u) Object.assign(u, patch);
    this.save();
  }

  async createItem(n: NewItem): Promise<Item> {
    const now = new Date().toISOString();
    const item: Item = {
      id: randomUUID(),
      state: "INTAKE",
      brand: null,
      model: null,
      category: null,
      condition: null,
      attributes: {},
      photoUrls: [],
      minPrice: null,
      strategy: null,
      startPrice: null,
      currentPrice: null,
      listingId: null,
      listingUrl: null,
      nextCheckAt: null,
      createdAt: now,
      updatedAt: now,
      ...n,
    };
    this.data.items.push(item);
    this.save();
    return structuredClone(item);
  }

  async getItem(id: string) {
    const it = this.data.items.find((x) => x.id === id);
    return it ? structuredClone(it) : null;
  }

  async updateItem(id: string, patch: ItemPatch): Promise<Item> {
    const it = this.data.items.find((x) => x.id === id);
    if (!it) throw new Error(`Item ${id} not found`);
    const { attributes, ...rest } = patch;
    Object.assign(it, rest);
    if (attributes) it.attributes = { ...it.attributes, ...attributes };
    it.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(it);
  }

  async listItems(userId: string) {
    return this.data.items
      .filter((x) => x.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((x) => structuredClone(x));
  }

  async listItemsByState(states: string[]) {
    return this.data.items.filter((x) => states.includes(x.state)).map((x) => structuredClone(x));
  }

  async listDueItems(now: Date) {
    return this.data.items
      .filter((x) => x.state === "LIVE" && x.nextCheckAt && new Date(x.nextCheckAt) <= now)
      .map((x) => structuredClone(x));
  }

  async addEvent(itemId: string, type: string, payload: Record<string, unknown> = {}) {
    this.data.events.push({ id: randomUUID(), itemId, type, payload, createdAt: new Date().toISOString() });
    this.save();
  }

  async listEvents(itemId: string) {
    return this.data.events.filter((e) => e.itemId === itemId).map((e) => structuredClone(e));
  }

  async getPriceCache(userId: string, query: string, site: string) {
    return this.data.priceCache[`${userId}|${site}|${query}`] ?? null;
  }

  async setPriceCache(userId: string, query: string, site: string, payload: unknown) {
    this.data.priceCache[`${userId}|${site}|${query}`] = { payload, createdAt: new Date().toISOString() };
    this.save();
  }

  async uploadPhoto() {
    return null; // photos already live on local disk
  }
}
