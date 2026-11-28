# Gone! — Build Plan v2 (for approval, no code yet)

> **What it does:** a Telegram bot that sells your stuff on eBay and haggles with buyers for you. You approve the listing and the tight counter-offers. The agent does the rest.
> **Why it beats Instinct:** it works in the background for weeks, haggles by fixed rules, never goes below your floor, and shows the money you actually keep.

### Decisions so far (from Q&A)
| Topic | Decision |
|---|---|
| eBay developer API | Applied, **pending**. It may not arrive before Sunday 12:00, so the plan doesn't depend on it. |
| Selling platform | **One `Marketplace` interface, three adapters:** `sim` (always works, runs the haggling), `ebay_browser` (a real browser on your **real eBay.ie** account), `ebay_api` (sandbox, plugged in only if the keys arrive) |
| Real listing | The browser **publishes the listing live, then ends it** after the demo |
| Market | **Ireland, EUR**, ebay.ie |
| Haggle bands | List €100, floor €75: **€85+ auto-accept**, **€80–84 auto-counter**, **€60–79 goes to you**, **<€60 lowball** |

---

## 0. Ground rules

- **Time budget:** Saturday 14:15–18:00 plus Sunday 09:30–12:00, about 6h15. The last 30 minutes on Sunday are a freeze for rehearsal and handing in.
- **The demo has to fit in 75–90 seconds** of a 3-minute pitch:
  - `/demo` loads a seeded item,
  - Claude's questions are answered with buttons,
  - the fake buyer uses preset offers.
- **The code decides every number; Claude only writes the words.**
- **Honesty line for the pitch:** *"The listing is really live on eBay.ie, placed by our agent. The buyer offers in this demo come from our simulator."* The brief allows a faked part if you say so, and one real connection counts in your favour.
- **Real money and safety on the real account:**
  - The agent only publishes after you tap ✅ Approve.
  - It always ends the listing afterwards: there's an 🛑 End listing button, and the listing is ended automatically **30 minutes** after publishing (`AUTO_END_MIN`).
  - Check the fees for your eBay.ie account type before going live.
- **Passwords:** never stored. You log in to eBay yourself in the browser window. Only the browser's session (cookies) is kept, in a local, gitignored folder on the laptop. I won't automate a login, a CAPTCHA or 2FA. If eBay asks for one, you solve it in the window.

### "Is there a background browser?" Yes, with caveats
- **Playwright** can run Chromium **headless**: no window, fully in the background on the laptop or a server.
- **Login has to happen once in a visible window**, by you. Playwright then saves the session in a profile folder, and later runs can reuse it headless.
- **eBay treats headless browsers more suspiciously than visible ones**, and may show a check that only you can solve.
- **Plan:**
  - `BROWSER_HEADLESS=1` while building, so the window doesn't get in the way.
  - **On stage, a visible window (`BROWSER_HEADLESS=0`)** on the demo screen. Judges watching the agent fill in eBay's form by itself is the "it does the work" moment.
- **Hosted browser services** (cloud Chromium) exist, but they mean another signup and more bot-detection risk. Not worth it this weekend.
- **Where it runs:** **the laptop is the main host.** The bot runs in polling mode, with the browser next to it. Railway is a **backup** that runs `sim` only, with no browser, in case the laptop or Wi-Fi fails.

### Stack
| Part | Choice | Why |
|---|---|---|
| Runtime | Node 24 + TypeScript via `tsx` | Already installed (v24.19), no build step |
| Bot | `grammy` | Typed, does polling (laptop) and webhook (Railway backup) |
| Browser | `playwright` (Chromium, persistent profile) | Headless or visible, saved login |
| DB | `node:sqlite` (built in) | No native compile on Windows |
| Claude | `@anthropic-ai/sdk`, `claude-opus-5-5` | JSON output via `output_config.format`, explicit effort, `fallbacks` on |
| HTTP | `express` | Admin endpoint + webhook in backup mode |

---

## 1. File / module structure

```
gone/                      (in C:\dev\gone, NOT OneDrive)
  package.json  tsconfig.json  .env.example  .gitignore (.env, *.db, .browser-profile/)
  src/
    index.ts              Start: polling (laptop) or express webhook (Railway). /admin/offer, /health
    config.ts             Env vars + MARKETPLACE + mock flags
    db.ts                 SQLite schema + helpers
    bot/
      bot.ts              Routes each update or button tap to a handler by chat state
      handlers.ts         One function per state (section 2)
      keyboards.ts        All inline keyboards
      cards.ts            Listing card, offer card, sold/net card text
    agent/
      claude.ts           identify(), askQuestions(), writeListing(), writeCounter(); MOCK_CLAUDE
      prompts.ts          The four prompts (section 4)
    haggle/
      decide.ts           Pure decideOffer() (section 3)
      pricing.ts          priceFromComps(), reprice(), netAmount()
      decide.test.ts      Table tests with the € examples below
    market/
      types.ts            interface Marketplace { publish, reprice, end, respondToOffer, pollOffers, markShipped }
      index.ts            Picks the adapter from MARKETPLACE. If a real call fails, falls back to sim and says so
      sim.ts              In-DB marketplace: fake listing IDs, offers, buyer replies, orders, tracking
      ebayBrowser.ts      Playwright: open ebay.ie Sell flow, fill form, (approve) List it, read URL/ID, End listing
      ebayApi.ts          Trading/Fulfillment sandbox calls (only if keys arrive; otherwise not built)
      comps.ts            Comparable prices: fixtures (default) or Claude estimate
      fixtures/comps-*.json
    sim/
      buyer.ts            Fake buyer: makes offers, accepts or declines counters
    demo/
      seed.ts             /demo: idempotent seeded item (headphones) at DRAFT_REVIEW or LISTED
```

**Tables:** `chats(chat_id, state, active_item_id, pending_json)`, `items(... list_price, floor, accept_line, market, external_id, external_url, listed_at, auto_end_at, status ...)`, `offers(id, item_id, source, amount, round, decision, counter_amount, reason, status)`, `events(item_id, kind, payload, at)` (audit log, also a "what your agent did" feed).

---

## 2. Conversation state machine

```
IDLE ── photo(s)+caption ─────────────► IDENTIFYING (Claude identify)
IDENTIFYING ──────────────────────────► ASKING (Q1 with option buttons)
ASKING ── answer (button/text) ×2–3 ──► PRICING (comps → code sets list/floor → Claude writes copy)
PRICING ──────────────────────────────► DRAFT_REVIEW  (card: title, €list, €floor, est. net)
DRAFT_REVIEW
  ├─ ✅ Approve  [APPROVAL #1] ─────────► PUBLISHING
  ├─ ✏️ Price / ✏️ Floor ──────────────► AWAIT_NUMBER ─► DRAFT_REVIEW
  └─ ❌ Cancel ─────────────────────────► IDLE
PUBLISHING  (adapter.publish: browser fills ebay.ie form and lists it / sim)
  ├─ ok ───────────────────────────────► LISTED  ("Live on eBay.ie: <link>" + 🛑 End listing button)
  └─ fail ─────────────────────────────► LISTED on sim + "(eBay browser failed, using simulator)"
LISTED
  ├─ ⏩ Skip 7 days ────────────────────► reprice (≥ floor) → sim buyer sends offer
  ├─ 🛑 End listing / auto-end timer ───► adapter.end → stays in flow (sale continues on sim)
  ├─ offer → decideOffer():
  │     ACCEPT ────────────────────────► SOLD (tell user)
  │     COUNTER_AUTO ──────────────────► LISTED (counter sent, tell user; sim buyer replies)
  │     ASK_USER ──────────────────────► OFFER_REVIEW
  └─ buyer accepts counter ────────────► SOLD
OFFER_REVIEW  (offer, drafted counter, one-line reason)
  ├─ ✅ Send counter [APPROVAL #2] ────► agent sends it (sim) → LISTED
  ├─ ✏️ Edit ───────────────────────────► AWAIT_NUMBER (below floor → confirm) ─► OFFER_REVIEW
  ├─ 🤝 Accept ────────────────────────► SOLD
  └─ ❌ Decline ────────────────────────► LISTED
SOLD (sale price, est. fees, NET; "courier booked" (fake)) ─ 📦 Mark shipped ─► SHIPPED ─► IDLE
```
Commands: `/start` (mock **Connect eBay** button), `/demo`, `/reset`. Admin only: `/offer <€>`, `/buyer accept|decline`, `/end`.
Every button's callback data carries the item ID and offer ID, so old buttons can't act on the wrong thing.

---

## 3. Haggle decision logic (confirmed numbers)

**Inputs:** `listPrice` (current), `floor`, `offer`, `round` (counters already sent to this buyer), `offerCount`, `daysListed`, `buyerMsg`.

**Defaults:** `floor = 0.75 × list` (editable on the card), `acceptLine = max(floor, 0.85 × list)`.

| Band | Rule | €100 / €75 example | Who decides |
|---|---|---|---|
| A. Accept | `offer ≥ acceptLine` | €85+ | Agent; tells you after |
| B. Auto-counter | `floor + 0.20·gap ≤ offer < acceptLine` and `round < 2` | €80–84 | Agent; tells you |
| C. Ask you | `0.80·floor ≤ offer < floor + 0.20·gap`, **or** round ≥ 2 | €60–79 | **You (APPROVAL #2)** |
| D. Lowball | `offer < 0.80·floor` | under €60 | You (decline suggested) |

(`gap = list − floor` = €25 in the example. `floor + 0.20·gap` = €80. `0.80·floor` = €60.)

**Counter price (code only):**
```
k       = [0.50, 0.35, 0.20][min(round, 2)]      // concede less each round
raw     = offer + k × (list − offer)
counter = clamp(roundEuro(raw), floor, list)      // never below floor, never above list
if counter ≤ offer → ACCEPT instead
```
Examples: €82 offer → counter €91 (automatic). €72 offer → counter €86 (needs your approval). €55 → suggest decline, or counter at €100.

```ts
function decideOffer(i): Decision {
  const gap = i.list - i.floor, acceptLine = Math.max(i.floor, 0.85 * i.list)
  if (i.offer >= acceptLine) return { kind: "ACCEPT" }
  const counter = counterPrice(i)
  if (counter <= i.offer) return { kind: "ACCEPT" }
  if (i.offer < 0.80 * i.floor) return { kind: "ASK_USER", suggest: "DECLINE", counter: i.list }
  if (i.offer >= i.floor + 0.20 * gap && i.round < 2) return { kind: "COUNTER_AUTO", counter }
  return { kind: "ASK_USER", suggest: "COUNTER", counter }
}
```
**Reprice on ⏩:** `max(floor, roundEuro(list × (offerCount == 0 ? 0.92 : 0.96)))`. The floor itself never moves.
**Net:** `sale − (sale × FEE_RATE + FEE_FIXED) − shipping`, labelled "estimated".

---

## 4. Claude prompts

All four use `claude-opus-5-5` with JSON output (`output_config.format`) and server-side `fallbacks` enabled. Effort is set per call. `MOCK_CLAUDE=1` returns canned JSON.

**4.1 Identify** (images base64 + caption, effort `medium`)
> You identify second-hand items from photos so they can be sold on eBay Ireland. Use only what the photos and the seller's note show; never invent a model number you can't see or confidently infer. Judge condition from visible wear (scratches, scuffs, missing parts, screen damage). If unsure, lower `confidence` and list what's missing.

Schema: `{brand, model, product_name, category_hint, search_query(≤60), condition: new|open_box|used_excellent|used_good|used_fair|for_parts, condition_evidence[], visible_issues[], unknowns[], confidence 0–1}`

**4.2 Questions** (effort `low`)
> Write 2–3 short questions whose answers would most change the price or the buyer's trust: does it work, what's included (box, charger, accessories), hidden defects, variant or storage. Don't ask what the photos already answer. Each question has 2–4 tap-able answers of 1–3 words each. Plain, friendly English.

Schema: `{questions:[{id, text(≤80), options[2..4]}] (2..3)}`

**4.3 Listing copy** (effort `low`)
> Write an eBay.ie listing. Title: at most 80 characters, keyword-rich (brand, model, key spec, condition), no ALL CAPS or emojis. Description: 3–6 short honest lines that state the condition and any defects plainly. Item specifics: only values you're confident about. One sentence of price rationale for the seller using the numbers given. Do not suggest different prices.

Input: identify + answers + `{list_price, floor, comps:{n,p25,median,p75}}` (EUR, all from code). Schema: `{title, description, item_specifics, price_rationale(≤140)}`. The code enforces the 80-character limit.

**4.4 Counter-offer** (effort `low`)
> You write the words for a counter-offer the seller's agent has already decided. The price is fixed: use exactly `counter_price` and never mention another number. Write (1) `reason`: one line for the seller saying why this counter makes sense; (2) `buyer_message`: short, warm and firm, with no pressure tactics and no false claims about other buyers.

Input: `{title, list_price, offer, counter_price, round, days_listed, comps_median, buyer_msg}`. **The floor is never sent**, so it can't leak to the buyer. Schema: `{reason(≤120), buyer_message(≤200)}`.

---

## 5. Build order and hard cut line

Priority order you set: **8–9 → 5–6 → 1–4 → 7, 10.**

| When | Block | Done means |
|---|---|---|
| **Now → 14:15** (teammate) | Hand setup | Section 7: bot token, Anthropic key, **eBay.ie seller account able to list** (payout/ID checks done), Playwright installed, logged in once |
| **Sat 14:15–14:45** | B0 Skeleton + spike | Repo, `.env`, `/start` works, DB, Claude hello. **15-minute browser spike:** the saved profile opens ebay.ie logged in and reaches the Sell page. This proves the riskiest part early. |
| **14:45–16:15** | B1 **Haggle loop (8–9)** on `sim` | `decideOffer` + tests, `/demo` seed, `/offer`, offer card ✅/✏️/🤝/❌, Claude counter text, auto-accept/auto-counter, buyer replies → SOLD → net |
| **16:15–17:15** | B2 **Approve + publish (5–6)** | Draft card + ✅ Approve → `sim.publish` (always works) → then **`ebayBrowser.publish`, timeboxed to 60 min**: fill the form, List it, capture URL, 🛑 End listing + auto-end. Sim fallback if it fails. |
| **17:15–18:00** | B3 Run-through + backup | Full demo on the laptop. Railway backup deployed in `sim` mode. |
| **⛔ 18:00 CUT LINE** | | See below |
| **Sun 09:30–10:45** | B4 **Intake (1–4)** | Photo → identify → button questions → comps (fixtures) → pricing → draft card |
| **10:45–11:20** | B5 **Skip 7 days (7) + Sold/ship (10)** | ⏩ reprice (browser revise if easy, else sim only) + sim offer. SOLD card, fake courier, 📦 shipped. |
| **11:20–12:00** | Freeze | Log in to eBay again in the window, check the auto-end timer works, rehearse 3 times, hand in the `t.me` link + deck |

If the eBay API keys arrive, `ebayApi.ts` is an **optional** Sunday task after B5. It is not on the critical path.

### What must work at 18:00, and what to drop if we're behind
**Must work:** both approvals, fake buyer, `decideOffer`, bot reachable from `t.me`.
**Drop in this order:**
1. Browser **reprice** (sim only)
2. Browser publish (**sim** publish + "eBay connection coming" line). The demo still holds up without it.
3. The Edit buttons
4. Repricing entirely (⏩ only triggers an offer)
5. Multiple photos
6. If B4 slips: `/demo` starts at DRAFT_REVIEW

### Demo script (about 80 seconds, visible browser on the second screen)
1. Photo plus "Sony headphones, used" → identified → tap 2 answers → listing card (€100, floor €75).
2. **✅ Approve** → a Chromium window opens on ebay.ie and fills in the form by itself → "Live on eBay.ie" link.
3. ⏩ Skip 7 days → "Repriced €100 → €92" → offer of €70 → card: "Counter €81: above your floor, near the market price" → **✅ Send counter**.
4. Buyer accepts → SOLD → "You keep €7x" → 📦 Shipped. Say the honesty line, then 🛑 End listing.

---

## 6. Risks and fallbacks

| Area | Risk | Fallback |
|---|---|---|
| **Browser: login** | Session expires; eBay asks for 2FA or a CAPTCHA | You log in again in the visible window before the demo (Sunday 11:20). The agent never handles it. |
| **Browser: bot detection** | Headless gets flagged | Visible window on stage. Slow, human-like pacing. No mass actions, only one listing. |
| **Browser: form changes** | eBay's Sell flow (category picker, item specifics, photo upload) differs from what we coded | Selectors by visible label/role. A 60-minute timebox in B2. Any failure → sim fallback with an honest message. |
| **Browser: real listing** | A real buyer buys it, or fees are charged | 🛑 End listing button + auto-end after 30 minutes. A price high enough to discourage a quick sale. Check the fees first. Have a real item ready just in case. |
| **eBay ToS** | The user agreement restricts bots | Say: "acting on the user's own account with their approval; production version moves to the official eBay API (application pending)." |
| **Photos** | Telegram file URLs contain the bot token | Download with `getFile` → local file → base64 to Claude / upload to eBay from disk. Never send the URL anywhere. |
| **Comps** | No Browse API without keys | Fixtures `comps-<category>.json` (8–12 realistic EUR prices) + label "market estimate". Stretch: the browser reads a public ebay.ie search. |
| **eBay API** (if keys arrive) | Sandbox quirks, 2h OAuth tokens | Only additive. Sim stays the default. |
| **Telegram** | Webhook/polling duplicates; buttons that keep spinning | Dedupe `update_id`, always `answerCallbackQuery`, long work in the background |
| **Claude** | Latency or refusal on stage | Low/medium effort, typing indicator, `MOCK_CLAUDE=1` switch |
| **Laptop / Wi-Fi** | Laptop dies or venue Wi-Fi drops | Phone hotspot. Railway backup bot in sim mode, using the same bot token after switching to webhook mode (`deleteWebhook` / `setWebhook` script). |
| **OneDrive** | `node_modules` sync and file locks | Repo in `C:\dev\gone` |

---

## 7. Env vars and hand setup

```
# Telegram
TELEGRAM_BOT_TOKEN=
BOT_MODE=polling                  # polling (laptop) | webhook (Railway backup)
TELEGRAM_WEBHOOK_SECRET=
PUBLIC_URL=
ADMIN_CHAT_IDS=
ADMIN_HTTP_TOKEN=

# Claude
ANTHROPIC_API_KEY=
CLAUDE_MODEL=claude-opus-5-5
MOCK_CLAUDE=0

# Marketplace
MARKETPLACE=ebay_browser          # sim | ebay_browser | ebay_api
FALLBACK_TO_SIM=1
EBAY_SITE=https://www.ebay.ie
CURRENCY=EUR
AUTO_END_MIN=30

# Browser
BROWSER_HEADLESS=0                # 0 on stage, 1 while building
BROWSER_PROFILE_DIR=./.browser-profile   # gitignored; holds the eBay session, never a password
BROWSER_SLOWMO_MS=150

# eBay API (optional, only if approval arrives)
EBAY_APP_ID=
EBAY_CERT_ID=
EBAY_DEV_ID=
EBAY_AUTH_TOKEN=

# Money
FEE_RATE=0.13
FEE_FIXED=0.35
DEFAULT_SHIPPING_COST=6.00
DB_PATH=./gone.db
```
The fee values are placeholders. Check what applies to your account.

**Hand setup (start now):**
1. **BotFather:** `/newbot` → "Gone!" → copy the token. Run `/setcommands` with `start`, `demo`, `items`, `status`, `fastforward`, `simulate_offer`. Get your chat ID for `ADMIN_CHAT_IDS`.
2. **eBay.ie seller account:** make sure the account you'll use **can list right now**. A new seller may hit payout setup or ID verification that takes time. Do one manual test listing today and end it.
3. **Anthropic:** API key, spend limit about €20.
4. **Repo:** `C:\dev\gone`, `git init`, private GitHub repo.
5. **Playwright:** after B0 scaffolding, run `npx playwright install chromium`. Then run the login helper, which opens a visible window: you log in to ebay.ie yourself and close it, and the session is saved.
6. **Railway (backup):** project + env vars with `MARKETPLACE=sim`.
7. **eBay developer application:** leave it pending. If approved, create the sandbox keys and test users; that's optional.
8. **Demo item:** a real item with good photos (the headphones) and a backup photo set on the phone.
