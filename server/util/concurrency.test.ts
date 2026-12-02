import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mapWithConcurrency } from "./concurrency.js";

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
