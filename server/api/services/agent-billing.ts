import { z } from "zod";

const costPage = z.object({
  data: z.array(z.object({ results: z.array(z.object({
    project_id: z.string(),
    amount: z.object({ value: z.number().finite(), currency: z.literal("usd") }),
  })) })),
  has_more: z.boolean(),
  next_page: z.string().nullable().optional(),
});

// Provider amounts only: never infer dollars from incomplete historical token totals.
export async function readAgentBilling(
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
  now = new Date()
) {
  const adminKey = env.OPENAI_BILLING_ADMIN_KEY?.trim();
  const projectId = env.OPENAI_BENNY_PROJECT_ID?.trim();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const period = { start: start.toISOString(), end: now.toISOString() };
  if (!adminKey || !projectId) return { status: "not_configured" as const, ...period };

  const params = new URLSearchParams({
    start_time: String(Math.floor(start.getTime() / 1000)),
    end_time: String(Math.floor(now.getTime() / 1000)),
    bucket_width: "1d", limit: "31",
    "project_ids[]": projectId, "group_by[]": "project_id",
  });
  let amount = 0;
  const cursors = new Set<string>();
  const signal = AbortSignal.timeout(15000);
  for (let page = 0; page < 50; page++) {
    const response = await request(`https://api.openai.com/v1/organization/costs?${params}`, {
      headers: { Authorization: `Bearer ${adminKey}` }, signal,
    });
    if (!response.ok) throw new Error(`Billing provider returned ${response.status}`);
    const result = costPage.parse(await response.json());
    for (const bucket of result.data) for (const row of bucket.results) {
      if (row.project_id !== projectId) throw new Error("Unexpected billing project");
      amount += row.amount.value;
    }
    if (!result.has_more) return {
      status: "available" as const, amount, currency: "USD", projectId,
      ...period, fetchedAt: now.toISOString(),
    };
    if (!result.next_page || cursors.has(result.next_page)) throw new Error("Incomplete billing response");
    cursors.add(result.next_page);
    params.set("page", result.next_page);
  }
  throw new Error("Incomplete billing response");
}

// Avoid repeated organization API reads as admins refresh the page.
let cached: { key: string; expires: number; value: Awaited<ReturnType<typeof readAgentBilling>> } | undefined;
export async function getAgentBilling() {
  const key = `${process.env.OPENAI_BENNY_PROJECT_ID}:${process.env.OPENAI_BILLING_ADMIN_KEY}:${new Date().toISOString().slice(0, 7)}`;
  if (cached?.key === key && cached.expires > Date.now()) return cached.value;
  const value = await readAgentBilling();
  cached = { key, value, expires: Date.now() + 300000 };
  return value;
}
