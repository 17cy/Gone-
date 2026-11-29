/**
 * pnpm draft:sample <photo1.jpg> [photo2.jpg ...] [--note "text"] [--min 100] [--strategy balanced]
 * Runs INTAKE -> CLARIFY -> PRICE -> DRAFT without Telegram, auto-answering each question
 * with its first option, and prints every step. Needs ANTHROPIC_API_KEY.
 */
import { parseArgs } from "node:util";
import { config, money } from "../src/config.js";
import { callStructured, imageBlocks } from "../src/llm/client.js";
import { CLARIFY_SYSTEM, DRAFT_SYSTEM, INTAKE_SYSTEM } from "../src/llm/prompts.js";
import { ClarifyResult, IntakeResult, ListingDraft } from "../src/llm/schemas.js";
import { buildQuery, priceItem, pricingSummary } from "../src/pricing/index.js";
import { getStore } from "../src/store/index.js";
import type { Item, Strategy } from "../src/types.js";
import { draftInput, fitTitle } from "../src/workflow/draft.js";
import { intakeSummary } from "../src/workflow/intake.js";

const { positionals: photos, values } = parseArgs({
  allowPositionals: true,
  options: { note: { type: "string" }, min: { type: "string", default: "0" }, strategy: { type: "string", default: "balanced" } },
});
if (!photos.length) {
  console.error('Usage: pnpm draft:sample photo1.jpg [photo2.jpg ...] [--note "..."] [--min 100] [--strategy balanced]');
  process.exit(1);
}

console.log(`Model ${config.ANTHROPIC_MODEL}, ${photos.length} photo(s)\n`);
const intake = await callStructured({
  label: "intake",
  schema: IntakeResult,
  system: INTAKE_SYSTEM,
  effort: "medium",
  content: [...imageBlocks(photos), { type: "text", text: values.note ? `Seller's note: ${values.note}` : "Identify this item." }],
});
console.log("== INTAKE ==\n" + intakeSummary(intake) + "\n");

const { questions } = await callStructured({
  label: "clarify",
  schema: ClarifyResult,
  system: CLARIFY_SYSTEM,
  effort: "low",
  content: `Recognised from photos:\n${JSON.stringify(intake, null, 1)}`,
});
const answers: Record<string, string> = {};
console.log("== CLARIFY (auto-answering with the first option) ==");
for (const q of questions.slice(0, 3)) {
  answers[q.id] = q.options[0];
  console.log(`? ${q.text}  [${q.options.join(" | ")}]  -> ${q.options[0]}`);
}

const store = await getStore();
const query = buildQuery(intake, answers);
const pricing = await priceItem({ store, userId: "cli", query, condition: intake.condition, strategy: values.strategy as Strategy, minPrice: Number(values.min) });
console.log(`\n== PRICE ==\n${pricingSummary(pricing)}\n(${pricing.sourceNote})\n`);

const fake = { attributes: { intake, questions, answers, sellerNote: values.note ?? null, pricing } } as unknown as Item;
const out = await callStructured({ label: "draft", schema: ListingDraft, system: DRAFT_SYSTEM, effort: "low", content: draftInput(fake) });
console.log("== DRAFT ==");
console.log(`Title (${fitTitle(out.title).length}/80): ${fitTitle(out.title)}`);
console.log(`Price: ${money(pricing.startPrice)} Buy It Now · Condition: ${out.condition} · Category: ${out.category_suggestion}`);
console.log(`Specifics: ${out.item_specifics.map((s) => `${s.name}=${s.value}`).join(", ")}`);
console.log(`\n${out.description}`);
process.exit(0);
