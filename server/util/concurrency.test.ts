import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLimiter, mapWithConcurrency } from "./concurrency.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("mapWithConcurrency", () => {
  it("keeps input order", async () => {
    const out = await mapWithConcurrency([30, 10, 20], 2, async (ms) => {
      await sleep(ms);
      return ms;
    });
    assert.deepEqual(out, [30, 10, 20]);
  });

  it("waits for running items and starts no new ones after a failure", async () => {
    const started: number[] = [];
    let slowDone = false;
    await assert.rejects(
      mapWithConcurrency([0, 1, 2, 3], 2, async (i) => {
        started.push(i);
        if (i === 0) throw new Error("boom");
        await sleep(30);
        slowDone = true;
      }),
      /boom/,
    );
    assert.equal(slowDone, true);
    assert.deepEqual(started, [0, 1]);
  });
});

describe("createLimiter", () => {
  it("never runs more than the limit at once across callers", async () => {
    const limit = createLimiter(2);
    let running = 0;
    let peak = 0;
    const task = () =>
      limit(async () => {
        peak = Math.max(peak, ++running);
        await sleep(10);
        running--;
      });
    await Promise.all([task(), task(), task(), task(), task()]);
    assert.equal(peak, 2);
  });

  it("frees the slot when a call fails", async () => {
    const limit = createLimiter(1);
    await assert.rejects(limit(async () => { throw new Error("boom"); }), /boom/);
    assert.equal(await limit(async () => "ok"), "ok");
  });
});
