import { childLogger } from "../logger.js";

const log = childLogger("shutdown");

const active = new Set<Promise<unknown>>();
const controller = new AbortController();

/** Aborted once a shutdown drain runs out of patience. Jobs check it between safe steps. */
export const shutdownSignal = controller.signal;

/** Keeps the process alive for `p` during a graceful shutdown. Returns `p` unchanged. */
export function trackJob<T>(p: Promise<T>): Promise<T> {
  active.add(p);
  const remove = () => active.delete(p);
  p.then(remove, remove);
  return p;
}

const settledWithin = (ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    Promise.allSettled([...active]).then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });

/**
 * Waits up to `graceMs` for tracked jobs to finish. Then aborts
 * {@link shutdownSignal} and gives them `abortGraceMs` to record that they stopped.
 */
export async function drainJobs(graceMs: number, abortGraceMs: number): Promise<void> {
  if (active.size === 0) return;
  log.info({ activeJobs: active.size, graceMs }, "Waiting for background jobs to finish");
  if (await settledWithin(graceMs)) return;

  log.warn({ activeJobs: active.size }, "Background jobs still running; asking them to stop");
  controller.abort();
  if (await settledWithin(abortGraceMs)) return;
  log.warn({ activeJobs: active.size }, "Background jobs did not stop in time; exiting anyway");
}
