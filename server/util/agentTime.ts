import { setTimeout as sleep } from "node:timers/promises";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import type { AgentStepInterface } from "../models/agenthistory.js";

export const currentTimeSchema = z.object({
  timeZone: z.string().min(1).max(100).default("UTC").refine(value => {
    try { new Intl.DateTimeFormat("en-US", { timeZone: value }); return true; }
    catch { return false; }
  }, "Use a valid time zone, such as UTC or America/Los_Angeles."),
}).strict();
export const waitSchema = z.object({
  seconds: z.number().int().min(1).max(10),
  reason: z.string().trim().min(1).max(200),
}).strict();
export const CURRENT_TIME_DESCRIPTION = "Read the actual current server time in UTC and an optional timeZone (for example America/Los_Angeles). Defaults to UTC; do not assume the user's timezone. Use for current date/time questions and time-sensitive checks instead of guessing from chat history. This does not schedule anything.";
export const WAIT_DESCRIPTION = "Pause this active turn for 1–10 seconds when the user requests a short wait or before rechecking a known asynchronous operation. At most 3 calls and 20 total seconds per turn. Waiting itself makes no model calls. It does not schedule reminders, monitor in the background, or prove an operation succeeded: use a live read tool after waiting. Never use it to bypass approvals, rate limits, or fabricate activity.";
export type TimeToolName = "get_current_time" | "wait";

export function readCurrentTime(input: z.input<typeof currentTimeSchema>, now = new Date()) {
  const { timeZone } = currentTimeSchema.parse(input);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  });
  return {
    utc: now.toISOString(), unixMilliseconds: now.getTime(),
    timeZone: formatter.resolvedOptions().timeZone,
    local: formatter.format(now),
    utcOffset: formatter.formatToParts(now).find(part => part.type === "timeZoneName")?.value,
  };
}

// Each conversation turn gets its own budget; reservations happen before awaiting
// so parallel tool calls cannot exceed the cap.
export function createBoundedWait(delay: (milliseconds: number, signal?: AbortSignal) => Promise<unknown> =
  (milliseconds, signal) => sleep(milliseconds, undefined, { signal })) {
  let reservedSeconds = 0, calls = 0;
  return async (input: z.input<typeof waitSchema>, signal?: AbortSignal, onStart?: () => void) => {
    const { seconds } = waitSchema.parse(input);
    signal?.throwIfAborted();
    if (calls >= 3 || reservedSeconds + seconds > 20) throw new Error("Wait budget reached: at most 3 waits and 20 total seconds per turn. Do not keep retrying; explain the limit to the user.");
    calls++; reservedSeconds += seconds;
    const startedAt = new Date().toISOString();
    const started = performance.now();
    onStart?.();
    await delay(seconds * 1000, signal);
    signal?.throwIfAborted();
    return { waitedSeconds: seconds, elapsedMs: Math.round(performance.now() - started), startedAt, finishedAt: new Date().toISOString(), remainingWaitSeconds: 20 - reservedSeconds, remainingWaitCalls: 3 - calls };
  };
}

export function createTimeTools({ canUse, onStep, onStatus, signal, delay }: {
  canUse: (name: TimeToolName) => { enabled: boolean; reason?: string };
  onStep: (step: Omit<AgentStepInterface, "stepNumber">) => void;
  onStatus: (message: string) => void;
  signal?: AbortSignal;
  delay?: (milliseconds: number, signal?: AbortSignal) => Promise<unknown>;
}) {
  const wait = createBoundedWait(delay);
  async function execute(name: TimeToolName, input: Record<string, unknown>, title: string, action: () => Promise<unknown> | unknown) {
    const started = performance.now();
    try {
      signal?.throwIfAborted();
      const access = canUse(name);
      if (!access.enabled) throw new Error(access.reason || "This local tool is disabled.");
      const result = JSON.stringify(await action());
      onStep({ toolType: name, toolName: name, serverName: "Local Tools", title, input, outputPreview: result, durationMs: Math.round(performance.now() - started), status: "completed" });
      return result;
    } catch (error) {
      const result = JSON.stringify({ is_error: true, error: error instanceof Error ? error.message : "Tool could not complete." });
      onStep({ toolType: name, toolName: name, serverName: "Local Tools", title: name === "wait" ? "Wait did not complete" : "Could not read current time", input, outputPreview: result, durationMs: Math.round(performance.now() - started), status: "error" });
      if (signal?.aborted) throw error;
      return result;
    }
  }
  return [
    new DynamicStructuredTool({ name: "get_current_time", description: CURRENT_TIME_DESCRIPTION, schema: currentTimeSchema,
      func: input => execute("get_current_time", input, `Checked current time (${input.timeZone})`, () => readCurrentTime(input)) }),
    new DynamicStructuredTool({ name: "wait", description: WAIT_DESCRIPTION, schema: waitSchema,
      func: input => execute("wait", input, `Waited ${input.seconds} ${input.seconds === 1 ? "second" : "seconds"}`, () => wait(input, signal, () => onStatus(`Waiting ${input.seconds} ${input.seconds === 1 ? "second" : "seconds"} — ${input.reason}`))) }),
  ];
}
