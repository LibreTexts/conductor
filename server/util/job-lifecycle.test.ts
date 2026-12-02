import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { drainJobs, shutdownSignal, trackJob } from "./job-lifecycle.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// The abort is one-way and module-wide, so these run in order: no-abort cases first.
describe("drainJobs", () => {
  it("returns once tracked jobs finish, without aborting", async () => {
    let done = false;
    trackJob(sleep(20).then(() => (done = true)));
    await drainJobs(1_000, 1_000);
    assert.equal(done, true);
    assert.equal(shutdownSignal.aborted, false);
  });

  it("waits for a job registered while draining", async () => {
    let lateDone = false;
    trackJob(
      sleep(10).then(() => {
        trackJob(sleep(20).then(() => (lateDone = true)));
      }),
    );
    await drainJobs(1_000, 1_000);
    assert.equal(lateDone, true);
    assert.equal(shutdownSignal.aborted, false);
  });

  it("aborts after the grace period and waits for jobs to stop", async () => {
    let stopped = false;
    trackJob(
      new Promise<void>((resolve) =>
        shutdownSignal.addEventListener("abort", () => {
          stopped = true;
          resolve();
        }),
      ),
    );
    await drainJobs(20, 1_000);
    assert.equal(shutdownSignal.aborted, true);
    assert.equal(stopped, true);
  });

  it("gives up on a job that ignores the abort", async () => {
    trackJob(new Promise(() => {}));
    const started = Date.now();
    await drainJobs(10, 30);
    assert.ok(Date.now() - started < 500);
  });
});
