import { z } from "zod";
import { findEndpoint, type EndpointEntry } from "./endpoint-inventory.js";
import { defineMcpTool } from "./types.js";
import { generatedInputSchema, validateGeneratedInput } from "./generated-contract.js";

export const toolDraftSchema = z.object({
  endpointId: z.string().uuid(),
  name: z.string().min(3).max(80).regex(/^[a-z][a-z0-9_]*$/),
  serverName: z.string().min(3).max(60).regex(/^[A-Za-z][A-Za-z0-9 -]* MCP$/),
  serverDescription: z.string().min(10).max(500),
  description: z.string().min(30).max(3000),
  generatedInput: generatedInputSchema.optional().describe("Only for schemaFallbackEligible endpoints. Draft from inspected legacy validator and handler source. Omit for endpoints with a supported native schema."),
}).strict();
export type ToolDraft = z.infer<typeof toolDraftSchema>;
export function validateDraft(raw: unknown, lookup: (id: string) => EndpointEntry | undefined = findEndpoint) {
  const draft = toolDraftSchema.parse(raw);
  const endpoint = lookup(draft.endpointId);
  if (!endpoint) throw new Error("Endpoint is no longer available.");
  if (endpoint.status === "supported") {
    if (draft.generatedInput) throw new Error("Use the existing native validator; generated schemas cannot override it.");
  } else {
    if (!endpoint.schemaFallbackEligible) throw new Error(endpoint.reason || "Endpoint cannot use an AI schema fallback.");
    if (!draft.generatedInput) throw new Error("Draft a generatedInput schema and request bindings from this endpoint's validator evidence.");
    validateGeneratedInput(draft.generatedInput, endpoint.route);
  }
  return { draft, endpoint };
}
export function materializeTool(raw: unknown, lookup: (id: string) => EndpointEntry | undefined = findEndpoint) {
  const { draft, endpoint } = validateDraft(raw, lookup);
  return Object.assign(defineMcpTool({ name: draft.name, server_name: draft.serverName, description: draft.description,
    execution_type: "http_api", method: endpoint.method as "GET", route: endpoint.route,
    zodSchema: endpoint.zodSchema, expressSchema: endpoint.expressSchema, generatedInput: draft.generatedInput }), { endpoint_id: endpoint.id, endpoint_fingerprint: endpoint.fingerprint });
}
