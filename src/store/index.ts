import { LocalStore } from "./local.js";
import type { Store } from "./types.js";

let store: Store | null = null;

/** The local JSON-file store in ./data (users, items, events, price cache). */
export async function getStore(): Promise<Store> {
  return (store ??= new LocalStore());
}

export type { Store } from "./types.js";
