import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { config } from "../config.js";
import { forgetCategory, recallCategory, rememberCategory } from "./categoryMemory.js";
import { CONDITION_IDS, CONDITION_LABELS, S, SIGNIN_URL, SUPPORTED_CATEGORY, URLS, type Candidate } from "./selectors.js";
import {
  LoggedOutError,
  MarketplaceError,
  UnsupportedCategoryError,
  type ListingStatus,
  type MarketplaceClient,
  type PublishInput,
  type PublishResult,
  type ReviseResult,
} from "./types.js";

const pause = (min = 80, max = 200) => new Promise((r) => setTimeout(r, min + Math.random() * (max - min)));

/**
 * Real eBay via Playwright over CDP, attached to a Chrome you started (`pnpm chrome`) and logged
 * into yourself. No login automation, no stealth plugins. One tab, one action at a time,
 * short waits, screenshots of the final check and errors in ./debug (every step with
 * EBAY_STEP_SCREENSHOTS=true). DRY_RUN stops before the final button.
 */
export class EbayBrowserClient implements MarketplaceClient {
  readonly name = "ebay-browser";
  private busy = false;

  private async withPage<T>(label: string, fn: (page: Page, shot: (name: string) => Promise<string>) => Promise<T>): Promise<T> {
    if (this.busy) throw new MarketplaceError("The browser is busy with another eBay action; try again in a minute.");
    this.busy = true;
    let browser: Browser | null = null;
    const dir = path.join("debug", `${new Date().toISOString().replace(/[:.]/g, "-")}-${label}`);
    fs.mkdirSync(dir, { recursive: true });
    let n = 0;
    let page: Page | null = null;
    const FULL = /^(review|error|confirmation|logged-out|missing-|revise|end)/;
    // Only the screenshots that matter (final check, errors, sign-out) unless step-by-step ones
    // are asked for: each one costs 100-300 ms.
    const everyStep = process.env.EBAY_STEP_SCREENSHOTS === "true";
    const shot = async (name: string) => {
      const file = path.join(dir, `${String(++n).padStart(2, "0")}-${name}.png`);
      const fullPage = FULL.test(name);
      if (!fullPage && !everyStep) return file;
      await page?.screenshot({ path: file, fullPage }).catch(() => page?.screenshot({ path: file }).catch(() => {}));
      return file;
    };
    try {
      try {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${config.CDP_PORT}`, { timeout: 8000 });
      } catch {
        throw new MarketplaceError(`Can't reach Chrome on port ${config.CDP_PORT}. Start it with "pnpm chrome" and log in to eBay there.`);
      }
      const context = browser.contexts()[0] ?? (await browser.newContext());
      page = await context.newPage();
      page.setDefaultTimeout(15_000);
      return await fn(page, shot);
    } catch (e) {
      if (e instanceof LoggedOutError || e instanceof MarketplaceError || e instanceof UnsupportedCategoryError) throw e;
      const file = await shot("error");
      throw new MarketplaceError(e instanceof Error ? e.message.split("\n")[0] : String(e), file);
    } finally {
      // Close only our tab; leave the user's Chrome and session running.
      await page?.close().catch(() => {});
      this.busy = false;
    }
  }

  /** First visible candidate, or null. */
  private async find(page: Page, candidates: Candidate[], timeout = 6000): Promise<Locator | null> {
    const deadline = Date.now() + timeout;
    do {
      for (const c of candidates) {
        const loc = c(page).first();
        if (await loc.isVisible().catch(() => false)) return loc;
      }
      await page.waitForTimeout(150);
    } while (Date.now() < deadline);
    return null;
  }

  /**
   * The description eBay will save is the hidden textarea, not the editor on screen. Stops if it
   * doesn't hold our text, so a listing never goes out with eBay's pre-filled description.
   */
  private async checkDescription(page: Page, text: string, shot: (n: string) => Promise<string>) {
    const field = page.locator("textarea[name='description']").first();
    if (!(await field.count().catch(() => 0))) return; // other layout: nothing to compare against
    const ent: Record<string, string> = { "&nbsp;": " ", "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" };
    const norm = (s: string) =>
      s.replace(/<[^>]*>/g, " ").replace(/&(nbsp|amp|quot|#39|lt|gt);/g, (m) => ent[m]).replace(/\s+/g, " ").trim().slice(0, 40);
    const want = norm(text);
    for (let i = 0; i < 6; i++) {
      if (norm(await field.inputValue().catch(() => "")) === want) return;
      await page.waitForTimeout(250);
    }
    throw new MarketplaceError("The description didn't stick in eBay's form (it still has eBay's own text).", await shot("missing-description-saved"));
  }

  private async need(page: Page, candidates: Candidate[], what: string, shot: (n: string) => Promise<string>, timeout = 8000) {
    const loc = await this.find(page, candidates, timeout);
    if (!loc) throw new MarketplaceError(`Couldn't find ${what} on the eBay page (layout may have changed).`, await shot(`missing-${what.replace(/\W+/g, "-")}`));
    return loc;
  }

  /**
   * Stops (and the bot pauses) on anything that looks like a sign-in page or a page off eBay.
   * We never click anything on such a page: login, 2FA and captchas are for the user only.
   */
  private async assertLoggedIn(page: Page, shot: (n: string) => Promise<string>) {
    const host = new URL(page.url()).hostname;
    const onEbay = host === `www.${config.EBAY_SITE}` || host.endsWith(`.${config.EBAY_SITE}`) || host === config.EBAY_SITE;
    // One quick look, no waiting: a sign-out shows in the address first, and the sign-in box is
    // checked once on the page as it is (waiting for it cost ~1.2 s per page when signed in).
    if (!onEbay || SIGNIN_URL.test(page.url()) || (await this.find(page, S.signInMarker, 0))) {
      throw new LoggedOutError(await shot("logged-out"));
    }
  }

  private async type(loc: Locator, text: string) {
    await loc.click();
    await loc.fill(text);
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const { draft } = input;
    const category = draft.category_suggestion;
    if (!SUPPORTED_CATEGORY.test(category) && !SUPPORTED_CATEGORY.test(draft.title)) {
      throw new UnsupportedCategoryError(
        `The eBay browser flow only supports phones, laptops, tablets, books, clothing, shoes, headphones, consoles and cameras so far. "${category}" isn't covered; use the mock marketplace for this item.`,
      );
    }
    if (!input.photoPaths.length) throw new MarketplaceError("eBay needs at least one photo.");

    return this.withPage("publish", async (page, shot) => {
      const site = config.EBAY_SITE;
      let conditionChosen = false;

      // 1. A kind of item listed before: open the form straight in its category (no search,
      //    no category/condition pages). Falls back to the search below if eBay doesn't show it.
      const known = recallCategory(site, draft.category_suggestion);
      let direct = false;
      if (known) {
        await page.goto(URLS.addItem(site, known.id, draft.title.slice(0, 80), CONDITION_IDS[draft.condition]), { waitUntil: "domcontentloaded" });
        await this.assertLoggedIn(page, shot);
        direct = Boolean(await this.find(page, S.listingForm, 8000));
        if (direct) conditionChosen = await this.formConditionMatches(page, draft.condition);
        console.log(
          `[ebay] straight to the form in "${known.name}": ${direct ? `ok, condition ${conditionChosen ? "set" : "to pick on the form"}` : "not shown, using the search"}`,
        );
        if (!direct) forgetCategory(site, draft.category_suggestion);
      }

      if (!direct) {
        // 1b. Start "Sell an item"
        await page.goto(URLS.start(site), { waitUntil: "domcontentloaded" });
        await pause();
        await this.assertLoggedIn(page, shot);
        await shot("start");

        // 2. Search for the product/category
        const search = await this.need(page, S.prelistSearch, "the 'what are you selling' box", shot);
        await this.type(search, draft.title.slice(0, 70));
        const submit = await this.find(page, S.prelistSearchSubmit, 2000);
        if (submit) await submit.click();
        else await search.press("Enter");
        await page.waitForLoadState("domcontentloaded");
        await pause(250, 400);
        await this.assertLoggedIn(page, shot);
        await shot("search");

        // 3. Skip catalogue match / pick suggested category / pick condition, until the form opens.
        // One check for everything that can be on screen, a few times a second, instead of waiting
        // for each possibility in turn (that cost up to ~8 s per page).
        for (let i = 0; i < 6; i++) {
          await this.assertLoggedIn(page, shot);
          const t0 = Date.now();
          const state = await this.prelistState(page, draft.condition);
          console.log(`[ebay] page ${i}: ${state ?? "unknown"} (seen after ${Date.now() - t0} ms)`);
          if (state === "form" || state === null) break; // null: the form check below reports it
          // The category dialog first: it covers the page, so links behind it can't be clicked.
          if (state === "category" && (await this.pickCategory(page, draft, 500))) {
            await shot(`category-${i}`);
            continue;
          }
          if (state === "nomatch") {
            const noMatch = await this.find(page, S.continueWithoutMatch, 0);
            if (noMatch) {
              await noMatch.click();
              await pause();
              await shot(`no-match-${i}`);
              continue;
            }
          }
          if (state === "condition") conditionChosen ||= await this.pickCondition(page, draft.condition, 0);
          else {
            const cat = await this.find(page, S.firstCategorySuggestion, 0);
            if (cat) await cat.check().catch(() => cat.click());
          }
          await pause();
          const cont = await this.find(page, S.continueButton, 2000);
          if (cont) await cont.click();
          await page.waitForLoadState("domcontentloaded");
          await pause(250, 400);
          await shot(`prelist-${i}`);
        }
        await this.assertLoggedIn(page, shot);
        await this.need(page, S.listingForm, "the listing form", shot, 15_000);

        // Remember this kind of item's category for next time.
        const cat = await this.formCategory(page);
        if (cat) {
          rememberCategory(site, draft.category_suggestion, cat);
          console.log(`[ebay] remembered category "${cat.name}" (${cat.id}) for "${draft.category_suggestion}"`);
        }
      }
      await shot("form");

      // 4. Photos
      const fileInput = S.photoInput[0](page);
      // Uploads continue in the background while the text fields are filled.
      await fileInput.setInputFiles(input.photoPaths.slice(0, 12).map((p) => path.resolve(p)));
      const uploadStarted = Date.now();

      // 5. Title
      await this.type(await this.need(page, S.title, "the title field", shot), draft.title);

      // 6. Item specifics. eBay's "List faster" box offers specifics read from the title: accept them all.
      const selectAll = await this.find(page, S.specificsSelectAll, 1500);
      if (selectAll) {
        await selectAll.click().catch(() => {});
        await pause(300, 450);
      }
      // Then the draft's specifics: eBay's dropdowns first, plain text fields otherwise. A field we can't
      // handle never stops the run here; required ones left empty are checked below.
      for (const spec of draft.item_specifics.slice(0, 12)) {
        try {
          if (await this.fillDropdownSpecific(page, spec.name, spec.value)) continue;
          const field = await this.find(page, S.specific(spec.name), 250);
          if (!field) continue;
          const info = await field.evaluate((el) => ({ tag: el.tagName.toLowerCase(), type: (el as HTMLInputElement).type ?? "" })).catch(() => null);
          if (!info || (info.tag !== "input" && info.tag !== "textarea")) continue;
          if (info.tag === "input" && !["text", "search", ""].includes(info.type)) continue;
          if (await field.inputValue().catch(() => "")) continue; // already filled (e.g. by Select all)
          await this.type(field, spec.value);
          await field.press("Escape").catch(() => {});
        } catch (e) {
          console.warn(`[ebay] skipped item specific "${spec.name}": ${e instanceof Error ? e.message.split("\n")[0] : e}`);
        }
      }
      await shot("specifics");
      // eBay refuses the listing with a required detail empty: stop with a clear message instead.
      let missing = await this.emptyRequiredSpecifics(page);
      // Before giving up, look for each one in everything else we know ("Storage" -> "Storage Capacity").
      if (missing.length) {
        const known = [...draft.item_specifics, ...(input.knownFacts ?? [])];
        let filledAny = false;
        for (const name of missing) {
          const value = knownValueFor(name, known);
          if (!value) continue;
          try {
            if (await this.fillDropdownSpecific(page, name, value)) filledAny = true;
          } catch (e) {
            console.warn(`[ebay] couldn't fill "${name}" with "${value}": ${e instanceof Error ? e.message.split("\n")[0] : e}`);
          }
        }
        if (filledAny) missing = await this.emptyRequiredSpecifics(page);
      }
      if (missing.length) {
        console.log(`[ebay] required details still empty: ${missing.join(", ")}`);
        if (!config.DRY_RUN) {
          const err = await shot("missing-specifics");
          throw new MarketplaceError(`eBay needs ${listWords(missing)} for this item, and I don't know ${missing.length === 1 ? "it" : "them"} yet.`, err);
        }
      }

      // 7. Condition on the form (if it wasn't asked before)
      if (!conditionChosen) await this.pickCondition(page, draft.condition);
      await this.closeConditionDialog(page, draft.condition);

      // 8. Description
      const desc = await this.need(page, S.description, "the description editor", shot);
      await desc.click();
      await desc.fill(draft.description).catch(async () => {
        // Rich-text editors refuse fill(): select all and insert the text in one go, like a paste.
        await page.keyboard.press("Control+A");
        await page.keyboard.insertText(draft.description);
      });
      // eBay copies the editor into the field it saves only when the editor loses focus.
      // Without this, the listing keeps eBay's pre-filled description (the title).
      await page.keyboard.press("Tab");
      await this.checkDescription(page, draft.description, shot);
      await shot("description");

      // 9. Format: Buy It Now
      const fmt = await this.find(page, S.formatSelect, 1500);
      const fmtText = fmt
        ? await fmt.evaluate((el) => (el as HTMLSelectElement).selectedOptions?.[0]?.textContent ?? el.textContent ?? "").catch(() => "")
        : "";
      if (fmt && !/buy it now/i.test(fmtText)) {
        const tag = await fmt.evaluate((el) => el.tagName.toLowerCase()).catch(() => "");
        if (tag === "select") await fmt.selectOption({ label: "Buy It Now" }).catch(() => {});
        else {
          await fmt.click().catch(() => {});
          const bin = await this.find(page, S.formatBuyItNow, 1500);
          if (bin) await bin.click();
          else await page.keyboard.press("Escape").catch(() => {}); // never leave the menu open over the price
        }
        await pause();
      }

      // 10. Price
      await this.type(await this.need(page, S.price, "the price field", shot), draft.price.toFixed(2));
      await shot("price");

      // 11. Delivery: postage (Economy SDS Courier, buyer pays a fixed cost), collection, or both.
      const deliveryOk = await this.fillDelivery(page, input.delivery ?? "post", input.postageCost ?? config.POSTAGE_COST);
      console.log(`[ebay] delivery: ${input.delivery ?? "post"} ${deliveryOk ? "set" : "NOT confirmed"}`);
      if (!deliveryOk && !config.DRY_RUN) {
        await shot("error-delivery");
        throw new MarketplaceError("I couldn't set the delivery options on eBay, so I didn't list it.");
      }
      await shot("delivery");

      // 11b. Item location: eBay refuses to list without a town/postcode and doesn't keep it between listings.
      if (config.ITEM_CITY || config.ITEM_POSTCODE) {
        const located = await this.fillItemLocation(page, config.ITEM_CITY ?? "", config.ITEM_POSTCODE ?? "");
        console.log(`[ebay] item location: ${located ? "set" : "NOT confirmed"}`);
        if (!located && !config.DRY_RUN) {
          const err = await shot("error-location");
          throw new MarketplaceError("I couldn't set the item location on eBay, so I didn't list it.", err);
        }
      } else console.log("[ebay] item location: not configured (ITEM_CITY / ITEM_POSTCODE)");

      const photos = Math.min(input.photoPaths.length, 12);
      const upload = await this.waitForPhotos(page, photos, uploadStarted);
      const uploaded = upload === true;
      console.log(
        `[ebay] photos: ${uploaded ? `${photos} uploaded` : typeof upload === "string" ? `refused (${upload})` : "upload not confirmed"} after ${Date.now() - uploadStarted} ms`,
      );
      // Never list with photos missing or still uploading: the listing could go live without them.
      if (!uploaded && !config.DRY_RUN) {
        const err = await shot("error-photos");
        throw new MarketplaceError(
          typeof upload === "string"
            ? `eBay refused a photo: ${upload}. Send a bigger, clearer photo and try again.`
            : "eBay didn't confirm the photos finished uploading within 20 seconds, so I didn't list it.",
          err,
        );
      }
      await this.checkDescription(page, draft.description, shot);
      const review = await shot("review");

      if (config.DRY_RUN) {
        return {
          listingId: `DRYRUN-${Date.now().toString(36).toUpperCase()}`,
          url: page.url(),
          simulated: true,
          screenshotPath: review,
          note: "Dry run: form filled, final button not clicked.",
        };
      }

      // 12. List it
      const listIt = await this.need(page, S.listIt, "the 'List it' button", shot);
      await pause(800, 1500);
      await listIt.click();
      await page.waitForLoadState("domcontentloaded");
      await this.assertLoggedIn(page, shot);
      // Either the confirmation, or eBay's red "something is missing or invalid" box with the fields it wants.
      let ok = null;
      let refused: string | null = null;
      let verify = false;
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && !ok && !refused && !verify) {
        ok = await this.find(page, S.listedConfirmation, 0);
        // eBay's one-time seller identity check (name, address, phone, date of birth). Only the
        // account owner may fill it in, so we stop and say so instead of waiting it out.
        if (!ok)
          verify = await page
            .evaluate(() => /confirm account details/i.test(document.body.innerText) && /government-issued id/i.test(document.body.innerText))
            .catch(() => false);
        if (verify) break;
        if (!ok)
          refused = await page
            .evaluate(() => {
              const t = document.body.innerText;
              const m = t.match(/(?:something is missing or invalid|please fix any issues)[^\n]*\n((?:[^\n]{1,60}\n){0,5})/i);
              if (!m) return null;
              // The fields eBay links to sit between the message and the form's "Complete your listing" heading.
              const lines = m[1].split("\n").map((s) => s.trim()).filter(Boolean);
              const end = lines.findIndex((s) => /^complete your listing$/i.test(s));
              const fields = (end >= 0 ? lines.slice(0, end) : lines.slice(0, 3)).filter((s) => !/^[A-Z &]+$/.test(s));
              return fields.length ? fields.join(", ") : "something on the form";
            })
            .catch(() => null);
        if (!ok && !refused) await page.waitForTimeout(500);
      }
      const done = await shot("confirmation");
      if (verify)
        throw new MarketplaceError(
          "eBay wants you to confirm your account details once before anything can be listed (name, address, phone, date of birth, as on your ID). Please finish that page yourself in the bot's Chrome window, then tap Retry. Nothing was listed.",
          done,
        );
      if (refused) throw new MarketplaceError(`eBay refused the listing. It says this is missing or invalid: ${refused}. Nothing was listed.`, done);
      if (!ok) throw new MarketplaceError("eBay didn't show a confirmation. It may need extra info (check the screenshot).", done);
      const link = await this.find(page, S.listedItemLink, 3000);
      const href = (await link?.getAttribute("href")) ?? page.url();
      const id = href.match(/\/itm\/(?:[^/]+\/)?(\d{9,})/)?.[1] ?? page.url().match(/(\d{12})/)?.[1];
      if (!id) throw new MarketplaceError("Listed, but I couldn't read the item number. Check My eBay.", done);
      return { listingId: id, url: URLS.item(site, id), simulated: false, screenshotPath: done };
    });
  }

  /**
   * What the page between the search and the form is showing, checked all at once until one
   * appears: the listing form, the category dialog, "continue without match", condition
   * choices, or just a Continue button. Null if none shows up.
   */
  private async prelistState(page: Page, condition: string, timeout = 10_000): Promise<"form" | "category" | "nomatch" | "condition" | "continue" | null> {
    const dialog = () => page.getByRole("dialog").filter({ hasText: /suggested/i }).filter({ hasText: /categor/i }).first();
    const visible = async (cands: Candidate[]) => {
      for (const c of cands) if (await c(page).first().isVisible().catch(() => false)) return true;
      return false;
    };
    const condCands = (CONDITION_LABELS[condition] ?? CONDITION_LABELS.good).flatMap((re) => S.conditionOption(re));
    const deadline = Date.now() + timeout;
    let settled = false;
    do {
      if (await dialog().isVisible().catch(() => false)) return "category";
      if (await visible(S.listingForm)) return "form";
      let found: "nomatch" | "condition" | "continue" | null = null;
      if (await visible(S.continueWithoutMatch)) found = "nomatch";
      else if (await visible(condCands)) found = "condition";
      else if (await visible(S.continueButton)) found = "continue";
      if (found) {
        // The category dialog can open a moment after the page: look once more before acting.
        if (settled) return found;
        settled = true;
        await page.waitForTimeout(350);
        continue;
      }
      await page.waitForTimeout(200);
    } while (Date.now() < deadline);
    return null;
  }

  /**
   * Waits until eBay's photo counter shows all photos ("3/25") with no upload still in progress,
   * instead of a fixed 4 s. At least 1.5 s after the upload started, at most 20 s.
   */
  /** True when every photo is on eBay's image server; eBay's reason if it refused one; false on timeout. */
  private async waitForPhotos(page: Page, count: number, started: number): Promise<boolean | string> {
    const deadline = started + 20_000;
    while (Date.now() < deadline) {
      // "1 photo failed to upload" with the reason under the photo, e.g. "Must be over 500 pixels wide".
      const refused = await page
        .evaluate(() => {
          const t = document.body.innerText;
          if (!/photos? failed to upload/i.test(t)) return null;
          return t.match(/\n(Must be [^\n]{3,80})\n/i)?.[1]?.trim() ?? "it failed to upload";
        })
        .catch(() => null);
      if (refused) return refused;
      const done =
        Date.now() - started >= 300 &&
        (await page
          .evaluate((n) => {
            // The "n/25" counter goes up as soon as a file is picked, before it has uploaded. A thumbnail
            // is only done once it shows the photo from eBay's image server.
            const thumbs = document.querySelectorAll(".uploader-thumbnails-ux__thumbnail");
            if (thumbs.length) {
              const ready = [...document.querySelectorAll(".uploader-thumbnails-ux__image")].filter((el) =>
                /ebayimg\.com/.test((el as HTMLElement).style.backgroundImage),
              ).length;
              return ready >= n;
            }
            // Unknown layout: fall back to the counter.
            const counted = new RegExp(`(^|\\s)${n}\\s*/\\s*2[45](\\s|$)`).test(document.body.innerText);
            return counted && !document.querySelector("[role='progressbar']");
          }, count)
          .catch(() => false));
      if (done) return true;
      await page.waitForTimeout(200);
    }
    return false;
  }

  /**
   * The category the open listing form is in: its id from the page source and its name from the
   * "Item category" section ("Apple Laptops"). Null if either can't be read.
   */
  private async formCategory(page: Page): Promise<{ id: string; name: string } | null> {
    return page
      .evaluate(() => {
        const id = document.documentElement.outerHTML.match(/categor(?:y|ies)Id["'=:\s]+["']?(\d{2,8})/i)?.[1];
        const text = document.body.innerText;
        const at = text.search(/ITEM CATEGORY/i);
        const lines = at >= 0 ? text.slice(at, at + 400).split("\n").map((l) => l.trim()).filter(Boolean) : [];
        const edit = lines.findIndex((l) => /^edit$/i.test(l));
        const name = edit >= 0 ? lines[edit + 1] : undefined;
        return id && name ? { id, name } : null;
      })
      .catch(() => null);
  }

  /**
   * The form's Delivery section. Picks the card (postage only / postage and local collection /
   * local collection only); for postage also Economy SDS Courier, "Buyer pays" and the cost.
   * Returns true only when the form shows what was asked for.
   */
  private async fillDelivery(page: Page, delivery: "post" | "both" | "collect", cost: number): Promise<boolean> {
    try {
      const card = { post: /^postage only$/i, both: /^postage and local collection$/i, collect: /^local collection only$/i }[delivery];
      // The section can show grey placeholders for a while (it reloads after item specifics change,
      // and may only load once on screen): bring the heading into view, then wait for the cards.
      await page.getByText(/^DELIVERY$/).first().scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      const cardEl = page.getByText(card).first();
      const t0 = Date.now();
      await cardEl.waitFor({ state: "visible", timeout: 15_000 });
      if (Date.now() - t0 > 1000) console.log(`[ebay] delivery section loaded after ${Date.now() - t0} ms`);
      await cardEl.scrollIntoViewIfNeeded({ timeout: 5000 });
      await cardEl.click();
      await pause(250, 400);
      if (delivery === "collect") {
        // eBay redraws the section (grey placeholders first). Done when "Item location" is back and
        // there is no postage section.
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const t = await page.evaluate(() => document.body.innerText).catch(() => "");
          if (/\nItem location\n/i.test(t) && !/\nDomestic postage\n/i.test(t)) return true;
          await page.waitForTimeout(200);
        }
        return false;
      }

      await page.getByText(/^Economy SDS Courier$/).first().click({ timeout: 5000 });
      await pause();
      const buyerPays = page.getByRole("button", { name: /^buyer pays$/i }).or(page.getByText(/^buyer pays$/i)).first();
      await buyerPays.click({ timeout: 3000 }).catch(() => {});
      await pause();

      await page.getByText(/^Edit postage cost$/).first().click({ timeout: 5000 });
      const dialog = page.getByRole("dialog").filter({ hasText: /postage cost/i }).last();
      const box = (await dialog.getByRole("textbox").first().isVisible({ timeout: 3000 }).catch(() => false))
        ? dialog.getByRole("textbox").first()
        : page.locator("input[id*='@dialog'][id*='se-textbox']").last();
      await box.waitFor({ state: "visible", timeout: 5000 });
      await box.fill(cost.toFixed(2));
      await pause();
      const save = dialog.getByRole("button", { name: /^save$/i }).or(page.getByRole("button", { name: /^save$/i })).first();
      await save.click({ timeout: 3000 });
      await pause(300, 450);

      // The summary under "The buyer will pay:" must now show the cost.
      const shown = await page.evaluate(() => document.body.innerText.match(/The buyer will pay:\s*([^\n]*\n?[^\n]*)/i)?.[1] ?? "").catch(() => "");
      const digits = shown.replace(/[^\d.,]/g, "").replace(",", ".");
      const econChosen = await page
        .evaluate(() => {
          const label = [...document.querySelectorAll(".se-shipping-service-card-content__label")].find((e) => /economy sds courier/i.test(e.textContent ?? ""));
          const btn = label?.closest("button");
          return btn ? btn.getAttribute("aria-pressed") !== "false" : true;
        })
        .catch(() => true);
      return Number(digits) === cost && econChosen;
    } catch (e) {
      console.warn(`[ebay] delivery: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
      return false;
    }
  }

  /**
   * An item specific that eBay shows as a dropdown (button name="attributes.<Name>"): open it, type
   * the value in its search box, pick the exact option or keep the typed value. False if there is
   * no such dropdown; true if it ends up filled (or already was).
   */
  private async fillDropdownSpecific(page: Page, name: string, value: string): Promise<boolean> {
    const btn = page.locator(`button[name="attributes.${name.replace(/["\\]/g, "\\$&")}"]`).first();
    if (!(await btn.count())) return false;
    const filled = async () => Boolean((await btn.textContent().catch(() => ""))?.trim());
    if (await filled()) return true;
    await btn.scrollIntoViewIfNeeded({ timeout: 3000 });
    await btn.click({ timeout: 3000 });
    await page.locator("input[name^='search-box-attributes']:focus").first().waitFor({ state: "visible", timeout: 2000 });
    await page.keyboard.type(value.slice(0, 65), { delay: 15 });
    const exact = new RegExp(`^\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
    const opt = page.getByRole("menuitemradio", { name: exact }).first();
    if (await opt.waitFor({ state: "visible", timeout: 900 }).then(() => true).catch(() => false)) await opt.click();
    else await page.keyboard.press("Enter"); // "Search or enter your own": keep the typed value
    await pause();
    if ((await btn.getAttribute("aria-expanded").catch(() => null)) === "true") await page.keyboard.press("Escape");
    const ok = await filled();
    console.log(`[ebay] specific ${name}: ${ok ? "set" : "not set"}`);
    return ok;
  }

  /** Names of the "Required" item specifics (above "Additional (optional)") that are still empty. */
  private async emptyRequiredSpecifics(page: Page): Promise<string[]> {
    return page
      .evaluate(() => {
        const marker = [...document.querySelectorAll("h2,h3,h4,div,span,p")].find((e) => /^Additional\s*\(optional\)$/i.test((e.textContent ?? "").trim()));
        if (!marker) return [];
        return [...document.querySelectorAll("button[name^='attributes.']")]
          .filter((b) => b.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING)
          .filter((b) => !(b.textContent ?? "").trim())
          .map((b) => (b.getAttribute("name") ?? "").replace(/^attributes\./, ""));
      })
      .catch(() => []);
  }

  /**
   * "Delivery info" > Item location: City and Postcode from the settings, then Done. Checks the box
   * shows the city afterwards (the summary card on the form doesn't display it).
   */
  private async fillItemLocation(page: Page, city: string, postcode: string): Promise<boolean> {
    try {
      const dialog = page.getByRole("dialog").filter({ hasText: /item location/i }).last();
      const open = async () => {
        const row = page.getByText(/^Item location$/).first();
        await row.scrollIntoViewIfNeeded({ timeout: 5000 });
        await row.click({ timeout: 5000 });
        await dialog.waitFor({ state: "visible", timeout: 5000 });
      };
      await open();
      const cityBox = dialog.getByLabel(/^city$/i).first();
      if (!(await cityBox.isVisible().catch(() => false))) {
        await dialog.getByText("Edit", { exact: true }).first().click({ timeout: 3000 });
        await cityBox.waitFor({ state: "visible", timeout: 3000 });
      }
      if (city) await cityBox.fill(city);
      if (postcode) await dialog.getByLabel(/^post\s?code$/i).first().fill(postcode);
      await pause();
      await dialog.getByRole("button", { name: /^done$/i }).click({ timeout: 3000 });
      await pause(300, 450);

      // Check: reopen and read the saved location.
      await open();
      const shown = await dialog.innerText().catch(() => "");
      await dialog.getByRole("button", { name: /^done$/i }).click({ timeout: 3000 }).catch(() => page.keyboard.press("Escape"));
      await pause();
      const want = (city || postcode).toLowerCase();
      return shown.toLowerCase().includes(want);
    } catch (e) {
      console.warn(`[ebay] item location: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
      await page.keyboard.press("Escape").catch(() => {});
      return false;
    }
  }

  /** The form already shows the right condition (e.g. from the condition id in the URL). */
  private async formConditionMatches(page: Page, condition: string): Promise<boolean> {
    const shown = await page
      .evaluate(() => {
        const m = document.body.innerText.match(/Item condition\s*\n\s*([^\n]+)/i);
        return m ? m[1].trim() : "";
      })
      .catch(() => "");
    return Boolean(shown) && (CONDITION_LABELS[condition] ?? CONDITION_LABELS.good).some((re) => re.test(shown));
  }

  private async pickCondition(page: Page, condition: string, timeout = 700): Promise<boolean> {
    for (const re of CONDITION_LABELS[condition] ?? CONDITION_LABELS.good) {
      const opt = await this.find(page, S.conditionOption(re), timeout);
      if (opt) {
        await opt.click().catch(() => {});
        await pause();
        return true;
      }
    }
    return false;
  }

  /**
   * eBay's "Category" dialog (shown when the title is ambiguous). Picks the suggested category
   * closest to the draft's category and title, avoiding "Accessories"/"Parts"/"Other" unless
   * the item is one, then presses Done. Returns false if the dialog isn't open.
   */
  private async pickCategory(page: Page, draft: PublishInput["draft"], timeout = 2500): Promise<boolean> {
    const dialog = page.getByRole("dialog").filter({ hasText: /suggested/i }).filter({ hasText: /categor/i }).first();
    // The dialog can take a moment to open after the search.
    if (!(await dialog.waitFor({ state: "visible", timeout }).then(() => true).catch(() => false))) return false;
    const cards = dialog.locator(".category-picker__suggested-section button");
    const rows = (await cards.count().catch(() => 0)) ? cards : dialog.getByText(/ > /);
    const texts = (await rows.allTextContents().catch(() => [])).map((t) => t.trim());
    if (!texts.length) return false;
    const want = `${draft.category_suggestion} ${draft.title}`.toLowerCase();
    const wantWords = new Set(want.split(/[^a-z0-9]+/).filter((w) => w.length > 2));
    const score = (t: string) => {
      const ws = t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
      let s = ws.filter((w) => wantWords.has(w) || [...wantWords].some((x) => x.startsWith(w) || w.startsWith(x))).length;
      for (const bad of ["accessor", "part", "other", "spare", "case", "cover"]) if (t.toLowerCase().includes(bad) && !want.includes(bad)) s -= 5;
      return s;
    };
    const best = texts.map((t, i) => ({ t, i, s: score(t) })).sort((a, b) => b.s - a.s || a.i - b.i)[0];
    console.log(`[ebay] category dialog: picked "${best.t}" from ${texts.length} suggestion(s)`);
    await rows.nth(best.i).click();
    await pause();
    await dialog.getByRole("button", { name: /^done$/i }).first().click({ timeout: 5000 }).catch(() => {});
    await page.waitForLoadState("domcontentloaded");
    await pause(250, 400);
    return true;
  }

  /**
   * On the listing form, clicking the condition opens an "Item condition" dialog that blocks
   * the rest of the page. Pick our condition inside it, then press Done (Escape as fallback).
   */
  private async closeConditionDialog(page: Page, condition: string) {
    const dialog = page.getByRole("dialog").filter({ hasText: /item condition/i }).first();
    if (!(await dialog.isVisible().catch(() => false))) return;
    for (const re of CONDITION_LABELS[condition] ?? CONDITION_LABELS.good) {
      const radio = dialog.getByRole("radio", { name: re }).first();
      if (await radio.isVisible().catch(() => false)) {
        await radio.check().catch(() => radio.click().catch(() => {}));
        break;
      }
    }
    await pause();
    await dialog.getByRole("button", { name: /^done$/i }).first().click({ timeout: 3000 }).catch(() => {});
    await pause();
    if (await dialog.isVisible().catch(() => false)) await page.keyboard.press("Escape").catch(() => {});
    await pause();
  }

  async revisePrice(listingId: string, newPrice: number): Promise<ReviseResult> {
    if (listingId.startsWith("DRYRUN-") || listingId.startsWith("MOCK-")) return { simulated: true };
    return this.withPage("revise", async (page, shot) => {
      await page.goto(URLS.revise(config.EBAY_SITE, listingId), { waitUntil: "domcontentloaded" });
      await pause();
      await this.assertLoggedIn(page, shot);
      await this.type(await this.need(page, S.price, "the price field", shot, 15_000), newPrice.toFixed(2));
      const review = await shot("revise-price");
      if (config.DRY_RUN) return { simulated: true, screenshotPath: review };
      await (await this.need(page, S.reviseSave, "the save/update button", shot)).click();
      await page.waitForLoadState("domcontentloaded");
      await pause(1500, 2500);
      return { simulated: false, screenshotPath: await shot("revised") };
    });
  }

  async reviseTitle(listingId: string, newTitle: string): Promise<ReviseResult> {
    if (listingId.startsWith("DRYRUN-") || listingId.startsWith("MOCK-")) return { simulated: true };
    return this.withPage("revise-title", async (page, shot) => {
      await page.goto(URLS.revise(config.EBAY_SITE, listingId), { waitUntil: "domcontentloaded" });
      await pause();
      await this.assertLoggedIn(page, shot);
      await this.type(await this.need(page, S.title, "the title field", shot, 15_000), newTitle);
      const review = await shot("revise-title");
      if (config.DRY_RUN) return { simulated: true, screenshotPath: review };
      await (await this.need(page, S.reviseSave, "the save/update button", shot)).click();
      await pause(1500, 2500);
      return { simulated: false, screenshotPath: await shot("revised") };
    });
  }

  /**
   * Ends a live listing early on eBay's "end my listing" page, then checks the item page says it has
   * ended. Only called after the seller confirmed /unlist twice. Throws if the end isn't confirmed,
   * so the item is never listed twice.
   */
  async endListing(listingId: string): Promise<ReviseResult> {
    if (listingId.startsWith("DRYRUN-") || listingId.startsWith("MOCK-")) return { simulated: true };
    return this.withPage("end", async (page, shot) => {
      const site = config.EBAY_SITE;
      const mark = `Item number: ${listingId}`;
      const openActive = async () => {
        await page.goto(URLS.activeListings(site), { waitUntil: "domcontentloaded" });
        await this.assertLoggedIn(page, shot);
        // The rows draw after the page loads; "Item number" text means they are there (or none are).
        await page.getByText(/item number:|you don't have any|no active/i).first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
      };
      const isActive = async () => (await page.evaluate(() => document.body.innerText).catch(() => "")).includes(mark);

      await openActive();
      if (!(await isActive())) {
        throw new MarketplaceError(`I can't find item ${listingId} in your active eBay listings. It may have ended or sold already. Check My eBay.`, await shot("missing-active-row"));
      }
      // The innermost block that holds both this item number and an "End listing" item is its row.
      // "End listing" sits in the row's actions menu, hidden until the menu is opened.
      const endBtnName = { name: /^end listing$/i };
      const endText = /^\s*end listing\s*$/i;
      const row = page
        .locator("li, tr, div")
        .filter({ hasText: mark })
        .filter({ has: page.locator("button, [role='menuitem']", { hasText: endText }) })
        .last();
      const rowBtn = row.locator("button, [role='menuitem']", { hasText: endText }).first();
      if (!(await rowBtn.count())) throw new MarketplaceError("Couldn't find 'End listing' for this item on My eBay (layout may have changed).", await shot("missing-end-button"));
      if (!(await rowBtn.isVisible())) {
        // The row's "More options" chevron opens it.
        await row.locator("button[aria-label^='More options' i], .fake-menu-button__button, button[aria-expanded='false']").first().click();
        await rowBtn.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
      }
      if (!(await rowBtn.isVisible())) throw new MarketplaceError("Couldn't open this item's actions menu on My eBay (layout may have changed).", await shot("missing-end-menu"));
      await rowBtn.click();
      // eBay asks "Are you sure you want to end this listing?" with Cancel / End listing.
      const dialog = page.getByRole("dialog").filter({ hasText: /end this listing/i }).last();
      const confirm = dialog.getByRole("button", endBtnName);
      if (!(await confirm.waitFor({ state: "visible", timeout: 8000 }).then(() => true).catch(() => false))) {
        throw new MarketplaceError("eBay didn't ask to confirm ending the listing (layout may have changed). Nothing was ended.", await shot("missing-end-confirm"));
      }
      const before = await shot("end-review");
      if (config.DRY_RUN) {
        await dialog.getByRole("button", { name: /^cancel$/i }).click().catch(() => {});
        return { simulated: true, screenshotPath: before };
      }
      await confirm.click();
      await pause(1500, 2500);

      // Ended means it is gone from the Active list.
      let ended = false;
      for (let i = 0; i < 3 && !ended; i++) {
        await openActive();
        ended = !(await isActive());
        if (!ended) await page.waitForTimeout(2000);
      }
      const after = await shot("ended");
      if (!ended) throw new MarketplaceError("I couldn't confirm the listing ended on eBay. Check it in My eBay.", after);
      return { simulated: false, screenshotPath: after };
    });
  }

  /** Traction data isn't scraped yet; the diagnosis step skips when it's unknown. */
  async getStatus(): Promise<ListingStatus> {
    return { state: "unknown" };
  }
}

/** ["Colour"] -> "Colour"; ["Brand", "Colour"] -> "Brand and Colour"; three or more -> "A, B and C". */
/**
 * A value for one of eBay's required details from what we already know, matching close names
 * ("Storage" for "Storage Capacity", "Color" for "Colour"). Sizes get eBay's spacing ("128 GB").
 */
export function knownValueFor(name: string, known: { name: string; value: string }[]): string | null {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/\bcolor\b/g, "colour")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const words = (s: string) => new Set(norm(s).split(" ").filter((w) => w.length > 2));
  const want = norm(name);
  const wantWords = words(name);
  const usable = known.filter((k) => k.value && !/^(unknown|not sure|n\/a)$/i.test(k.value.trim()));
  const hit =
    usable.find((k) => norm(k.name) === want) ??
    // Every word of the shorter name appears in the longer one ("storage" / "storage capacity").
    usable.find((k) => {
      const have = words(k.name);
      if (!have.size || !wantWords.size) return false;
      const [small, big] = have.size <= wantWords.size ? [have, wantWords] : [wantWords, have];
      return [...small].every((w) => big.has(w));
    });
  if (!hit) return null;
  return hit.value.trim().replace(/(\d)\s*(TB|GB|MB)\b/gi, (_, d: string, u: string) => `${d} ${u.toUpperCase()}`);
}

function listWords(words: string[]): string {
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}
