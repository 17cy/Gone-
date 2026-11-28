import { LocalStore } from "./local.js";
import type { Store } from "./types.js";

let store: Store | null = null;

export async function getStore(): Promise<Store> {
  if (!store) store = new LocalStore();
  return store;
}

export type { Store } from "./types.js";
