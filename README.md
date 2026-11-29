# Gone!

**Gone! sells your stuff on eBay for you, from Telegram.**

Send a few photos of an item to the bot. A fixed workflow does the rest: it identifies the item, asks at most 3 questions, looks up real sold listings and suggests three listing prices, asks for your minimum, writes the listing and waits for you to tap **Approve and publish**. It then lists the item on eBay through your own logged-in Chrome and lowers the price on a schedule, never below your minimum.

```
INTAKE → CLARIFY → PRICE → DRAFT → AWAIT_APPROVAL → PUBLISHING → LIVE → (repricing) → SOLD / ENDED
```

Each step is one focused Claude call or one deterministic piece of code. There is no free-roaming agent loop. Claude only writes words. Every price comes from code: comps math, the minimum, the drop schedule and the offer rules.

## Setup

Requires Node 20+ and pnpm.

```powershell
pnpm install
copy .env.example .env
```

Fill in `.env`:

| Variable | Needed for | Notes |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | everything | Get it from @BotFather |
| `OWNER_USER_ID` | real eBay | Your Telegram user ID (ask @userinfobot). Only this user's items go to `MARKETPLACE_MODE`; everyone else is in demo mode. Unset: nobody reaches real eBay. |
| `INVITE_CODE` | signup | Optional. If set, new users must open `t.me/<your_bot>?start=<code>` once. Empty: anyone can join. |
| `MAX_ITEMS_PER_USER_PER_DAY` | cost cap | Default 3. New photo items per user per calendar day (server time). `/demo` items don't count; the owner has no cap. |
| `KILL_SWITCH` | cost cap | `true`: the bot replies "Gone! is paused right now." to everything. |
| `ANTHROPIC_API_KEY` | intake, questions, draft, diagnosis | Model: `ANTHROPIC_MODEL` (default `claude-opus-5-5`) |
| `APIFY_TOKEN` | live sold prices | Without it, pricing uses cached data or asks you for a price |
| `APIFY_SOLD_ACTOR_ID`, `..._FALLBACK` | pricing | Defaults: `caffein.dev/ebay-sold-listings` (ebay.co.uk, no .ie) → `crawloop/ebay-sold-listings-scraper`. Input/output mapping is in `src/pricing/apifyAdapter.ts`. |
| `MARKETPLACE_MODE` | publishing | `mock` (default) or `browser` |
| `DRY_RUN` | browser mode | `true` (default): fill the eBay form, stop before **List it**, and send a screenshot |
| `EBAY_SITE` | listing | Default `ebay.ie` (EUR). Comps from ebay.co.uk are converted at `GBP_EUR_RATE`. |

### Users
The bot is open to anyone. The first message from a new Telegram account creates a user record, unless `INVITE_CODE` is set; then the account is created only when the user opens `t.me/<your_bot>?start=<code>`. Share that link to invite people.

Users, items, events and the sold-prices cache live in `data/store.json`, all keyed by the Telegram user, so nobody sees anyone else's items, conversation or prices. Every button checks that the person tapping owns the item.

Publishing:
- **Owner** (`OWNER_USER_ID`): items go to `MARKETPLACE_MODE`, so to real eBay in browser mode.
- **Everyone else:** gets the same draft preview, ending in "Ready to publish (demo mode)". **Approve and publish** puts the item on the mock marketplace. Repricing, `/unlist` and the scheduler then stay on the mock for that item. Nothing of theirs reaches your eBay account.

### eBay browser mode
1. Run `pnpm chrome`. It starts a **separate** Chrome profile with remote debugging on `CDP_PORT` and opens eBay. The profile lives in `EBAY_PROFILE_DIR`, by default `%LOCALAPPDATA%\ebay-agent\chrome-profile`. Keep it outside OneDrive, because it holds your eBay session.
2. **Log in to eBay yourself** in that window. The bot never automates login, 2FA or captchas. If it ever lands on a sign-in page it stops without clicking, sends you the screenshot and waits.
3. Delivery is asked for every item before the draft: postage only, postage or collection, or collection only. Postage is always Economy SDS Courier and the buyer pays `POSTAGE_COST` (default 9). Collection uses the item location on your eBay account.
4. Run `pnpm browser:dryrun path\to\photo.jpg` to fill the form with a sample item. It always runs as a dry run and saves screenshots to `./debug`.
5. Set `MARKETPLACE_MODE=browser`. Keep `DRY_RUN=true` until the dry run looks right, then switch to `false` for one real listing.

Supported categories in browser mode: phones, laptops, tablets, books, clothing, shoes, headphones, consoles and cameras. Anything else fails early with a clear message. All selectors are in `src/marketplace/selectors.ts`.

## Run

```powershell
pnpm start
```

## Scripts to check each step

| Command | What it checks | Needs |
|---|---|---|
| `pnpm e2e:mock` | The whole workflow offline: intake → … → publish → offer → 3× fast-forward | nothing |
| `pnpm test:multiuser` | Several Telegram accounts against the real bot handlers (Telegram faked): signup, isolation, invite code, daily cap, kill switch, owner-only eBay | nothing |
| `pnpm selftest` | Price math: outliers, condition filter, strategies, floor clamp | nothing |
| `pnpm price "iphone 13 128gb" --min 200 --strategy quick` | Apify actors → fallback → cache → price | `APIFY_TOKEN` |
| `pnpm draft:sample a.jpg b.jpg --min 150` | Real Claude intake, questions, pricing and draft, without Telegram | `ANTHROPIC_API_KEY` |
| `pnpm browser:dryrun a.jpg` | eBay form filling in your logged-in Chrome | `pnpm chrome` + login |
| `pnpm typecheck` | TypeScript | nothing |

`LLM_MOCK=true` replaces Claude with canned outputs (an iPhone 13). Use it for testing only.

## Telegram commands

- `/start`: what Gone! does.
- `/demo`: loads a ready-made example item (Sony headphones, demo data, no photos) straight at the approval step. Use it on stage if photo upload or the network is slow.
- `/items`: your items grouped by what they need (waiting for you, working on it, selling, done), with status and price.
- `/status`: your latest item's timeline. `/status macbook` shows the newest item whose name has that keyword.
- `/reprice [keyword]`: change a listed item's price: -10%, -5%, +5% or +10%, or type an amount or a percentage (e.g. -8%). A change of more than 15% either way, or a price below your minimum, asks for a second yes, then for a new minimum.
- `/simulate_offer [id]`: demo only. A mock buyer message plus a suggested reply with **Send** / **Edit text**. Three steps, then it loops: 1) "is it still available?" → "Yes"; 2) a 50% lowball → "the lowest I can do is" 95% of the price; 3) an offer between your minimum and the price → "Deal!".

Simulated things are always labelled "(simulated)" in messages.

## Demo script (about 2 minutes)

1. `/start`, then send 3 photos of a real item (an album is fine). Backup: `/demo` skips steps 1–3 and shows a ready draft. The bot replies "I think this is: …" with the condition, defects and anything it's unsure about.
2. Tap answers to the 2–3 questions.
3. The bot looks up sold listings and replies "Recent sold prices for ...: most sold between €X and €Y". If data is thin, it says so ("low confidence"). Tap one of the three suggested prices (Quick sale, Typical price, High price) or type your own. Prices far above the market (more than 2x the upper quartile) are rejected.
   Then pick how low you would go: 95%, 90% or 80% of the listing price, no minimum, or type an amount or a percentage (e.g. 85%). It cannot be above the listing price. A percentage minimum follows later price edits; **Edit minimum** on the draft changes it.
4. A draft preview appears with photos, title, price and description. Tap **Edit price** or **Edit text** to show the edits, then **Approve and publish**.
5. Browser mode: Chrome fills the eBay form live. With `DRY_RUN=true` you get a screenshot of the final page. Otherwise you get the live listing link. Mock mode: instant fake listing.
6. `/reprice`: tap -5% (or type -8%): "Price changed from €X to €Y". Below the minimum it asks for a yes first, then a new minimum. The bot also lowers the price on its own over the following days.
7. `/simulate_offer` three times: "is it available?", then a lowball, then a fair offer. Each comes with a suggested reply; tap **Send** or **Edit text**. A fourth run starts over.
8. `/status`: the full event timeline.

**Honesty line for the pitch:** pricing comes from real sold listings, and the eBay listing is created by the agent in a real browser. Buyer offers are simulated in the demo.

## Layout

```
src/bot/          grammY setup, handlers, keyboards, photo batching, demo commands
src/workflow/     state machine + one file per step: intake, clarify, price, draft, publish, monitor, offers
src/llm/          Anthropic client (structured output + zod, one retry, refusal fallbacks), prompts, schemas, mock
src/pricing/      Apify adapter, comps fetch with fallback/cache, price math
src/marketplace/  MarketplaceClient interface, mock, eBay browser client, selectors
src/store/        Store interface and the local JSON implementation (data/store.json)
scripts/          price, draft:sample, browser:dryrun, chrome, selftest, e2e:mock, multiUser
```

Adding the official eBay API later means one more `MarketplaceClient` implementation and a new `MARKETPLACE_MODE` value.

## Safety rules built in

- Nothing is published without the **Approve & publish** tap from the user who owns the item (checked on every callback). Only `OWNER_USER_ID`'s items can reach real eBay.
- Prices never go below the minimum: on edits, on publish, on repricing and on offers.
- Typed prices are parsed strictly ("1Mio" or "2k" are rejected), capped at 2x the upper sold quartile when there is market data, and must be sent twice to confirm above €1,500 when there is none.
- No login, captcha or 2FA automation, and no stealth plugins. One tab, human pacing, a screenshot at every step.
- Secrets come only from `.env`. Telegram file URLs (which contain the bot token) are never logged or stored.
- After a restart, items that were mid-step are marked failed with a Retry button. An interrupted publish warns you to check eBay first.
