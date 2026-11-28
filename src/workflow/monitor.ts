import type { Strategy } from "../types.js";

const DAY = 86400_000;

/** First repricing check: 7 days after going live (scheduling filled in at step 7). */
export function firstCheckAt(liveAt: Date, _strategy: Strategy): Date {
  return new Date(liveAt.getTime() + 7 * DAY);
}
