import { z } from "zod";
import type { McpToolDefinition } from "./types.js";
import { parseExpressToolInput } from "./express-schema.js";
import { parseGeneratedInput } from "./generated-contract.js";

export async function parseHttpToolInput(tool: McpToolDefinition, input: Record<string, any>) {
  if (tool.generatedInput) return parseGeneratedInput(tool.generatedInput, input);
  if (tool.expressSchema) return parseExpressToolInput(tool.expressSchema, input);
  if (!tool.zodSchema) throw new Error(`HTTP tool ${tool.name} has no API validator`);
  const json = z.toJSONSchema(tool.zodSchema, { unrepresentable: "any", io: "input" }) as any;
  const sections = ["params", "query", "body"] as const;
  if (!sections.some(section => json.properties?.[section]?.type === "object")) {
    const value = tool.zodSchema.parse(input) as Record<string, any>;
    return { params: {}, query: tool.method === "GET" ? value : {}, body: tool.method === "GET" ? {} : value };
  }
  const request: Record<string, any> = {};
  for (const section of sections) {
    const fields = json.properties?.[section]?.properties;
    if (fields) request[section] = Object.fromEntries(Object.entries(input).filter(([key]) => Object.hasOwn(fields, key)));
  }
  const parsed = tool.zodSchema.parse(request) as Record<string, any>;
  return { params: parsed.params || {}, query: parsed.query || {}, body: parsed.body || {} };
}
