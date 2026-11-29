import { isOwner } from "../config.js";
import { getMockMarketplace } from "../marketplace/index.js";
import type { MarketplaceClient } from "../marketplace/types.js";
import type { Item } from "../types.js";
import { deps } from "./deps.js";

/** True when the item belongs to OWNER_USER_ID, the only user whose listings go to real eBay. */
export async function isOwnerItem(item: Pick<Item, "userId">): Promise<boolean> {
  const user = await deps.store.getUserById(item.userId);
  return isOwner(user?.telegramId);
}

/**
 * The marketplace an existing listing lives on, from what publish recorded. Only the owner can
 * publish to a real marketplace, so a non-mock record means a real listing (including ones made
 * before multi-user). Items without a record fall back to the owner check.
 */
export async function listingMarketFor(item: Item): Promise<MarketplaceClient> {
  const where = item.attributes.marketplace;
  if (where === "mock") return getMockMarketplace();
  if (where) return deps.market;
  return (await isOwnerItem(item)) ? deps.market : getMockMarketplace();
}
