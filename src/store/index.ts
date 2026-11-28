import { features } from "../config.js";
import { LocalStore } from "./local.js";
import type { Store } from "./types.js";

let store: Store | null = null;

/** Supabase when SUPABASE_URL + SUPABASE_SERVICE_KEY are set, else the local JSON-file store. */
export async function getStore(): Promise<Store> {
  if (store) return store;
  if (features.supabase()) {
    const { SupabaseStore } = await import("./supabase.js");
    store = new SupabaseStore();
  } else {
    store = new LocalStore();
  }
  return store;
}

export type { Store } from "./types.js";
