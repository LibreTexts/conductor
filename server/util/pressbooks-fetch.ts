/**
 * Paced requests to third-party Pressbooks sites.
 *
 * Hosted Pressbooks networks share one AWS firewall that challenges an IP after a burst of
 * requests, across every network at once. A challenge is a 202 with an empty body, so it
 * passes `res.ok`. This keeps us under that limit, and waits when we are told to slow down.
 */
import { childLogger } from "../logger.js";
import { safeFetch } from "./safe-fetch.js";

const log = childLogger("pressbooks-fetch");

// About 40 requests a minute was accepted and about 240 was challenged, so stay well under the first.
const DELAY_MS = Number(process.env.PRESSBOOKS_REQUEST_DELAY_MS) || 5_000;
const BLOCK_WAIT_MS = 5 * 60_000;
const MAX_WAITS = 6;

/** The source refuses automated requests. Fatal: carrying on would import blank pages. */
export class SourceBlockedError extends Error {
  constructor(url: string) {
    super(`${new URL(url).hostname} is limiting automated requests. Stopped so no blank pages are imported. Try again later.`);
    this.name = "SourceBlockedError";
  }
}

/** For catch blocks that treat other failures as non-fatal. */
export function rethrowIfBlocked(err: unknown) {
  if (err instanceof SourceBlockedError) throw err;
}

// shortcut: paces one process only, use a shared limiter if several instances import at once.
let nextTurn = 0;

export async function pacedFetch(
  url: string,
  headers: Record<string, string> = {},
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<Response> {
  for (let waits = 0; ; waits += 1) {
    const now = Date.now();
    const turn = Math.max(now, nextTurn);
    nextTurn = turn + DELAY_MS;
    await sleep(turn - now);

    const res = await safeFetch(url, headers);
    // The second header is Cloudflare's challenge, sent with a 403 by sites such as opentextbc.ca.
    const blocked = res.status === 429 || res.headers.has("x-amzn-waf-action") || res.headers.has("cf-mitigated");
    if (!blocked) return res;
    if (waits >= MAX_WAITS) throw new SourceBlockedError(url);

    log.warn({ host: new URL(url).hostname, status: res.status, waits }, "Pressbooks is limiting requests; pausing imports");
    // Holds back every import in this process, since they share the IP.
    nextTurn = Math.max(nextTurn, Date.now() + BLOCK_WAIT_MS);
  }
}
