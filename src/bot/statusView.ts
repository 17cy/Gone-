import { money } from "../config.js";
import { cleanModel } from "../pricing/index.js";
import type { Item } from "../types.js";
import { status } from "./itemsList.js";

type Event = { type: string; payload: Record<string, unknown>; createdAt: string };

const FIRST = 6;
const LAST = 14;

/** "28 Nov 17:55" in the bot's local time. */
export function when(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${day} ${time}`;
}

const STEP: Record<string, string> = { intake: "reading photos", price: "pricing", draft: "writing", publish: "listing on eBay" };

/** "Is it signed out of iCloud?" + "Yes" -> "signed out of iCloud: yes"; other answers as they are. */
function answerText(p: Record<string, unknown>): string {
  const a = String(p.answer ?? "").trim();
  if (!/^(yes|no)$/i.test(a)) return a;
  const q = String(p.question ?? "").replace(/\?$/, "").replace(/^(is|are|does|do|has|have|was|did) (it|they) /i, "");
  return q ? `${q}: ${a.toLowerCase()}` : a;
}

/** The item's history in plain English: one line per thing that happened, no internal steps. */
export function timeline(item: Item, events: Event[]): string[] {
  const out: { at: string; text: string }[] = [];
  const add = (at: string, text: string) => out.push({ at, text });
  const last = () => out[out.length - 1];
  let answers: string[] | null = null;
  let lastPrice: { index: number } | null = null;
  const openOffers: { index: number; amount: number }[] = [];

  for (const e of events) {
    const p = e.payload ?? {};
    if (e.type !== "answer") answers = null;
    switch (e.type) {
      case "created":
        add(e.createdAt, `Photos received (${p.photos ?? "?"})`);
        break;
      case "demo_seed":
        add(e.createdAt, "Demo item created");
        break;
      case "intake": {
        const i = (p.intake ?? {}) as Record<string, string | null>;
        const name = [i.brand, i.model ? cleanModel(i.model) : null].filter(Boolean).join(" ") || i.product_name || "the item";
        add(e.createdAt, `Recognised: ${name}`);
        break;
      }
      case "answer":
        if (!answers) {
          answers = [];
          add(e.createdAt, "");
        }
        answers.push(answerText(p));
        last().text = `Your answers: ${answers.join(", ")}`;
        break;
      case "comps": {
        const n = Number(p.n ?? 0);
        const saved = p.source === "cache" ? " (saved data)" : "";
        add(e.createdAt, n ? `Market: ${n} sales, median ${money(p.median == null ? null : Math.round(Number(p.median)))}${saved}` : "Market: no sales found");
        break;
      }
      case "list_price":
        add(e.createdAt, `Price ${money(Number(p.price))}`);
        lastPrice = { index: out.length - 1 };
        break;
      case "min_price": {
        const v = Number(p.minPrice ?? 0);
        const min = v > 0 ? `minimum ${money(v)}${p.minPct ? ` (${p.minPct}%)` : ""}` : "no minimum";
        if (lastPrice && lastPrice.index === out.length - 1) last().text += `, ${min}`;
        else add(e.createdAt, min[0].toUpperCase() + min.slice(1));
        lastPrice = null;
        break;
      }
      case "price_edit":
        add(e.createdAt, `Price changed to ${money(Number(p.to))}${p.minPrice ? `, minimum ${money(Number(p.minPrice))}` : ""}`);
        break;
      case "draft":
        add(e.createdAt, "Listing written");
        break;
      case "text_edit":
        add(e.createdAt, "Text edited");
        break;
      case "approved":
        if (last()?.text === "Listing written") last().text = "Listing written and approved";
        else add(e.createdAt, "Approved");
        break;
      case "simulated_offer": {
        const amount = Number(p.amount);
        add(e.createdAt, `Offer ${money(amount)}${p.recommendation === "decline" ? ", below your minimum" : ""}`);
        openOffers.push({ index: out.length - 1, amount });
        break;
      }
      case "simulated_offer_response": {
        const o = openOffers.pop();
        const amount = Number(p.amount);
        const verb =
          p.action === "accept" ? "accepted" : p.action === "counter" ? `countered at ${money(amount)}` : "declined";
        if (o) out[o.index].text = `Offer ${money(o.amount)}, ${verb}`;
        else add(e.createdAt, `Offer ${verb}`);
        openOffers.length = 0; // older offers without a reply stay as they are
        break;
      }
      case "price_change": {
        const dir = Number(p.to) > Number(p.from) ? "raised" : "lowered";
        add(e.createdAt, `Price ${dir} from ${money(Number(p.from))} to ${money(Number(p.to))}${p.manual ? " by you" : ""}`);
        break;
      }
      case "price_hold":
        add(e.createdAt, `No sale yet, price stays at your minimum ${money(Number(p.price))}`);
        break;
      case "title_change":
        add(e.createdAt, "Title changed to help buyers find it");
        break;
      case "fast_forward":
        add(e.createdAt, `Demo: skipped ahead ${p.days} day${Number(p.days) === 1 ? "" : "s"}`);
        break;
      case "error":
        add(e.createdAt, `Problem while ${STEP[String(p.step)] ?? String(p.step)}`);
        break;
      case "state": {
        const to = String(p.to);
        const reason = String(p.reason ?? "");
        if (to === "LIVE") add(e.createdAt, "Listed on eBay");
        else if (to === "SOLD") add(e.createdAt, "Sold");
        else if (to === "ENDED") add(e.createdAt, reason === "user_ended" || reason === "unlist" ? "Ended by you" : "Ended: listing period over");
        else if (to === "CANCELLED") add(e.createdAt, "Cancelled");
        else if (to === "FAILED") add(e.createdAt, reason === "restart" ? "Interrupted by a restart" : `Stopped while ${STEP[String(p.step)] ?? "working"}`);
        else if (to === "AWAIT_APPROVAL" && reason === "publish_failed") add(e.createdAt, "Listing on eBay failed");
        break;
      }
    }
  }

  const lines = out.filter((l) => l.text).map((l) => `${when(l.at)}  ${l.text}`);
  if (lines.length <= FIRST + LAST + 1) return lines;
  return [...lines.slice(0, FIRST), "…", ...lines.slice(-LAST)];
}

/** /status: what the item is, where it stands, and what happened. */
export function statusText(item: Item, events: Event[], name: string): string {
  const { label } = status(item);
  const price = item.currentPrice ?? item.startPrice;
  const head = [label, price != null ? money(price) : "", item.minPrice ? `min ${money(item.minPrice)}` : ""].filter(Boolean).join(" · ");
  const lines = [
    name,
    head,
    item.listingUrl ? `Link: ${item.listingUrl}` : "",
    item.state === "LIVE" && item.nextCheckAt ? `Next price check: ${when(item.nextCheckAt)}` : "",
  ].filter(Boolean);
  const tl = timeline(item, events);
  if (tl.length) lines.push("", "Timeline", ...tl);
  return lines.join("\n").slice(0, 4000);
}
