import type { MarketplaceClient } from "./types.js";

/** Placeholder until step 4 adds the mock and browser clients. */
export function getMarketplace(): MarketplaceClient {
  return {
    name: "none",
    publish: async () => {
      throw new Error("No marketplace configured yet");
    },
    revisePrice: async () => ({ simulated: true }),
    getStatus: async () => ({ state: "unknown" }),
  };
}
