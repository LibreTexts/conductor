import { it } from "node:test";
import assert from "node:assert/strict";
import { readCurrentTime, createBoundedWait, createTimeTools } from "./agentTime.js";

it("returns the actual clock in UTC by default and handles timezone/DST offsets", () => {
  const instant = new Date("2026-12-08T08:00:00.000Z");
  const utc = readCurrentTime({}, instant);
  assert.equal(utc.utc, instant.toISOString());
  assert.equal(utc.timeZone, "UTC");
  assert.equal(utc.unixMilliseconds, instant.getTime());
  assert.equal(readCurrentTime({ timeZone: "America/Los_Angeles" }, instant).utcOffset, "GMT-08:00");
  assert.equal(readCurrentTime({ timeZone: "America/Los_Angeles" }, new Date("2026-07-08T08:00:00Z")).utcOffset, "GMT-07:00");
  const before = Date.now(); const live = readCurrentTime({});
  assert.ok(live.unixMilliseconds >= before && live.unixMilliseconds <= Date.now());
  assert.throws(() => readCurrentTime({ timeZone: "Not/AZone" }));
});

it("enforces per-call validation and total time budget even with parallel calls", async () => {
  const pending: (() => void)[] = [];
  const durations: number[] = [];
  const wait = createBoundedWait(ms => { durations.push(ms); return new Promise<void>(resolve => pending.push(resolve)); });
  await assert.rejects(wait({ seconds: 11, reason: "too long" }));
  await assert.rejects(wait({ seconds: 0, reason: "invalid" }));
  await assert.rejects(wait({ seconds: 1.5, reason: "invalid" }));
  const first = wait({ seconds: 10, reason: "Recheck existing export" });
  const second = wait({ seconds: 10, reason: "Requested pause" });
  await assert.rejects(wait({ seconds: 1, reason: "No budget left" }), /Wait budget reached/);
  assert.deepEqual(durations, [10000, 10000]);
  pending.forEach(resolve => resolve());
  const results = await Promise.all([first, second]);
  assert.equal(results[1].remainingWaitSeconds, 0);
});

it("limits short repeated waits and gives new turns independent budgets", async () => {
  const wait = createBoundedWait(async () => {});
  for (let i = 0; i < 3; i++) await wait({ seconds: 1, reason: "Requested" });
  await assert.rejects(wait({ seconds: 1, reason: "Again" }), /Wait budget reached/);
  assert.equal((await createBoundedWait(async () => {})({ seconds: 1, reason: "New turn" })).remainingWaitCalls, 2);
});

it("interrupts the actual timer when its request is cancelled", async () => {
  const controller = new AbortController();
  const promise = createBoundedWait()({ seconds: 10, reason: "Requested" }, controller.signal);
  controller.abort();
  await assert.rejects(promise, { name: "AbortError" });
});

it("honors network disable, emits waiting status, and records successful and rejected tools", async () => {
  let enabled = false, delays = 0;
  const steps: any[] = [], statuses: string[] = [];
  const tools = createTimeTools({ canUse: () => ({ enabled, reason: "Disconnected" }), onStep: step => steps.push(step), onStatus: status => statuses.push(status), delay: async () => { delays++; } });
  const time = tools.find(tool => tool.name === "get_current_time")!;
  const wait = tools.find(tool => tool.name === "wait")!;
  assert.equal(JSON.parse(await time.invoke({})).error, "Disconnected");
  assert.equal(JSON.parse(await wait.invoke({ seconds: 1, reason: "Requested" })).is_error, true);
  assert.equal(delays, 0); assert.deepEqual(statuses, []);
  enabled = true;
  assert.equal(JSON.parse(await time.invoke({ timeZone: "Asia/Kolkata" })).utcOffset, "GMT+05:30");
  assert.equal(steps.at(-1).toolName, "get_current_time");
  assert.equal(steps.at(-1).serverName, "Local Tools");
  assert.equal(steps.at(-1).title, "Checked current time (Asia/Kolkata)");
  assert.equal(steps.at(-1).status, "completed");
  const result = JSON.parse(await wait.invoke({ seconds: 2, reason: "Recheck export" }));
  assert.equal(result.waitedSeconds, 2); assert.equal(delays, 1);
  assert.match(statuses[0], /Waiting 2 seconds/);
  assert.equal(steps.at(-1).toolName, "wait"); assert.equal(steps.at(-1).status, "completed");
  await assert.rejects(wait.invoke({ seconds: 100, reason: "Too long" }));
  assert.equal(delays, 1);
});
