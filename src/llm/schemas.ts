import { z } from "zod";

export const CONDITIONS = ["new", "like new", "good", "fair", "poor"] as const;
export const Condition = z.enum(CONDITIONS);
export type Condition = z.infer<typeof Condition>;

const conf = z.number().describe("Confidence 0..1");

/** INTAKE: what Claude sees in the photos. */
export const IntakeResult = z.object({
  brand: z.string().nullable(),
  model: z.string().nullable(),
  category: z.string().describe("Short category guess, e.g. 'Mobile phone', 'Laptop', 'Jacket', 'Textbook'"),
  product_name: z.string().describe("Human-readable name, e.g. 'Apple iPhone 13'"),
  condition: Condition,
  defects: z.array(z.string()).describe("Visible defects; empty if none seen"),
  accessories: z.array(z.string()).describe("Accessories visible in the photos"),
  key_specs: z
    .array(z.object({ name: z.string(), value: z.string() }))
    .describe("Specs visible or confidently inferable (storage, size, colour, edition, ...)"),
  confidence: z.object({
    brand: conf,
    model: conf,
    category: conf,
    condition: conf,
  }),
  missing_info: z.array(z.string()).describe("Facts the photos cannot show that would change the price"),
});
export type IntakeResult = z.infer<typeof IntakeResult>;

/** CLARIFY: up to 3 short questions with tappable options. */
export const ClarifyQuestion = z.object({
  id: z.string().describe("short snake_case id, e.g. storage, works, box"),
  text: z.string(),
  options: z.array(z.string()).describe("2-4 short answers, 1-3 words each"),
});
export type ClarifyQuestion = z.infer<typeof ClarifyQuestion>;

export const ClarifyResult = z.object({
  questions: z.array(ClarifyQuestion).describe("0-3 questions, most price-relevant first"),
});
export type ClarifyResult = z.infer<typeof ClarifyResult>;

/** DRAFT: the eBay listing. Prices come from code, not from Claude. */
export const ListingDraft = z.object({
  title: z.string().describe("Max 80 characters, keyword-rich, no fluff, no ALL CAPS, no emojis"),
  category_suggestion: z.string().describe("eBay category path, e.g. 'Cell Phones & Smartphones'"),
  item_specifics: z.array(z.object({ name: z.string(), value: z.string() })),
  condition: Condition,
  description: z.string().describe("First-person seller description: short opening, 'What you get' bullets, 'Condition' paragraph. Plain text."),
  search_keywords: z.array(z.string()).describe("Keywords a buyer would search for"),
});
export type ListingDraft = z.infer<typeof ListingDraft> & { price: number; format: "FIXED_PRICE" };

export const TextEdit = z.object({
  title: z.string(),
  description: z.string(),
});
export type TextEdit = z.infer<typeof TextEdit>;

/** Repricing traction diagnosis. */
export const TractionDecision = z.object({
  action: z.enum(["lower_price", "rewrite_title"]),
  new_title: z.string().nullable().describe("Only when action is rewrite_title; max 80 characters"),
  reason: z.string().describe("One plain sentence for the seller, no emojis"),
});
export type TractionDecision = z.infer<typeof TractionDecision>;
