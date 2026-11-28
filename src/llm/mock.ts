/**
 * Canned Claude outputs for LLM_MOCK=true: offline testing and an emergency demo fallback.
 * Every message produced from these is ordinary bot output, so only use it for testing.
 */
export const MOCK_OUTPUTS: Record<string, unknown> = {
  intake: {
    brand: "Apple",
    model: "iPhone 13",
    category: "Mobile phone",
    product_name: "Apple iPhone 13",
    condition: "good",
    defects: ["light scratches on the frame"],
    accessories: [],
    key_specs: [{ name: "Colour", value: "Midnight" }],
    confidence: { brand: 0.95, model: 0.8, category: 0.95, condition: 0.7 },
    missing_info: ["storage capacity", "battery health", "carrier lock"],
  },
  clarify: {
    questions: [
      { id: "storage", text: "How much storage does it have?", options: ["128GB", "256GB", "512GB"] },
      { id: "works", text: "Does everything work (Face ID, camera)?", options: ["All works", "Minor issue", "Faulty"] },
      { id: "box", text: "What's included?", options: ["Phone only", "Phone + cable", "Phone + box", "Full box"] },
    ],
  },
  draft: {
    title: "Apple iPhone 13 128GB Midnight Unlocked Smartphone Good Condition",
    category_suggestion: "Mobile & Smart Phones",
    item_specifics: [
      { name: "Brand", value: "Apple" },
      { name: "Model", value: "Apple iPhone 13" },
      { name: "Storage Capacity", value: "128 GB" },
      { name: "Colour", value: "Midnight" },
    ],
    condition: "good",
    description:
      "I'm selling my iPhone 13 in Midnight. It works fine.\n\nWhat you get\n- Apple iPhone 13, 128GB, Midnight\n\nCondition\nIt's in good used condition. The screen is clean, and there are light scratches on the frame. Everything works, including Face ID and the cameras. The box and charger are not included.",
    search_keywords: ["iphone 13", "128gb", "unlocked"],
  },
  edit_text: {
    title: "Apple iPhone 13 128GB Midnight Unlocked - Good Condition",
    description: "I'm selling my iPhone 13 in Midnight.\n\nWhat you get\n- Apple iPhone 13, 128GB, Midnight, unlocked\n\nCondition\nGood used condition with light scratches on the frame. Phone only.",
  },
  traction: {
    action: "lower_price",
    new_title: null,
    reason: "It's getting views and a few watchers but no sale, so price looks like the blocker.",
  },
};
