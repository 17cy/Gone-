import { liveKb } from "../bot/keyboards.js";
import { features, money } from "../config.js";
import { callStructured } from "../llm/client.js";
import { TRACTION_SYSTEM } from "../llm/prompts.js";
import { TractionDecision } from "../llm/schemas.js";
import type { ListingStatus } from "../marketplace/types.js";
import type { Item, Strategy } from "../types.js";
import { deps } from "./deps.js";
import { fitTitle } from "./draft.js";
import { transition } from "./machine.js";
import { listingMarketFor } from "./market.js";

const DAY = 86400_000;

/**
 * Repricing schedule per strategy: on each listed day without a sale, drop by `drop`;
 * after the last step, end with a summary. Never below the floor.
 */
export const SCHEDULE: Record<Strategy, { days: number[]; drop: number; endDay: number }> = {
  quick: { days: [3, 7], drop: 0.07, endDay: 14 },
  balanced: { days: [7, 14], drop: 0.05, endDay: 21 },
  max: { days: [10, 20], drop: 0.04, endDay: 30 },
};

export function firstCheckAt(liveAt: Date, strategy: Strategy): Date {
  return new Date(liveAt.getTime() + SCHEDULE[strategy].days[0] * DAY);
}

/** Day (since going live) of the check after `step` scheduled steps have run. */
const checkDay = (strategy: Strategy, step: number) => SCHEDULE[strategy].days[step] ?? SCHEDULE[strategy].endDay;

/** The item's clock: real time plus any /fastforward days. */
export const itemNow = (item: Item) => new Date(Date.now() + (item.attributes.clockOffsetDays ?? 0) * DAY);
export const daysListed = (item: Item) =>
  item.attributes.liveAt ? Math.floor((itemNow(item).getTime() - Date.parse(item.attributes.liveAt)) / DAY) : 0;

/** Real-time instant at which the item's clock reaches `day` days since going live. */
function realTimeForDay(item: Item, day: number): Date {
  const liveAt = Date.parse(item.attributes.liveAt ?? item.createdAt);
  return new Date(liveAt + (day - (item.attributes.clockOffsetDays ?? 0)) * DAY);
}

/** Price after a drop: whole units, strictly lower, never below the floor. */
export function droppedPrice(current: number, pct: number, floor: number): number {
  let next = Math.floor(current * (1 - pct));
  if (next >= current) next = Math.floor(current - 1);
  return Math.max(floor, next);
}

let running = false;

/** Runs every due repricing step. Called by the minute scheduler and after /fastforward. */
export async function runDueChecks(): Promise<number> {
  if (running) return 0;
  running = true;
  let done = 0;
  try {
    // Several steps may be due after a big fast-forward; run them in order, bounded.
    for (let pass = 0; pass < 5; pass++) {
      const due = await deps.store.listDueItems(new Date());
      if (!due.length) break;
      for (const item of due) {
        try {
          await repriceStep(item);
          done++;
        } catch (e) {
          console.error(`[monitor] item ${item.id}:`, e);
          await deps.store.addEvent(item.id, "error", { step: "reprice", message: String(e) });
          // Push the check out an hour so a failure doesn't retry every minute.
          await deps.store.updateItem(item.id, { nextCheckAt: new Date(Date.now() + 3600_000).toISOString() });
          await deps.ui.send(item.chatId, `Price check failed: ${e instanceof Error ? e.message : e}. I'll try again in an hour.`).catch(() => {});
        }
      }
    }
  } finally {
    running = false;
  }
  return done;
}

async function repriceStep(item: Item) {
  const { store, ui } = deps;
  const market = await listingMarketFor(item);
  const strategy = item.strategy ?? "balanced";
  const sched = SCHEDULE[strategy];
  const step = item.attributes.repriceStep ?? 0;
  const day = daysListed(item);
  const simulated = Boolean(item.attributes.simulatedListing);
  const sim = simulated ? " (simulated)" : "";
  const status: ListingStatus = item.listingId ? await market.getStatus(item.listingId) : { state: "unknown" };

  if (status.state === "sold") {
    await transition(item, "SOLD", { nextCheckAt: null });
    await ui.send(item.chatId, `Sold for ${money(item.currentPrice)}.`);
    return;
  }

  // End of schedule: stop and summarise.
  if (step >= sched.days.length) {
    const events = await store.listEvents(item.id);
    const changes = events.filter((e) => e.type === "price_change");
    await transition(item, "ENDED", { nextCheckAt: null }, { reason: "schedule_end" });
    await ui.send(
      item.chatId,
      [
        `Day ${day}: no sale after ${sched.endDay} days. I stopped repricing${sim}.`,
        `Started at ${money(item.startPrice)}, now ${money(item.currentPrice)} (minimum ${money(item.minPrice)}), ${changes.length} price change(s).`,
        simulated
          ? ""
          : `It's still live on eBay. To take it down, send /unlist ${(item.attributes.draft?.title ?? "").split(/\s+/).slice(0, 2).join(" ").toLowerCase()}`.trim(),
      ]
        .filter(Boolean)
        .join("\n"),
    );
    return;
  }

  const current = item.currentPrice ?? item.startPrice ?? 0;
  const floor = item.minPrice ?? 0;
  const nextStep = step + 1;
  const nextCheckAt = realTimeForDay(item, checkDay(strategy, nextStep)).toISOString();

  // Traction diagnosis, only when the marketplace gives us numbers.
  let decision: TractionDecision | null = null;
  const hasTraction = status.views != null || status.watchers != null || status.offers != null;
  if (hasTraction && features.llm()) {
    decision = await callStructured({
      label: "traction",
      schema: TractionDecision,
      system: TRACTION_SYSTEM,
      effort: "low",
      content: JSON.stringify({
        title: item.attributes.draft?.title,
        days_listed: day,
        price: current,
        at_floor: current <= floor,
        views: status.views ?? null,
        watchers: status.watchers ?? null,
        offers: status.offers ?? null,
        market_median: item.attributes.pricing?.median ?? null,
      }),
    }).catch(() => null);
  }
  const trafficNote = hasTraction ? ` ${status.views ?? "?"} views, ${status.watchers ?? "?"} watchers${simulated ? " (simulated)" : ""}.` : "";

  if (decision?.action === "rewrite_title" && decision.new_title && market.reviseTitle) {
    const newTitle = fitTitle(decision.new_title);
    const res = await market.reviseTitle(item.listingId!, newTitle);
    const draft = item.attributes.draft ? { ...item.attributes.draft, title: newTitle } : undefined;
    await store.updateItem(item.id, { nextCheckAt, attributes: { repriceStep: nextStep, ...(draft ? { draft } : {}) } });
    await store.addEvent(item.id, "title_change", { title: newTitle, reason: decision.reason, simulated: res.simulated || simulated });
    if (res.screenshotPath) await ui.sendPhoto(item.chatId, res.screenshotPath, "Title revision (dry run)").catch(() => {});
    await ui.send(item.chatId, `Day ${day}: new title${res.simulated || simulated ? " (simulated)" : ""}: "${newTitle}"\nWhy: ${decision.reason}${trafficNote}\nPrice stays ${money(current)}.`);
    return;
  }

  const next = droppedPrice(current, sched.drop, floor);
  if (next >= current) {
    await store.updateItem(item.id, { nextCheckAt, attributes: { repriceStep: nextStep } });
    await store.addEvent(item.id, "price_hold", { price: current, reason: "at floor" });
    await ui.send(item.chatId, `Day ${day}: no sale yet. ${money(current)} is already your minimum, so the price stays.${trafficNote}`);
    return;
  }

  const reason =
    decision?.reason ??
    (hasTraction
      ? `No sale after ${day} days, scheduled ${Math.round(sched.drop * 100)}% drop.`
      : `No sale after ${day} days and no view/watcher data, so I'm applying the scheduled ${Math.round(sched.drop * 100)}% drop.`);
  const res = await market.revisePrice(item.listingId!, next);
  const priceSim = res.simulated || simulated;
  await store.updateItem(item.id, { currentPrice: next, nextCheckAt, attributes: { repriceStep: nextStep } });
  await store.addEvent(item.id, "price_change", { from: current, to: next, day, reason, simulated: priceSim });
  if (res.screenshotPath) await ui.sendPhoto(item.chatId, res.screenshotPath, "Price revision on eBay (dry run, not saved)").catch(() => {});
  await ui.send(
    item.chatId,
    `Day ${day}: price lowered from ${money(current)} to ${money(next)}${priceSim ? " (simulated)" : ""}.\nWhy: ${reason}${trafficNote}\nYour minimum of ${money(floor)} is unchanged.`,
    liveKb(item.id, simulated ? null : item.listingUrl),
  );
}

/** /fastforward: moves the item's clock forward; due steps then run immediately. */
export async function fastForward(item: Item, days: number) {
  const offset = (item.attributes.clockOffsetDays ?? 0) + days;
  const strategy = item.strategy ?? "balanced";
  const moved = { ...item, attributes: { ...item.attributes, clockOffsetDays: offset } };
  const nextCheckAt = realTimeForDay(moved, checkDay(strategy, item.attributes.repriceStep ?? 0)).toISOString();
  await deps.store.updateItem(item.id, { nextCheckAt, attributes: { clockOffsetDays: offset } });
  await deps.store.addEvent(item.id, "fast_forward", { days, totalOffsetDays: offset, simulated: true });
}

export function startScheduler() {
  const tick = () => runDueChecks().catch((e) => console.error("[scheduler]", e));
  tick();
  return setInterval(tick, 60_000);
}
