# Benny conversation context, file uploads, and support

Benny keeps the full conversation in MongoDB. Only the model-facing copy is compacted; the transcript in the widget and Insights is not overwritten.

## Context policy

- Short conversations are unchanged. Above an estimated 6,000 history tokens, prioritize exact recent user requests and clarification answers. Shorten assistant replies first, retaining both ends so a clarification question at the end still accompanies the answer. Retain recent complete turns within the budget; exceptionally large historical requests receive an explicit excerpt marker.
- Compaction is extractive: no separate summarizer or embedding call. An archive notice explains that later user corrections update earlier requirements and assistant excerpts are not current facts or authorization. Older turns can still leave the context; this does not preserve every old requirement automatically.
- `search_conversation_memory` retrieves up to four bounded excerpts from the authenticated user's current, non-deleted conversation. It uses IDF-weighted keyword matching; project IDs retain underscores and hyphens. `startIndex` retrieves neighboring messages. It cannot search another user's conversations or a different session.
- Main-model iterations and clarification messages are bounded to an estimated 16,000 message tokens. Ordinary tool results receive 1,800 tokens; inspected tool contracts receive up to 6,000. JSON results stay valid and retain IDs, statuses, errors, permissions, and batch outcomes when they fit. Long descriptions and result lists are reduced first, favoring records whose IDs or names appear in recent user requests. An oversized essential contract or result is explicitly marked unavailable rather than presented as complete. Text-only results retain marked head/tail excerpts.
- Under further pressure, older tool results are reduced to 320 tokens, followed by removal of older complete discovery exchanges. User requirements and invocation/result pairs are retained; tool arguments and the current request are never silently shortened. If the remaining essential messages exceed the budget, the request fails with a split-request message. Raw invocation results still drive execution and checklist status; model compaction does not change those outcomes.
- Action review separately retains up to 12 dialogue messages and six tool-result messages, with bounded tool data. Tool-heavy turns cannot consume the dialogue allowance. Missing data is unknown, not proof of absence or success: search conversation memory before asking users to repeat requirements and retrieve a specific record when needed. Typed clarification answers never replace write-approval cards.
- Counts use the existing `gpt-tokenizer` as an application estimate, not provider billing counts. Tool schemas/provider framing and output are additional; the default model has room above this budget. Reassess these limits if configuring a smaller-context model.
- Stable system instructions precede variable context. Provider prompt caching can reuse eligible prefixes, but cache hits are not guaranteed and do not replace context budgeting. MongoDB reads are not model prompt caching.
- Full history is still stored in the existing per-session document. This does not change retention or MongoDB document-size limits. Search is session-local, not semantic or cross-session memory.

This is a low-cost starting policy. A later semantic-summary checkpoint or hybrid keyword/vector search should be justified by recall evaluation on real conversations, with per-user filtering and deletion propagation. Do not embed file attachments.

## Generic attachments without AI reading

**Beta paused: disabled by default.** The server must explicitly set `BENNY_ATTACHMENTS_BETA=true` to enable this feature. Capabilities control the picker and upload cards; while disabled, attachment tools are excluded from model calls and the upload endpoint rejects requests before processing files. Existing conversation attachment labels remain readable. Regular Assets uploads and Insights screenshot input are unaffected.

1. The user selects up to five files (100 MB each). File objects remain in browser memory, not localStorage.
2. `/agent/query-langgraph` accepts only strict attachment descriptors: `id`, `name`, `size`, `type`. Content/base64/URL fields are rejected. The model receives no binary data, extracted text, or OpenAI file IDs.
3. `list_attachment_actions` discovers registered file actions and their parameter schemas. Benny matches the user's request; it never assumes Assets. `prepare_attachment_action` validates the action ID, destination parameters and selected attachment IDs and returns a confirmation card. It cannot read or upload bytes.
4. The user checks the destination and filenames, then confirms. The browser sends multipart bytes to `POST /agent/attachments/:actionId` with validated destination parameters, separately from model requests.
   The confirmation appears in the scrolling conversation using the same Davis decision-card presentation as other write actions. The composer contains a paperclip beside screen sharing and an expandable file count; filenames and sizes are available in the card's details.
5. The route checks authentication, verified-instructor status, and Benny access before the existing project-file upload pipeline. Existing project membership checks, file limits/type validation, S3 storage, license defaults, and root-folder team access apply.
6. No automatic upload retries. Definite validation/access rejections display the server's reason and allow a manual retry with the same files. A lost response or possible partial upload directs the user to check the destination first, since the server may have completed all or part of the upload.

Sending a message moves its attachment names out of the draft composer and onto that message. The browser retains the files for clarification and follow-up requests, reusing the same attachment IDs without resending bytes to the model. Attachment metadata is saved in conversation history only when first sent. Switching conversations restores each conversation's local file selection; successful uploads remove the uploaded files from that selection. Reloading loses the in-memory files; their names remain in history, but files must be selected again for another upload. The feature depends on the same configured storage as the existing Assets uploader. It does not create a new storage service, support reading books, or make attachment contents searchable by Benny. Ordinary chat text is still sent to the model.

## Negative feedback

Thumbs down retains the existing feedback event and shows a dismissible Davis alert offering rephrasing or **Contact support** (`/support/contact`). Clicking the link opens the existing support form. No ticket or transcript is submitted automatically.

## Time and short waits

- `get_current_time` reads the server clock, returning UTC, a Unix timestamp in milliseconds, and the time in the requested timezone. UTC is the default; Benny must not assume the user's timezone. Timezone formatting accounts for daylight saving time.
- `wait` accepts integer `seconds` (1–10) and a short `reason`. Each active turn permits at most three waits and 20 total seconds, including concurrent calls. The asynchronous timer does not block the server or call a model while waiting. The following agent step can incur normal model usage.
- Both tools appear under Local Tools in Insights, honor its enabled/disabled controls, and produce execution traces. Waiting displays a live status. Disconnecting the chat request cancels its timer and stops the turn from continuing; this does not roll back an external action already performed.
- Wait is for a requested short pause or a bounded delay before checking a known asynchronous operation. It is not a reminder, scheduler, background monitor, or confirmation of success. Long waits require a separate persistent scheduling feature.

## Multi-step checklists

`create_checklist` creates one conversation checklist of 2–8 atomic actions per run, after the primary MCP tools are known. Each item specifies its tool and server; `invoke_tools` links the action using `checklist_item_id`, outside the endpoint parameters. This is a progress display, not a Conductor project task or authorization to execute anything.

The backend owns every status transition. Discovery and approval never mark an item complete. A matching successful tool result confirms the item; errors remain failed, missing results remain unconfirmed, and HTTP 202 means accepted but not confirmed. Preliminary lookups cannot complete a different tool's action. Completed, cancelled, running, and uncertain items cannot be automatically re-executed under the same item ID.

Checklists stream into Benny during the initial request and approval execution, persist with the assistant message, survive approval continuations, and appear in Insights history. Denial or expiry cancels the awaiting items while retaining earlier confirmed results. Conversation history includes recorded outcomes to help the model avoid repeating earlier work. A new follow-up run may create its own checklist; this is not a durable background workflow or a global deduplication system.

### Mixed reads and writes

Decisions still classifies each call independently. For a reviewed mixed batch, independent reads execute immediately and are summarized before approval. The card contains only writes; it never counts a read as a change requiring approval. Read results and completed checklist items survive approval or denial without being replayed.

A read marked `after_changes: true` outside `tool_params` is queued with the label **Read after change**. Use it for explicit ordering or reads that require the changed state, not unrelated lookups. After approval, the server executes the exact saved write subset, then runs queued reads only if every write has a conclusive successful result and the read definitions/arguments still match their reviewed fingerprints. Failed or HTTP 202 writes skip queued reads. Denial or expiry cancels them. Calls needing unknown output-derived parameters must be proposed in a later round rather than batched with guessed values. Dependency selection is model-provided; the server enforces the declared dependency and does not infer it from natural language.

### Conversation during approval

Pending approval blocks changes, not chat. The composer remains available with a notice explaining that the user can ask questions, revise, or cancel. Questions and reviewed read-only lookups leave the existing approval active. A typed yes or go-ahead cannot create an execution permit; the user must click Approve.

The session control `manage_pending_approval` accepts show, cancel, or revise; it cannot approve changes. For a still-valid proposal, show brings the exact proposal to the latest reply, including its checklist. It atomically rotates the approval ID in the existing record, preserving the reviewed arguments, fingerprint, saved continuation and original expiry. The old message displays **Approval moved to a newer message** and its old ID cannot execute anything. Repeated requests leave just one active approval.

If the latest proposal has expired, show disables that old proposal and requests current schemas and current-state read-only lookups before preparing a new one. The server requires a successful read round before a replacement write can receive approval; new writes still pass normal effects/alignment review and receive a new expiry. Failed refreshes do not yield an actionable card. Expiry is rechecked during the move to handle a deadline crossed while the model was responding. Completed, cancelled, or executing approvals are not revived, and an older expired proposal is not selected over a newer cancelled one. The widget's approval card and pending notice share an expiry clock.

Cancel and revise atomically disable the user's current pending proposal before any replacement is prepared. Revisions retain the original request and recorded outcomes as context, then go through normal review and a new approval card. Completed work is not rolled back. The old card displays **Replaced by an updated request** and can never execute. An approval already claimed for execution cannot be cancelled or replaced through this flow.

Invalidation streams to the widget immediately and is persisted on the original message. If replacement generation fails, the old proposal stays disabled rather than silently reactivating. Approval updates are also included in the final response for non-streaming consumers. Existing pending proposals support this flow without a data migration.

## Verification

Server tests cover context bounds, immutable transcripts, tool-call/result pairing, current-request protection, memory search scoping/disable, foreign-session rejection, and strict metadata-only upload preparation. Client tests cover metadata-only agent arguments, explicit binary upload, disabled uploads, uncertain outcomes, feedback/dismissal, existing approval flows, and voice. Browser checks mock all mutations; they do not upload files to production or call a paid model.

### Extending file actions

The file picker, session manifest, confirmation UI and upload client are destination-independent. Add a metadata/parameter adapter to `ATTACHMENT_ACTIONS` in `server/util/agentAttachments.ts` and its authenticated transport handlers to `attachmentTransports` in `server/api.js`. Keep each service's authorization, file validation and storage behavior. Labels, links and form-field names come from adapter code, not model-generated URLs. Unknown action IDs and extra parameters fail closed.

Only `project_assets` has a production adapter in this version. The non-project submission adapter in tests proves the contract; it is not an available feature. The discovery/preparation tools are local session helpers bridging browser-owned files to APIs. They do not turn every MCP endpoint into a file receiver: the JSON-only MCP executor currently excludes multipart endpoints. Future MCP upload tools can use this same file-reference/transport contract. No file extraction, embedding or file bytes enter model messages.

## Insights spending questions and instructor search

The superadmin-only Insights assistant has two read-only tools: `find_usage_users` resolves a name, email, user ID, or session ID across the complete history/usage collections; `get_usage_report` aggregates the usage ledger for one exact user or explicitly for all users. These tools do not execute MCP endpoints, modify accounts, or require approval cards. Usage queries remain available when the MCP index is offline.

Examples: “How much did info@libretexts.org spend this week?”, “Show that user's month-to-date, year-to-date and all-time costs,” and “Project their spending at month end.” Weeks start Monday; calendar periods use UTC. Custom ranges use an inclusive start date and exclusive end date. Reports preserve saved per-call calculated costs rather than asking the model to guess rates or reprice old calls. Cached tokens are shown separately without adding them to total tokens again. Unknown prices and pre-tracking activity are not treated as free. These are calculated costs, not provider invoices.

Optional period-end projections extrapolate the recorded average daily cost over the elapsed calendar period. They are estimates, ignore future budget caps/suspensions and usage/pricing changes, and can understate spend when tracking is incomplete. No projection is returned for an empty period, unknown prices, or less than 24 hours elapsed. All-time and custom reports do not have single period-end projections; they can serve as observed baselines for explicit future monthly forecasts.

The instructor section uses Davis search controls and nine cards per page. Search covers all recorded user/session identities, independently of the 200-session transcript cap. Selecting a result loads the chosen user's sessions and includes an older matched session even if it falls outside their latest 200. Monetary totals use the full usage ledger; history-derived counts are still limited to the displayed session selection. Global summary cards remain global when viewing one instructor.

Usage reports now also produce a structured spending chart, saved directly with the Insights assistant message. Daily UTC buckets (monthly for all-time or ranges longer than 366 days) come from the same aggregation as the report total. Empty buckets mean no recorded usage, not proof of free usage. The server checks the series sum against the reported total; incomplete/truncated series are not plotted. The chart data bypasses the language model, so it cannot invent points and does not consume model context. Up to six reports/charts can be compared in one response.

Charts provide recorded daily/monthly and cumulative views, pointer/keyboard inspection, and a data table using Davis controls. Requested period-end projections appear as a separate dashed cumulative line after the observed period. Only an individual user's current-month cumulative chart has the $10 reference; waivers are labeled, and combined-user charts have no individual budget line. Unknown prices remain visible and disable projections. Saved charts are snapshots with an as-of time; ask for a new report to refresh them. Earlier messages without chart data remain readable.

Explicit multi-month forecasts use `forecastThroughMonth` (inclusive YYYY-MM) and optional `forecastStartMonth`, up to 60 months ahead. The selected `period` supplies the observed baseline. Monthly estimates are computed server-side using actual UTC month lengths, with recorded current-month spend plus only its remaining forecast time. The assistant receives those calculated monthly values; the matching chart is persisted directly. Monthly forecast charts default to per-month bars, distinguish recorded versus estimated portions, allow cumulative inspection, and omit the single-month $10 line. `chartInterval` and `chartView` also let historical charts follow requested grouping and display mode. Old chart snapshots remain unchanged; request a fresh forecast to use the new range.
