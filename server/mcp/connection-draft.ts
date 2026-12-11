import { z } from "zod";

export const connectionTargetSchema = z.object({
  targetType: z.enum(["server", "tool"]).describe("server changes an entire MCP group; tool changes only the named tool."),
  targetName: z.string().min(1).max(100).describe("Exact server or tool name returned by find_tools."),
}).strict();
export const connectionDraftSchema = connectionTargetSchema.extend({
  enabled: z.boolean(),
  serverName: z.string().min(1).max(100),
}).strict();
export type ConnectionDraft = z.infer<typeof connectionDraftSchema>;
type Network = { servers: { name: string; enabled: boolean; tools: { name: string; enabled: boolean }[] }[]; localServer?: { name: string; enabled: boolean; tools: { name: string; enabled: boolean }[] } };

export function resolveConnectionTarget(raw: unknown, enabled: boolean, network: Network): ConnectionDraft {
  const target = connectionTargetSchema.parse(raw);
  const servers = [...network.servers, ...(network.localServer ? [network.localServer] : [])];
  const matches = servers.filter(server => target.targetType === "server" ? server.name === target.targetName : server.tools.some(tool => tool.name === target.targetName));
  if (matches.length !== 1) throw new Error("Target not found or ambiguous. Inspect the exact MCP/tool name with find_tools.");
  return { ...target, enabled, serverName: matches[0].name };
}
export function connectionDescription(draft: ConnectionDraft) {
  const action = draft.enabled ? "Reconnect" : "Disconnect";
  return draft.targetType === "server"
    ? `${action} ${draft.targetName} for all Benny users. This changes access to the entire group; individual tool switches are preserved.`
    : `${action} ${draft.targetName} in ${draft.serverName} for all Benny users. Other tool switches are unchanged.${draft.enabled ? " The MCP group must also be connected for this tool to run." : ""}`;
}
