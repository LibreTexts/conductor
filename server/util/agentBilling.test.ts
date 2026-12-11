import { it } from "node:test";
import assert from "node:assert/strict";
import { readAgentBilling } from "../api/services/agent-billing.js";
const env = { OPENAI_BILLING_ADMIN_KEY: "test-key", OPENAI_BENNY_PROJECT_ID: "proj-benny" };
const now = new Date("2026-12-07T19:30:00Z");
const result = (value: number, more = false) => ({ data: [{ results: [{ project_id: "proj-benny", amount: { value, currency: "usd" } }] }], has_more: more, next_page: more ? "next" : null });

it("does not invent zero spend or call the provider without billing configuration", async () => {
  const value = await readAgentBilling({}, (() => { throw new Error("must not fetch"); }) as any, now);
  assert.equal(value.status, "not_configured"); assert.equal("amount" in value, false);
});
it("uses provider dollar amounts, scopes every page to one project, and retains the reporting period", async () => {
  const urls: URL[] = [];
  const value = await readAgentBilling(env, (async (url: string, options: any) => {
    urls.push(new URL(url)); assert.equal(options.headers.Authorization, "Bearer test-key");
    return new Response(JSON.stringify(result(urls.length === 1 ? 1.125 : 0.375, urls.length === 1)));
  }) as any, now);
  assert.equal(value.status, "available");
  if (value.status !== "available") return;
  assert.equal(value.amount, 1.5); assert.equal(value.start, "2026-12-01T00:00:00.000Z");
  assert.equal(value.end, now.toISOString()); assert.equal(urls[1].searchParams.get("page"), "next");
  for (const url of urls) assert.equal(url.searchParams.get("project_ids[]"), "proj-benny");
  assert.equal(JSON.stringify(value).includes("test-key"), false);
});
it("rejects provider errors, mixed projects/currencies, and partial pagination instead of displaying a false total", async () => {
  for (const response of [new Response("denied", { status: 403 }),
    new Response(JSON.stringify(result(1)).replace("proj-benny", "other")),
    new Response(JSON.stringify(result(1)).replace("usd", "eur")),
    new Response(JSON.stringify({ ...result(1, true), next_page: null }))]) {
    await assert.rejects(readAgentBilling(env, (async () => response) as any, now));
  }
});
