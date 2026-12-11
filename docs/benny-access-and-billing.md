# Benny access and billing

In `/insights`, each instructor linked to an existing Conductor account has **Suspend access** / **Restore access**. Confirm the account and record an admin-only reason when suspending access (optional when restoring). This changes only Benny access, not the Conductor login, role, instructor verification, or conversation history. Anonymous/legacy sessions without a linked account cannot be suspended.

`PATCH /api/v1/agent/users/:userId/access` accepts `{ "suspended": true, "reason": "Repeated spam" }`. It requires an authenticated, explicit LibreTexts superadmin (no campus-admin override). MongoDB `users.bennyAccess` stores the current state and latest administrator, timestamp, and reason. Server logs record state changes. This is not a complete historical audit table.

Every new chat, session creation, voice transcription, speech synthesis, and approval execution checks current database access before proceeding. Existing browser sessions cannot bypass suspension. Requests already admitted may finish; this does not cancel an in-flight provider request. The widget checks access when opened, focused, and every 30 seconds while open. Suspension is reversible from Insights.

Recent activity shows recorded user prompts in the last 24 hours. Failed or unfinished requests and voice-only requests are not counted by existing conversation storage. Analytics loads the latest 200 active-or-deleted conversations and warns when more exist. These counts support manual review; they are not an automatic spam detector. The monthly budget below uses the full usage ledger, independently of the session page limit.

## Monthly budget and suspension reasons

Each user has a $10 USD budget per UTC calendar month (the 1st at 00:00 to the start of the next month). Month-to-date metrics include records from the 1st through now, across all sessions, including deleted sessions and voice-only usage. Cached input tokens are a subset of input tokens and are not counted twice.

After each recorded provider call and before accepting a new Benny request, the server sums priced usage events for that user and month. At $10 or more it stores an automatic suspension with `source: monthly_budget` and a `budgetMonth`. Insights also reconciles the displayed users, so existing over-budget accounts are caught. Ledger failures at request admission fail closed. Already admitted work can finish and exceed $10; this is a suspension threshold, not a reserved-funds hard ceiling. Missing or unpriced historical usage cannot be included in costs.

Automatic suspensions clear on the next month’s access check or Insights refresh. Manual suspensions persist across months and require an admin-only explanation. Reasons appear above the user’s Insights card for superadmins. Benny shows a generic notice for manual suspensions and a standard budget notice for automatic pauses; administrator notes are never included in these access-error responses. `Restore access` is superadmin-only and records a waiver for the current UTC month, preventing immediate resuspension at the same total. It does not delete costs; the $10 limit applies again next month. Concurrent automatic updates cannot overwrite a manual suspension or a current-month waiver.

## Provider-reported dollars

The model responses used by Benny supply usage, not a final per-Conductor-user charge. Historical records contain aggregate input/output tokens, without enough model/cache/audio pricing detail to reconstruct exact invoices. We do not convert them to dollars or invent past costs.

`GET /api/v1/agent/billing` is superadmin-only. Configure these **server-side** environment variables to connect the separate OpenAI Costs API:

```dotenv
# An OpenAI organization admin key authorized to read costs, not the ordinary model key.
OPENAI_BILLING_ADMIN_KEY=
# The OpenAI project whose reported charges should be displayed.
OPENAI_BENNY_PROJECT_ID=
```

Do not put an admin key in client/Vite variables. Use a dedicated OpenAI project for Benny and ensure Benny's ordinary `OPENAI_API_KEY` belongs to that project. The billing setting filters reports; it does not change which project the inference key bills. If other apps share that project, their charges are included, as stated on the UI. No keys, projects, or billing settings are created automatically.

The optional, collapsed Provider billing details panel sums provider USD amounts for the current UTC calendar month, follows pagination, caches successful results for five minutes, and shows the reporting period and retrieval time. Missing configuration displays **Billing not connected**, not `$0`. Provider failures or incomplete responses display unavailable rather than a partial total. Amounts display up to six decimal places, with the raw numeric total in the tooltip. Reporting can lag and may be adjusted; this is provider-reported spend, not the final invoice.

This integration does not attribute a shared project's dollar total to individual Conductor users. OpenAI organization user IDs are not Conductor UUIDs.

## Per-user exact-rate tracking (`AgentUsageEvent`)

Alongside the project-wide OpenAI Costs API panel, every paid Benny request records its provider-reported usage and exact published-rate USD cost in MongoDB (`agentusageevents`), attributed to the authenticated Conductor `userId` (and `sessionId` when part of a chat):

- **Main chat & clarification (`gpt-6.1-sol` / `OPENAI_AGENT_MODEL`):** Captures raw Responses API `input_tokens`, `cached_tokens`, `cache_write_tokens` (`ttl_30m_tokens` / `ttl_12h_tokens`), and `output_tokens`, applying short (`≤272K`) vs. long (`>272K`) context rates.
- **Decisions API action review (`gpt-6-luna`):** Captures `input_tokens`, `cached_tokens`, and 30-minute `cache_write_tokens` with `$0` output charge per OpenAI Decisions billing.
- **Voice input (`gpt-transcribe`):** Captures provider-reported `usage.seconds` billed at `$0.0045/min` (rounded up to whole seconds).
- **Voice output (`gpt-realtime-2.1-mini`):** Captures Realtime `response.done` modality token counts (text input/cached/output, audio input/cached/output, image input/cached).
- **Embeddings (`text-embedding-3-small`):** Captures `usage.prompt_tokens` for Qdrant search calls invoked inside a Benny chat turn.

Legacy pre-tracking sessions without `AgentUsageEvent` rows are never retroactively guessed or converted to dollars; unknown/unpriced models are stored as `costStatus: "unpriced"` with `costUsd: null`. Rate table lives in `server/util/agentPricing.ts`.

Reference: [OpenAI Costs API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs) and [OpenAI Pricing](https://developers.openai.com/api/docs/pricing).

## Checks

From `server`: `node --import tsx --test util/agentBudget.test.ts util/agentAccess.test.ts util/agentBilling.test.ts util/agentPricing.test.ts util/agentSpeech.test.ts util/insightsApproval.test.ts`

From `client`: `npm test -- src/screens/conductor/Insights/BennyAccessControl.test.tsx src/utils/ChatBot.voice.test.tsx src/components/ai-elements/benny-execution.test.tsx`
