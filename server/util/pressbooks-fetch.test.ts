import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { pacedFetch, rethrowIfBlocked, SourceBlockedError } from "./pressbooks-fetch.js";

const URL_ = "https://example.pressbooks.pub/book/wp-json/pressbooks/v2/toc";
const ok = () => new Response("{}", { status: 200 });
const challenge = () => new Response(null, { status: 202, headers: { "x-amzn-waf-action": "challenge" } });

/** Answers requests with these responses, in the shape axios returns. */
const mockHttp = (reply: () => Response) =>
  mock.method(axios, "request", async () => {
    const res = reply();
    return { status: res.status, statusText: res.statusText, headers: Object.fromEntries(res.headers), data: await res.arrayBuffer() };
  });

/** Fake time, so sleeping moves the clock instead of waiting. */
function setup(responses: (() => Response)[]) {
  // Each test starts a day later, clear of the turns the last one booked.
  let now = Date.now() + 86_400_000 * ++setups;
  mock.method(Date, "now", () => now);
  const sentAt: number[] = [];
  mockHttp(() => {
    sentAt.push(Date.now());
    return (responses.shift() ?? ok)();
  });
  const sleep = async (ms: number) => { now += Math.max(0, ms); };
  return { sentAt, sleep };
}
let setups = 0;
afterEach(() => { mock.restoreAll(); });

test("spaces requests out", async () => {
  const { sentAt, sleep } = setup([]);
  for (let i = 0; i < 3; i += 1) await pacedFetch(URL_, {}, sleep);
  assert.deepEqual([sentAt[1] - sentAt[0], sentAt[2] - sentAt[1]], [5_000, 5_000]);
});

test("waits out a challenge, then returns the real response", async () => {
  const cloudflare = () => new Response("Just a moment...", { status: 403, headers: { "cf-mitigated": "challenge" } });
  for (const blocked of [challenge, cloudflare]) {
    const { sentAt, sleep } = setup([blocked, ok]);
    const res = await pacedFetch(URL_, {}, sleep);
    assert.equal(res.status, 200);
    assert.equal(sentAt[1] - sentAt[0], 300_000);
    mock.restoreAll();
  }
});

/** Runs requests side by side on a fake clock. Returns "host@seconds" for each one sent. */
async function sendTogether(hosts: string[], first: () => Response) {
  const start = Date.now() + 86_400_000 * ++setups;
  let now = start;
  mock.method(Date, "now", () => now);
  const sent: string[] = [];
  mock.method(axios, "request", async ({ url }: any) => {
    sent.push(`${new URL(url).hostname[0]}@${(now - start) / 1000}`);
    const res = sent.length === 1 ? first() : ok();
    return { status: res.status, statusText: "", headers: Object.fromEntries(res.headers), data: await res.arrayBuffer() };
  });
  const sleepers: { at: number; wake: () => void }[] = [];
  const sleep = (ms: number) => new Promise<void>((wake) => { sleepers.push({ at: now + ms, wake }); });
  let done = false;
  const all = Promise.all(hosts.map((h) => pacedFetch(`https://${h}.example.org/`, {}, sleep))).finally(() => { done = true; });
  while (!done) {
    await new Promise((r) => setImmediate(r));
    const next = sleepers.sort((a, b) => a.at - b.at).shift();
    if (next) { now = Math.max(now, next.at); next.wake(); }
  }
  await all;
  return sent;
}

test("a request already waiting its turn respects a new block", async () => {
  const sent = await sendTogether(["a", "a", "a"], challenge);
  assert.equal(sent[0], "a@0");
  const later = sent.slice(1).map((s) => Number(s.split("@")[1]));
  assert.equal(later.length, 3);
  assert.ok(later[0] >= 300, sent.join());
  // Still spaced out once the block lifts.
  assert.ok(later[1] - later[0] >= 5 && later[2] - later[1] >= 5, sent.join());
});

test("a 429 pauses only its own host, the shared firewall pauses every host", async () => {
  const limited = await sendTogether(["a", "b"], () => new Response("", { status: 429 }));
  assert.deepEqual(limited, ["a@0", "b@5", "a@300"]);
  mock.restoreAll();
  const firewall = await sendTogether(["a", "b"], challenge);
  assert.ok(firewall.slice(1).every((s) => Number(s.split("@")[1]) >= 300), firewall.join());
});

test("gives up with a fatal error instead of returning an empty page", async () => {
  const { sentAt, sleep } = setup(Array.from({ length: 20 }, () => challenge));
  await assert.rejects(pacedFetch(URL_, {}, sleep), SourceBlockedError);
  assert.equal(sentAt.length, 7);
});

test("only a block is rethrown", () => {
  assert.throws(() => rethrowIfBlocked(new SourceBlockedError(URL_)), SourceBlockedError);
  rethrowIfBlocked(new Error("HTTP 404"));
});

const scraperFor = async () => {
  const { PressBookScraper } = await import("./pressbookutils.js");
  const scraper: any = new PressBookScraper("https://clone.example.org/book", "chem");
  scraper.publicURL = URL_; // reads from our own clone are not paced
  return scraper;
};

test("a chapter that cannot be downloaded stops the import", async () => {
  const scraper = await scraperFor();
  const calls = mockHttp(() => new Response("", { status: 404 }));
  await assert.rejects(scraper.fetchNodeContent("https://clone.example.org/book", "chapters", 7), /Could not download chapters 7/);
  assert.equal(calls.mock.callCount(), 1);
  // On a list, a 404 means there are no more pages.
  assert.deepEqual(await scraper.fetchAllPostsOfType("https://clone.example.org/book", "back-matter"), []);
  // A refusal does not.
  mock.restoreAll();
  mockHttp(() => new Response("", { status: 403 }));
  await assert.rejects(scraper.fetchAllPostsOfType("https://clone.example.org/book", "back-matter"), /HTTP 403/);
});

test("a chapter is retried after a server error", async () => {
  const scraper = await scraperFor();
  const replies = [new Response("", { status: 502 }), Response.json({ content: { rendered: "<p>Hi</p>" } })];
  mockHttp(() => replies.shift()!);
  mock.method(globalThis, "setTimeout", (fn: () => void) => { setImmediate(fn); return 0; });
  assert.equal((await scraper.fetchNodeContent("https://clone.example.org/book", "chapters", 7)).html, "<p>Hi</p>");
});
