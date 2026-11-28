/**
 * pnpm browser:dryrun <photo.jpg> [more photos...]
 * Fills eBay's sell form with a sample draft in the logged-in Chrome (pnpm chrome) and stops on
 * the final page. Always a dry run, whatever DRY_RUN says. Screenshots go to ./debug.
 */
process.env.DRY_RUN = "true";
const { EbayBrowserClient } = await import("../src/marketplace/ebayBrowser.js");
const { config } = await import("../src/config.js");

const photos = process.argv.slice(2);
if (!photos.length) {
  console.error("Usage: pnpm browser:dryrun photo1.jpg [photo2.jpg ...]");
  process.exit(1);
}
if (!config.DRY_RUN) throw new Error("DRY_RUN must be on for this script");

const client = new EbayBrowserClient();
try {
  const res = await client.publish({
    itemId: "sample",
    photoPaths: photos,
    draft: {
      title: "Apple iPhone 13 128GB Midnight Unlocked Good Condition",
      category_suggestion: "Mobile & Smart Phones",
      item_specifics: [
        { name: "Brand", value: "Apple" },
        { name: "Model", value: "Apple iPhone 13" },
        { name: "Storage Capacity", value: "128 GB" },
        { name: "Colour", value: "Black" },
      ],
      condition: "good",
      description: "Apple iPhone 13, 128GB, Midnight. Unlocked.\nGood condition: light scratches on the frame, screen is clean.\nFully working, battery health 87%.\nIncludes the phone only, no box or charger.",
      search_keywords: ["iphone 13", "128gb"],
      price: 999,
      format: "FIXED_PRICE",
    },
  });
  console.log("Dry run OK:", res);
} catch (e) {
  console.error("Dry run failed:", e instanceof Error ? e.message : e, (e as { screenshotPath?: string }).screenshotPath ?? "");
  process.exitCode = 1;
}
process.exit();
