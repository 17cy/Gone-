import type { Locator, Page } from "playwright-core";

/*
 * Every eBay selector lives here. eBay's "Sell an item" flow changes often, so each field has
 * several candidates, most robust first (role/label/text), CSS last. The client tries them in order.
 */

export type Candidate = (p: Page) => Locator;

export const URLS = {
  start: (site: string) => `https://www.${site}/sl/prelist/suggest`,
  /** The listing form straight away, in a category we already know (skips search and condition pages). */
  // With the title eBay shows its "List faster" box (specifics read from the title), as after a search.
  addItem: (site: string, categoryId: string, title: string, conditionId?: string) =>
    `https://www.${site}/lstng?mode=AddItem&categoryId=${encodeURIComponent(categoryId)}&title=${encodeURIComponent(title)}` +
    (conditionId ? `&condition=${encodeURIComponent(conditionId)}` : ""),
  revise: (site: string, itemId: string) => `https://www.${site}/lstng?mode=ReviseItem&itemId=${itemId}`,
  item: (site: string, itemId: string) => `https://www.${site}/itm/${itemId}`,
  /** eBay's "end my listing early" page for one item. */
  // Listings are ended from My eBay > Active (each row has an "End listing" button). The old
  // EndingMyAuction page now shows "We looked everywhere!".
  activeListings: (site: string) => `https://www.${site}/mys/active`,
};

/** URL fragments that mean we got bounced to sign-in. */
export const SIGNIN_URL = /signin|\/ws\/eBayISAPI\.dll\?SignIn|accounts\.google\.|appleid\.apple\.|facebook\.com|login/i;

export const S = {
  signInMarker: [
    (p) => p.getByRole("heading", { name: /sign in/i }),
    (p) => p.getByRole("button", { name: /continue with (google|apple|facebook)/i }),
    (p) => p.getByPlaceholder(/email or username/i),
    (p) => p.locator("#userid, input[name='userid']"),
  ] as Candidate[],

  prelistSearch: [
    (p) => p.getByRole("combobox", { name: /tell us what you're selling|what are you selling|search/i }),
    (p) => p.getByPlaceholder(/tell us what you're selling|enter brand|keywords/i),
    (p) => p.getByLabel(/tell us what you're selling/i),
    (p) => p.locator("input[name='keywords'], input#s0-0-0-24-7-search-box, input[type='search']"),
  ] as Candidate[],

  prelistSearchSubmit: [
    (p) => p.getByRole("button", { name: /^search$|get started|^go$/i }),
    (p) => p.locator("button[type='submit']"),
  ] as Candidate[],

  /** Product match page: list without picking a catalogue product. */
  continueWithoutMatch: [
    (p) => p.getByRole("button", { name: /continue without (a )?match|continue without selecting|none of these match/i }),
    (p) => p.getByRole("link", { name: /continue without (a )?match|continue without selecting/i }),
    (p) => p.getByText(/continue without (a )?match/i),
  ] as Candidate[],

  /** Category suggestion radios (first one is eBay's best guess). */
  firstCategorySuggestion: [
    (p) => p.getByRole("radio").first(),
    (p) => p.locator("[data-testid*='category'] input[type='radio']").first(),
  ] as Candidate[],

  conditionOption: (label: RegExp): Candidate[] => [
    (p) => p.getByRole("radio", { name: label }),
    (p) => p.getByLabel(label),
    (p) => p.getByRole("button", { name: label }),
    (p) => p.getByText(label).first(),
  ],

  /** Only ever clicked after the sign-in check passed on the same page. */
  continueButton: [
    (p) => p.getByRole("button", { name: /^continue to listing$|^continue$|^done$/i }),
    (p) => p.getByRole("link", { name: /^continue to listing$/i }),
  ] as Candidate[],

  /** Marker that the full listing form is open. */
  listingForm: [
    (p) => p.getByRole("button", { name: /^list it$|^list item$/i }),
    (p) => p.getByLabel(/^item title$|^title$/i),
  ] as Candidate[],

  photoInput: [(p) => p.locator("input[type='file'][accept*='image'], input[type='file']").first()] as Candidate[],

  title: [
    (p) => p.getByLabel(/^item title$|^title$/i),
    (p) => p.getByRole("textbox", { name: /title/i }),
    (p) => p.locator("input[name='title']"),
  ] as Candidate[],

  /** Item specific by its name: text input, combobox or a button opening a menu. */
  specific: (name: string): Candidate[] => {
    // Exact name: "Brand" must not match the "Brand: Apple" checkbox in the List faster box.
    const re = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
    return [(p) => p.getByRole("textbox", { name: re }), (p) => p.getByRole("combobox", { name: re }), (p) => p.getByLabel(re)];
  },

  /** "Select all" in eBay's "List faster" box: accepts the specifics eBay read from the title. */
  specificsSelectAll: [
    (p) => p.getByRole("button", { name: /^select all$/i }),
    (p) => p.getByRole("link", { name: /^select all$/i }),
    (p) => p.getByText(/^select all$/i),
  ] as Candidate[],

  description: [
    (p) => p.frameLocator("iframe[title*='escription'], iframe#se-rte-frame__summary, iframe[id*='description']").locator("body"),
    (p) => p.getByRole("textbox", { name: /description/i }),
    (p) => p.locator("[contenteditable='true'][aria-label*='escription'], div[contenteditable='true']").first(),
    (p) => p.locator("textarea[name='description']"),
  ] as Candidate[],

  formatSelect: [
    (p) => p.getByLabel(/^format$/i),
    (p) => p.getByRole("combobox", { name: /format/i }),
    (p) => p.locator("select[name='format']"),
  ] as Candidate[],

  formatBuyItNow: [
    (p) => p.getByRole("option", { name: /buy it now|fixed price/i }),
    (p) => p.getByRole("radio", { name: /buy it now|fixed price/i }),
    (p) => p.getByRole("menuitemradio", { name: /buy it now|fixed price/i }),
  ] as Candidate[],

  price: [
    (p) => p.getByLabel(/^(buy it now )?price$|^item price$/i),
    (p) => p.getByRole("textbox", { name: /buy it now price|^price/i }),
    (p) => p.locator("input[name='price'], input[name='binPrice']"),
  ] as Candidate[],

  listIt: [
    (p) => p.getByRole("button", { name: /^list it$|^list item$|^list now$|^list with displayed fees$|^list for free$/i }),
  ] as Candidate[],

  reviseSave: [
    (p) => p.getByRole("button", { name: /^update$|^save( changes)?$|^revise( it)?$|^update listing$/i }),
  ] as Candidate[],

  /** Confirmation page markers. */
  listedConfirmation: [
    (p) => p.getByText(/your listing is (now )?live|congratulations|you've listed|item has been listed/i).first(),
  ] as Candidate[],
  listedItemLink: [(p) => p.locator("a[href*='/itm/']").first()] as Candidate[],
};

/** Our condition -> eBay condition labels to try, in order. */
/** Seen on ebay.ie (Nov 2026): New, New other (see details), Seller refurbished, Used, For parts or not working. */
export const CONDITION_LABELS: Record<string, RegExp[]> = {
  new: [/^new$|^brand new$|^new with tags$|^new with box$/i],
  // "like new" is a used item in excellent shape. eBay's "New other"/"Open box" mean unused: never pick those.
  "like new": [/^like new$|^used.*excellent|^excellent/i, /^used$|^pre-owned$/i],
  good: [/^used$|^pre-owned$/i, /^good/i, /^very good/i],
  fair: [/^used$|^pre-owned$/i, /^acceptable/i],
  poor: [/^for parts or not working$/i],
};

/**
 * eBay's standard condition ids, passed when opening the form directly. Some categories use other
 * ids; the form's condition is checked after loading and picked by label if it didn't take.
 */
export const CONDITION_IDS: Record<string, string> = { new: "1000", "like new": "3000", good: "3000", fair: "3000", poor: "7000" };

/**
 * Categories the scripted happy path covers. Others fail early with a clear message
 * (their flows ask for category-specific steps we haven't scripted).
 */
export const SUPPORTED_CATEGORY = /phone|smartphone|laptop|notebook|tablet|ipad|computer|book|textbook|clothing|clothes|jacket|coat|shirt|t-shirt|hoodie|jumper|sweater|dress|jeans|trousers|shoes|trainers|sneakers|headphone|earbud|console|game|camera|watch|speaker/i;
