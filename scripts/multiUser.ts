/**
 * pnpm test:multiuser — two (then three) Telegram accounts talking to the real bot middleware and
 * handlers, offline. Telegram is faked with an API transformer and hand-built updates; Claude is
 * mocked; the "real eBay" client is a spy that only counts calls. Checks signup, data isolation,
 * the invite code, the daily cap, the kill switch and that only the owner reaches the real marketplace.
 */
import assert from "node:assert/strict";
import fs from "node:fs";

const OWNER = 111_111; // account A
const OTHER = 222_222; // account B
const LATE = 333_333; // account C, joins after INVITE_CODE is set

process.env.LLM_MOCK = "true";
process.env.MARKETPLACE_MODE = "mock";
process.env.APIFY_TOKEN = "";
process.env.TELEGRAM_BOT_TOKEN = "123:fake";
process.env.OWNER_USER_ID = String(OWNER);
process.env.INVITE_CODE = "";
process.env.KILL_SWITCH = "false";
process.env.MAX_ITEMS_PER_USER_PER_DAY = "3";

const { config } = await import("../src/config.js");
const { LocalStore } = await import("../src/store/local.js");
const { MockMarketplaceClient } = await import("../src/marketplace/mock.js");
const { initDeps } = await import("../src/workflow/deps.js");
const { createBot } = await import("../src/bot/bot.js");
const { Ui } = await import("../src/bot/ui.js");
const { fastForward, runDueChecks } = await import("../src/workflow/monitor.js");
type MarketplaceClient = import("../src/marketplace/types.js").MarketplaceClient;

const file = "./data/multiuser-store.json";
fs.rmSync(file, { force: true });
const store = new LocalStore(file);

/** Stands in for EbayBrowserClient: same behaviour as the mock, but every call is counted. */
const realCalls: string[] = [];
const inner = new MockMarketplaceClient();
const realEbay: MarketplaceClient = {
  name: "ebay-browser",
  publish: (i) => (realCalls.push("publish"), inner.publish(i).then((r) => ({ ...r, simulated: false }))),
  revisePrice: (id, p) => (realCalls.push("revisePrice"), inner.revisePrice(id, p)),
  getStatus: (id) => (realCalls.push("getStatus"), inner.getStatus(id)),
  endListing: (id) => (realCalls.push("endListing"), inner.endListing(id)),
};

// ---- Fake Telegram: record what the bot sends, per chat ----
const sent = new Map<number, string[]>();
const toasts: string[] = [];
let msgId = 1000;
const bot = createBot();
bot.botInfo = {
  id: 1, is_bot: true, first_name: "Gone", username: "gone_test_bot",
  can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false,
  can_connect_to_business: false, has_main_web_app: false,
} as typeof bot.botInfo;
bot.api.config.use(async (_prev, method, payload) => {
  const p = payload as Record<string, unknown>;
  if (method === "sendMessage" || method === "editMessageText") {
    const chat = Number(p.chat_id);
    sent.set(chat, [...(sent.get(chat) ?? []), String(p.text)]);
  }
  if (method === "answerCallbackQuery" && p.text) toasts.push(String(p.text));
  const result =
    method === "sendMessage"
      ? { message_id: ++msgId, date: 0, chat: { id: Number(p.chat_id), type: "private" }, text: p.text }
      : true;
  return { ok: true, result } as never;
});

class TestUi extends Ui {
  override async sendAlbum() {}
  override async download(_fileId: string, dest: string) {
    fs.mkdirSync(dest.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
    fs.writeFileSync(dest, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); // the mock LLM never reads the bytes
    return fs.readFileSync(dest);
  }
}
initDeps({ store, ui: new TestUi(bot.api), market: realEbay });

// ---- Update builders ----
let updateId = 1;
const who = (id: number) => ({ id, is_bot: false, first_name: `user${id}` });
const chat = (id: number) => ({ id, type: "private" as const, first_name: `user${id}` });
async function text(from: number, t: string) {
  const cmd = t.startsWith("/") ? t.split(" ")[0].length : 0;
  await bot.handleUpdate({
    update_id: updateId++,
    message: {
      message_id: ++msgId, date: Math.floor(Date.now() / 1000), chat: chat(from), from: who(from), text: t,
      ...(cmd ? { entities: [{ type: "bot_command" as const, offset: 0, length: cmd }] } : {}),
    },
  });
}
async function photo(from: number) {
  await bot.handleUpdate({
    update_id: updateId++,
    message: {
      message_id: ++msgId, date: Math.floor(Date.now() / 1000), chat: chat(from), from: who(from),
      photo: [{ file_id: `f${msgId}`, file_unique_id: `u${msgId}`, width: 800, height: 600 }],
    },
  });
}
async function tap(from: number, data: string) {
  await bot.handleUpdate({
    update_id: updateId++,
    callback_query: {
      id: String(updateId), from: who(from), chat_instance: "x", data,
      message: { message_id: ++msgId, date: 0, chat: chat(from), text: "" } as never,
    },
  });
}
const last = (chatId: number) => sent.get(chatId)?.at(-1) ?? "";
const all = (chatId: number) => (sent.get(chatId) ?? []).join("\n---\n");
async function until(what: string, cond: () => Promise<boolean> | boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for: ${what}`);
}
const ok = (s: string) => console.log(`  ok  ${s}`);
const itemsOf = async (tg: number) => store.listItems((await store.findUser(tg))!.id);

// ---- 1. Open signup: two accounts, no allowlist ----
console.log("\n== open signup ==");
await text(OWNER, "hello");
await text(OTHER, "/start");
assert.ok(await store.findUser(OWNER), "A was created on a plain message");
assert.ok(await store.findUser(OTHER), "B was created on /start");
assert.match(last(OWNER), /Send me photos/);
assert.match(last(OTHER), /I'm Gone/);
ok("A and B both signed up automatically");

// ---- 2. Isolation: A's item is invisible to B ----
console.log("\n== isolation ==");
await photo(OWNER);
await until("A's item reaches CLARIFY", async () => (await itemsOf(OWNER))[0]?.state === "CLARIFY");
const aItem = (await itemsOf(OWNER))[0];
await text(OTHER, "/items");
assert.match(last(OTHER), /No items yet/);
await text(OTHER, "/status");
assert.match(last(OTHER), /No items yet/);
assert.ok(!all(OTHER).includes(aItem.id), "B never received anything about A's item");
ok("B's /items and /status show none of A's items");
await tap(OTHER, `q:${aItem.id}:0:0`);
assert.equal(toasts.at(-1), "That item isn't yours or no longer exists.");
assert.equal((await store.getItem(aItem.id))!.attributes.answers?.[aItem.attributes.questions![0].id], undefined);
ok("B tapping A's button is refused and changes nothing");
await text(OTHER, "it's the 128GB one"); // free text from B must not answer A's pending question
assert.match(last(OTHER), /Send me photos/);
assert.equal((await store.getItem(aItem.id))!.attributes.answers?.[aItem.attributes.questions![0].id], undefined);
ok("B's free text doesn't reach A's pending question");
const [aUser, bUser] = [(await store.findUser(OWNER))!, (await store.findUser(OTHER))!];
await store.setPriceCache(aUser.id, "iphone 13", "ebay.co.uk", [{ price: 1 }]);
assert.ok(await store.getPriceCache(aUser.id, "iphone 13", "ebay.co.uk"));
assert.equal(await store.getPriceCache(bUser.id, "iphone 13", "ebay.co.uk"), null);
ok("price cache is per user");

// ---- 3. Publishing: owner -> real client, everyone else -> mock (demo mode) ----
console.log("\n== publishing ==");
await text(OTHER, "/demo");
const bDemo = (await itemsOf(OTHER)).find((i) => i.attributes.demoSeed)!;
assert.match(last(OTHER), /Ready to publish \(demo mode\)/);
ok("B's preview says 'Ready to publish (demo mode)'");
await tap(OTHER, `ap:${bDemo.id}`);
await until("B's demo item is LIVE", async () => (await store.getItem(bDemo.id))!.state === "LIVE");
assert.equal((await store.getItem(bDemo.id))!.attributes.marketplace, "mock");
assert.match(last(OTHER), /Published in demo mode/);
assert.deepEqual(realCalls, [], "B never touched the real marketplace");
ok("B's approval published to the mock marketplace");

await text(OWNER, "/demo");
const aDemo = (await itemsOf(OWNER)).find((i) => i.attributes.demoSeed)!;
assert.match(last(OWNER), /Nothing is published until you tap Approve/);
assert.doesNotMatch(last(OWNER), /demo mode/);
await tap(OWNER, `ap:${aDemo.id}`);
await until("A's demo item is LIVE", async () => (await store.getItem(aDemo.id))!.state === "LIVE");
assert.equal((await store.getItem(aDemo.id))!.attributes.marketplace, "ebay-browser");
assert.deepEqual(realCalls, ["publish"]);
ok("A (owner) published through the real client");

// Scheduler: B's listing is checked on the mock, A's on the real client.
realCalls.length = 0;
await fastForward((await store.getItem(bDemo.id))!, 7);
await runDueChecks();
assert.deepEqual(realCalls, [], "B's repricing never touched the real marketplace");
await fastForward((await store.getItem(aDemo.id))!, 7);
await runDueChecks();
assert.ok((realCalls as string[]).includes("getStatus"), "A's repricing used the real client");
ok("scheduled repricing stays on each item's own marketplace");

// ---- 4. Daily cap ----
console.log("\n== daily cap ==");
for (let i = 0; i < 3; i++) await store.createItem({ userId: bUser.id, chatId: OTHER, state: "CANCELLED" });
const bBefore = (await itemsOf(OTHER)).length;
await photo(OTHER);
await until("B is told about the cap", () => /daily limit/.test(last(OTHER)), 8000);
assert.equal((await itemsOf(OTHER)).length, bBefore, "no item created over the cap");
ok("B's 4th item today is refused (demo items don't count)");
for (let i = 0; i < 3; i++) await store.createItem({ userId: aUser.id, chatId: OWNER, state: "CANCELLED" });
const aBefore = (await itemsOf(OWNER)).length;
await photo(OWNER);
await until("owner's extra item is created", async () => (await itemsOf(OWNER)).length === aBefore + 1, 8000);
ok("the owner has no cap");

// ---- 5. Invite code ----
console.log("\n== invite code ==");
config.INVITE_CODE = "abc123";
await text(LATE, "hello");
assert.equal(await store.findUser(LATE), null);
assert.match(last(LATE), /invite-only/);
await text(LATE, "/start wrong");
assert.equal(await store.findUser(LATE), null);
await tap(LATE, "ap:whatever");
assert.equal(await store.findUser(LATE), null);
ok("without the code, C gets no account");
await text(LATE, "/start abc123");
assert.ok(await store.findUser(LATE));
assert.match(last(LATE), /I'm Gone/);
await text(LATE, "/items");
assert.match(last(LATE), /No items yet/);
ok("t.me/<bot>?start=abc123 signs C up");
await text(OTHER, "/items");
assert.doesNotMatch(last(OTHER), /invite-only/);
ok("existing users aren't asked for the code");
config.INVITE_CODE = undefined;

// ---- 6. Kill switch ----
console.log("\n== kill switch ==");
config.KILL_SWITCH = true;
await text(OWNER, "/items");
assert.equal(last(OWNER), "Gone! is paused right now.");
await text(9_999, "/start");
assert.equal(last(9_999), "Gone! is paused right now.");
assert.equal(await store.findUser(9_999), null);
await tap(OTHER, `ss:${bDemo.id}`);
assert.equal(toasts.at(-1), "Gone! is paused right now.");
ok("everything gets 'Gone! is paused right now.'");
config.KILL_SWITCH = false;

fs.rmSync(file, { force: true });
console.log("\nmulti-user: OK");
process.exit(0);
