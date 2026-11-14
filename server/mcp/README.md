# Insights tool registration

The **Ask Insights** panel on `/insights` is a separate superadmin assistant. It
can search backend endpoints, inspect their real validators and handler evidence,
inspect existing MCP definitions, and propose a new tool. It cannot execute the
endpoint. Registration requires clicking **Approve** on a saved proposal.

## Storage and execution

- `conductor_api_endpoints` in Qdrant is a derived search index of Express routes,
  including unsupported routes. It is not an execution allowlist.
- Express `validateZod` middleware and supported declarative Express validators
  carry schema metadata. `registerApiRouter` reads the actual route stack after
  registration, without invoking handlers. Unsupported legacy chains, special
  transports, ambiguous flattened parameters, and protected integration/admin
  routes cannot be registered as tools.
- Search text comes from handler names, available comments, route and parameter
  names. It is not an AI-certified description of behavior. The assistant reads
  the schema and handler source before drafting a description for human review.
- New definitions are saved in MongoDB `McpToolRegistration` records after an
  authenticated approval claim. Name reservations prevent concurrent overwrites.
  The derived `mcp_tools` Qdrant point supplies semantic search and connection flags.
- Runtime hydration requires the registration record and resolves its endpoint
  ID against the current in-process route inventory. The model cannot supply a
  URL, executable code, input schema, transport, or replacement validator.
- Endpoint fingerprints are checked at registration and hydration. Changed
  endpoints disable old definitions until reviewed again. Existing backend
  authorization and Benny's review/approval permits still apply on execution.
- Both Qdrant collections use paginated reads. Endpoint embeddings are refreshed
  only when their contract/handler fingerprint changes. Keyword search remains
  available while the first vector index is building or vector search fails.

## Migration

The former `servers/*.mcp.ts` definitions are preserved in `bootstrap.json` solely
for compatibility and fresh installations. `bootstrap.ts` binds those migration
records to their original validators. Existing Qdrant points keep their stored
descriptions and enabled states; synchronization no longer prunes definitions
absent from source files. New tools require no changes to the bootstrap snapshot.

Adding an actual backend endpoint still requires deploying that endpoint. Once
deployed, route discovery picks it up and the endpoint index can be synchronized
from the panel. Adding a tool for an existing supported endpoint requires no deploy.

## Approval and operations

All `/agent/admin/*` routes require authenticated superadmin access. Conversations
and proposals are owner-scoped. Proposals expire after 30 minutes, are immutable,
and use an atomic state transition before registration. Denial does not write a
tool. A failed registration can be explicitly retried within its approval window.
No approval path calls a book/project endpoint to test it.

`OPENAI_INSIGHTS_AGENT_MODEL` optionally selects the admin model; otherwise it uses
`OPENAI_AGENT_MODEL` or the existing default. It shares the existing MongoDB,
Qdrant, and OpenAI configuration. The agent's last 16 user/assistant messages are
included in a new turn; discovery traces are retained for the admin UI.

Focused checks: `node --import tsx --test util/endpointInventory.test.ts
util/insightsApproval.test.ts util/mcpDynamicRegistry.test.ts` from `server`.
