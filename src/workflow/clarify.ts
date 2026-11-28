import { questionKb, strategyKb } from "../bot/keyboards.js";
import { config, currencySymbol, money } from "../config.js";
import { callStructured } from "../llm/client.js";
import { CLARIFY_SYSTEM } from "../llm/prompts.js";
import { ClarifyResult } from "../llm/schemas.js";
import type { Item, Strategy } from "../types.js";
import { deps } from "./deps.js";
import { guard, transition } from "./machine.js";
import { runPricing } from "./price.js";

const MAX_QUESTIONS = 3;

export async function startClarify(itemId: string) {
  const { store } = deps;
  const item = (await store.getItem(itemId))!;
  const intake = item.attributes.intake;
  let questions = item.attributes.questions;
  if (!questions) {
    const res = await callStructured({
      label: "clarify",
      schema: ClarifyResult,
      system: CLARIFY_SYSTEM,
      effort: "low",
      content: `Recognised from photos:\n${JSON.stringify(intake, null, 1)}\n\nSeller's note: ${item.attributes.sellerNote ?? "(none)"}`,
    });
    questions = res.questions
      .slice(0, MAX_QUESTIONS)
      .map((q) => ({ ...q, options: q.options.slice(0, 4) }))
      .filter((q) => q.options.length >= 2);
    await store.updateItem(itemId, { attributes: { questions, answers: {} } });
    await store.addEvent(itemId, "questions", { questions });
  }
  await askNext(itemId);
}

/** Asks the next open question; when all are answered, asks strategy, then minimum price, then prices. */
export async function askNext(itemId: string) {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  if (item.state !== "CLARIFY") return;
  const questions = item.attributes.questions ?? [];
  const answers = item.attributes.answers ?? {};
  const qi = questions.findIndex((q) => answers[q.id] === undefined);

  if (qi >= 0) {
    const q = questions[qi];
    await ui.send(item.chatId, `❓ ${q.text}  (${qi + 1}/${questions.length})`, questionKb(item.id, qi, q));
    return;
  }
  if (!item.strategy) {
    await ui.send(
      item.chatId,
      "How do you want to sell it?\n⚡ Quick sale: priced to go fast\n⚖️ Balanced: around the typical sold price\n💰 Max price: top of the market, may take longer",
      strategyKb(item.id),
    );
    return;
  }
  if (item.minPrice == null) {
    await store.updateItem(itemId, { attributes: { pending: { kind: "min_price" } } });
    await ui.send(
      item.chatId,
      `What's the lowest price you'd accept (in ${currencySymbol(config.EBAY_SITE)})? I'll never go below it.\nReply with a number, e.g. 120, or 0 for no minimum.`,
    );
    return;
  }
  await guard(itemId, "price", () => goToPricing(item));
}

async function goToPricing(item: Item) {
  await transition(item, "PRICE");
  await runPricing(item.id);
}

export async function answerQuestion(itemId: string, qi: number, answer: string) {
  const { store } = deps;
  const item = (await store.getItem(itemId))!;
  const q = item.attributes.questions?.[qi];
  if (!q || item.state !== "CLARIFY") return;
  await store.updateItem(itemId, { attributes: { answers: { ...item.attributes.answers, [q.id]: answer }, pending: null } });
  await store.addEvent(itemId, "answer", { question: q.text, answer });
  await askNext(itemId);
}

export async function askFreeAnswer(itemId: string, qi: number) {
  const { store, ui } = deps;
  const item = (await store.getItem(itemId))!;
  const q = item.attributes.questions?.[qi];
  if (!q) return;
  await store.updateItem(itemId, { attributes: { pending: { kind: "answer", questionId: q.id } } });
  await ui.send(item.chatId, `Type your answer: ${q.text}`);
}

export async function setStrategy(itemId: string, strategy: Strategy) {
  const { store } = deps;
  const item = (await store.getItem(itemId))!;
  await store.updateItem(itemId, { strategy });
  await store.updateUser(item.userId, { defaultStrategy: strategy });
  await store.addEvent(itemId, "strategy", { strategy });
  await askNext(itemId);
}

export async function setMinPrice(itemId: string, value: number) {
  const { store, ui } = deps;
  const item = await store.updateItem(itemId, { minPrice: value, attributes: { pending: null } });
  await store.addEvent(itemId, "min_price", { minPrice: value });
  await ui.send(item.chatId, value > 0 ? `Floor set to ${money(value)}. I'll never go below it.` : "No minimum set.");
  await askNext(itemId);
}

/** Parses "120", "€120", "120.50", "120,50". Returns null if not a price. */
export function parsePrice(text: string): number | null {
  const m = text.replace(/\s/g, "").match(/(\d+(?:[.,]\d{1,2})?)/);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n < 1_000_000 ? n : null;
}
