import { money } from "../config.js";
import type { Item } from "../types.js";

type Group = "Waiting for you" | "Working on it" | "Selling" | "Done";
const ORDER: Group[] = ["Waiting for you", "Working on it", "Selling", "Done"];
const MAX_DONE = 5;

/** Plain-English state and the group it belongs to. */
export function status(i: Item): { group: Group; label: string } {
  const pending = i.attributes.pending?.kind;
  switch (i.state) {
    case "INTAKE":
      return { group: "Working on it", label: "Reading photos" };
    case "CLARIFY":
      return { group: "Waiting for you", label: "Answer the questions" };
    case "PRICE":
      if (pending === "choose_price") return { group: "Waiting for you", label: "Pick a price" };
      if (pending === "min_price") return { group: "Waiting for you", label: "Pick a minimum" };
      return { group: "Working on it", label: "Checking prices" };
    case "DRAFT":
      return { group: "Working on it", label: "Writing the listing" };
    case "AWAIT_APPROVAL":
      return { group: "Waiting for you", label: "Ready to approve" };
    case "PUBLISHING":
      return { group: "Working on it", label: "Listing on eBay" };
    case "LIVE":
      return { group: "Selling", label: "Live" };
    case "SOLD":
      return { group: "Done", label: "Sold" };
    case "ENDED":
      return { group: "Done", label: "Ended, not sold" };
    case "CANCELLED":
      return { group: "Done", label: "Cancelled" };
    case "FAILED":
      return { group: "Waiting for you", label: "Something went wrong, tap Retry" };
    default:
      return { group: "Working on it", label: String(i.state) };
  }
}

/** Cut at a word boundary, never mid-word. */
function shorten(s: string, max = 40): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1).replace(/\s+\S*$/, "");
  return cut.replace(/[\s,\-–:;]+$/, "");
}

function price(i: Item): string {
  const p = i.currentPrice ?? i.startPrice;
  if (p == null) return "";
  if (i.state === "LIVE" && i.minPrice) return `${money(p)}, min ${money(i.minPrice)}`;
  return money(p);
}

/** /items: items grouped by what they need, newest first, in plain English. */
export function itemsText(items: Item[], name: (i: Item) => string): string {
  const groups = new Map<Group, string[]>();
  for (const i of items) {
    const { group, label } = status(i);
    const list = groups.get(group) ?? [];
    if (group === "Done" && list.length >= MAX_DONE) continue;
    list.push(`- ${[shorten(name(i)), label, price(i)].filter(Boolean).join(" · ")}`);
    groups.set(group, list);
  }
  return ORDER.filter((g) => groups.has(g))
    .map((g) => `${g}\n${groups.get(g)!.join("\n")}`)
    .join("\n\n");
}
