/**
 * Client for the pb-puller API.
 *
 * Some books struggle to be imported directly from the source URL.
 * For such URLs Conductor asks pb-puller to clone the
 * book, imports from the clone, then deletes it.
 */

/** Hosts whose books must be pulled through */
const PULL_THROUGH_HOSTS = process.env.IMPORTER_PULL_THROUGH_HOSTS?.split(",") ?? [];
const POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 30 * 60_000;

export interface PullerJob {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  progress: number;
  message: string;
  source_url: string;
  book_url: string | null;
  errors: string[];
}

export function needsPullThrough(bookURL: string): boolean {
  try {
    return PULL_THROUGH_HOSTS.includes(new URL(bookURL).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function getPullerConfig() {
  const baseURL = process.env.IMPORTER_URL?.replace(/\/+$/, "");
  const username = process.env.IMPORTER_USERNAME;
  const password = process.env.IMPORTER_APP_PASSWORD;
  if (!baseURL || !username || !password) {
    throw new Error(
      "Importing through the pb-puller requires IMPORTER_URL, IMPORTER_USERNAME and IMPORTER_APP_PASSWORD.",
    );
  }
  const headers: Record<string, string> = {};
  if (process.env.IMPORTER_CF_ACCESS_CLIENT_ID) {
    headers["CF-Access-Client-Id"] = process.env.IMPORTER_CF_ACCESS_CLIENT_ID;
    headers["CF-Access-Client-Secret"] =
      process.env.IMPORTER_CF_ACCESS_CLIENT_SECRET ?? "";
  }
  return { baseURL, auth: { username, password }, headers };
}

async function callPuller(
  method: string,
  path: string,
  body?: unknown,
): Promise<any> {
  const { baseURL, auth, headers } = getPullerConfig();
  const res = await fetch(`${baseURL}/wp-json/pb-puller/v1${path}`, {
    method,
    headers: {
      ...headers,
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization:
        "Basic " +
        Buffer.from(`${auth.username}:${auth.password}`).toString("base64"),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual", // a Cloudflare Access login redirect means bad service-token config
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => undefined);
  if (!res.ok) {
    throw new Error(
      `pb-puller ${method} ${path} failed: HTTP ${res.status} ${data?.message ?? ""}`.trim(),
    );
  }
  return data;
}

/**
 * Clone `sourceURL` onto the pb-puller instance and wait for it to finish.
 * Returns the finished job; `book_url` is the clone to import from.
 */
export async function pullBook(
  sourceURL: string,
  log: (message: string) => void,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((r) => setTimeout(r, ms)),
): Promise<PullerJob> {
  let job: PullerJob = await callPuller("POST", "/jobs", {
    source_url: sourceURL,
  });
  log(`[*] Pulling book through LibreTexts Pressbooks (job ${job.id})...`);

  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let lastMessage = "";
  while (job.status === "queued" || job.status === "running") {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for pb-puller job ${job.id}`);
    }
    await sleep(POLL_INTERVAL_MS);
    job = await callPuller("GET", `/jobs/${job.id}`);
    if (job.message !== lastMessage) {
      lastMessage = job.message;
      log(`[*] Pull ${job.progress}%: ${job.message}`);
    }
  }

  if (job.status !== "done" || !job.book_url) {
    // Best effort: the instance deletes failed clones itself, this drops the record.
    await deletePulledBook(job.id).catch(() => undefined);
    throw new Error(
      `Could not pull book from ${sourceURL}: ${job.errors.join("; ") || job.message}`,
    );
  }
  return job;
}

export async function deletePulledBook(jobID: string): Promise<void> {
  await callPuller("DELETE", `/jobs/${jobID}`);
}
