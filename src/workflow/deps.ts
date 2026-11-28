import type { Ui } from "../bot/ui.js";
import type { MarketplaceClient } from "../marketplace/types.js";
import type { Store } from "../store/types.js";

/** Shared services, set once at startup. */
export const deps = {} as { store: Store; ui: Ui; market: MarketplaceClient };

export function initDeps(d: typeof deps) {
  Object.assign(deps, d);
}
