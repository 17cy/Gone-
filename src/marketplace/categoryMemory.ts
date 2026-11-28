import fs from "node:fs";
import path from "node:path";

/*
 * eBay category ids the browser flow has seen, per site and kind of item. The first listing of a
 * kind goes through eBay's search and category pages; its category id is read from the form and
 * saved here, so the next listing of that kind opens the form directly.
 * A local file: it only matters on the machine that runs the browser.
 */

const FILE = path.join("data", "ebay-categories.json");

export type KnownCategory = { id: string; name: string; learnedAt: string };

/** "Computers/Tablets & Networking > Laptops & Netbooks > Apple Laptops" -> "apple laptops". */
export function categoryKey(site: string, categorySuggestion: string): string | null {
  const last = categorySuggestion.split(">").pop()?.trim().toLowerCase().replace(/\s+/g, " ");
  return last ? `${site}|${last}` : null;
}

function load(): Record<string, KnownCategory> {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    return {};
  }
}

export function recallCategory(site: string, categorySuggestion: string): KnownCategory | null {
  const key = categoryKey(site, categorySuggestion);
  return key ? (load()[key] ?? null) : null;
}

export function rememberCategory(site: string, categorySuggestion: string, cat: { id: string; name: string }) {
  const key = categoryKey(site, categorySuggestion);
  if (!key || !/^\d{2,8}$/.test(cat.id)) return;
  const all = load();
  all[key] = { id: cat.id, name: cat.name, learnedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(all, null, 2));
}

export function forgetCategory(site: string, categorySuggestion: string) {
  const key = categoryKey(site, categorySuggestion);
  if (!key) return;
  const all = load();
  if (!(key in all)) return;
  delete all[key];
  fs.writeFileSync(FILE, JSON.stringify(all, null, 2));
}
