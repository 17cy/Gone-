# Gone! — Progress

_Last updated: Sat 28 Nov 2026, after commit `5fc7a0c`. Hand-in: Sun 12:00._

Gone! is a Telegram bot that sells your stuff on eBay. You send photos; it identifies the item, asks a few questions, prices it from real sold listings, writes the listing, publishes after you tap Approve, then lowers the price on schedule and handles offers, never below your floor. See [PLAN.md](PLAN.md) for the design and [README.md](README.md) for setup and the demo script.

## Status at a glance

| Area | Status | Notes |
|---|---|---|
| Telegram bot, photo batching, allowlist | ✅ Done | `ALLOWED_USER_IDS` in `.env` controls who can use it |
| Intake: Claude vision identify + clarify questions | ✅ Done | Structured output validated with zod; `LLM_MOCK=true` for offline |
| Pricing from sold comps (Apify) | ✅ Done | Fallback actor, 25s budget, cache, outlier and variant filtering; saved data used if live lookup fails |
| Listing draft + approval (edit price/text, cancel) | ✅ Done | Floor confirmed; warns when the price is far above market |
| Publish: mock marketplace | ✅ Done | Always works; used as fallback |
| Publish: eBay through logged-in Chrome | 🟡 Built, needs live run | Dry run mode with step screenshots; sign-in is never automated |
| Repricing scheduler + traction diagnosis | ✅ Done | `/fastforward` for the demo |
| Offers (accept / counter / ask you / lowball) | ✅ Done | `/simulate_offer` for the demo; buyers are simulated |
| `/demo` ready-made item (stage backup) | ✅ Done | Added by mikehub001 |
| Storage: local JSON + Supabase | ✅ Done | Restart recovery marks interrupted items failed with Retry |
| Official eBay API adapter | ⏸️ Not started | Waiting on developer keys; optional |
| Sold / shipping step | 🟡 Partial | Accepted offers and sales move the item to SOLD; the "you keep €X" card and 📦 Shipped are still to do (B5) |

## Checks (last run on `5fc7a0c`)

| Command | Result |
|---|---|
| `pnpm typecheck` | ✅ Pass |
| `pnpm selftest` | ✅ Pass (price math) |
| `pnpm e2e:mock` | ✅ Pass (full workflow offline, including `/demo`) |
| `pnpm browser:dryrun` | Not run since last changes |

## Timeline

| Time (Sat) | Who | What |
|---|---|---|
| 14:39 | 17cy | Build plan |
| 14:47 – 15:06 | 17cy | Steps 1–8: scaffold → intake → pricing → draft/approval → Supabase → eBay browser → repricing → README |
| 15:06 – 15:11 | 17cy | Hardening: OneDrive lock retry, Chrome profile outside OneDrive, single in-flight publish, image size limit |
| 15:44 | mikehub001 | Rename to Gone!, `/demo` command |
| 15:49 | 17cy | Pricing query fix, variant filtering, floor warning, update logging |

## Next up

1. **Live eBay browser run**: `pnpm chrome`, log in to ebay.ie, then `pnpm browser:dryrun` with a real photo, then one real publish and end it.
2. **Finish the sold step** (B5): a SOLD card showing the estimated amount you keep, plus a 📦 Shipped button.
3. **Rehearse the demo** 3× from the README script, with `/demo` as the backup.
4. **Backup deploy** in mock mode in case the laptop or Wi-Fi fails.
5. Optional: eBay API adapter if the keys arrive.

## Housekeeping

- Delete the stray `their-branch-name` branch on GitHub (copy of old `main`, no new work).
- Decide whether to commit or remove the iPhone screenshot in the project root.
- Collaborators push to `main`; pull first (`git pull --rebase origin main`) to avoid rejections.
