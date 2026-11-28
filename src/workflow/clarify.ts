import { questionKb } from "../bot/keyboards.js";
import { callStructured } from "../llm/client.js";
import { CLARIFY_SYSTEM } from "../llm/prompts.js";
import { ClarifyResult, type ClarifyQuestion, type IntakeResult } from "../llm/schemas.js";
import type { Item } from "../types.js";
import { deps } from "./deps.js";
import { guard, transition } from "./machine.js";
import { runPricing } from "./price.js";

const MAX_QUESTIONS = 5;

const isColour = (s: string) => /colou?r/i.test(s);
/** Kinds of item eBay doesn't ask a colour for. */
const NO_COLOUR = /book|novel|magazine|video game|board game|card game|software|dvd|blu-?ray|compact disc|vinyl/i;

/**
 * eBay needs a colour for most items. Ask only when the photos didn't give one: drop a colour
 * question if they did, add one (first) if they didn't and the model forgot.
 */
export function colourQuestion(intake: IntakeResult | undefined, questions: ClarifyQuestion[]): ClarifyQuestion[] {
  const known = (intake?.key_specs ?? []).some((s) => isColour(s.name) && s.value.trim());
  const asked = (q: ClarifyQuestion) => isColour(q.id) || isColour(q.text);
  if (known) return questions.filter((q) => !asked(q));
  if (questions.some(asked) || NO_COLOUR.test(intake?.category ?? "")) return questions;
  return [{ id: "colour", text: "What colour is it?", options: ["Black", "White", "Silver", "Grey"] }, ...questions];
}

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
    questions = colourQuestion(
      intake,
      res.questions.map((q) => ({ ...q, options: q.options.slice(0, 4) })).filter((q) => q.options.length >= 2),
    ).slice(0, MAX_QUESTIONS);
    await store.updateItem(itemId, { attributes: { questions, answers: {} } });
    await store.addEvent(itemId, "questions", { questions });
  }
  await askNext(itemId);
}

/** Asks the next open question; when all are answered, goes to pricing. */
export async function askNext(itemId: string) {
  const { ui } = deps;
  const item = (await deps.store.getItem(itemId))!;
  if (item.state !== "CLARIFY") return;
  const questions = item.attributes.questions ?? [];
  const answers = item.attributes.answers ?? {};
  const qi = questions.findIndex((q) => answers[q.id] === undefined);
  if (qi >= 0) {
    const q = questions[qi];
    await ui.send(item.chatId, `${q.text} (${qi + 1}/${questions.length})`, questionKb(item.id, qi, q));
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

/**
 * Parses "120", "€120", "120.50", "120,50", "1,200", "1.200". Returns null for anything else,
 * including "1Mio" or "2k", so a typo never becomes a price.
 */
export function parsePrice(text: string): number | null {
  const t = text.trim().replace(/^(?:€|£|\$|eur|euro|gbp)\s*/i, "").replace(/\s*(?:€|£|eur|euro|euros|gbp)$/i, "").trim();
  let n: number;
  if (/^\d{1,3}(?:[.,]\d{3})+$/.test(t)) n = Number(t.replace(/[.,]/g, ""));
  else if (/^\d+(?:[.,]\d{1,2})?$/.test(t)) n = Number(t.replace(",", "."));
  else return null;
  return Number.isFinite(n) ? n : null;
}
