import crypto from "crypto";
import { z } from "zod";
import type { Schema as ExpressSchema } from "express-validator";
import { expressSchemaToJson } from "./express-schema.js";
import { validateGeneratedInput, type GeneratedInput } from "./generated-contract.js";

export const MCP_TOOLS_COLLECTION = "mcp_tools";

export type McpServerName = string;

export interface McpServerDefinition {
  id: string;
  name: McpServerName;
  description: string;
  icon: "projects" | "books" | "insights" | "local";
  enabled: boolean;
}

export interface McpToolInputSchema {
  type: "object";
  required: string[];
  properties: Record<string, any>;
}

export interface McpToolDefinition {
  id: string;
  name: string;
  server_name: McpServerName;
  description: string;
  execution_type:
    | "http_api"
    | "vector_kb"
    | "vector_tickets"
    | "local_session"
    | "local_screen";
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "VECTOR" | "LOCAL";
  route: string;
  zodSchema?: z.ZodTypeAny;
  expressSchema?: ExpressSchema;
  generatedInput?: GeneratedInput;
  input_schema: McpToolInputSchema;
  enabled: boolean;
  server_enabled: boolean;
  is_local_tool?: boolean;
  endpoint_id?: string;
  endpoint_fingerprint?: string;
}

/**
 * Deterministic UUID v5-like generator from a string key so Qdrant point IDs stay stable
 */
export function deterministicUuid(key: string): string {
  const hash = crypto.createHash("sha256").update(key).digest("hex");
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    "4" + hash.slice(13, 16),
    "8" + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join("-");
}

/**
 * Converts a Conductor Express Zod validator (which may wrap `params`, `query`, `body`,
 * or be a flat `z.object`) into a clean flat JSON `input_schema` for the AI agent using Zod v4's `z.toJSONSchema()`.
 */
export function zodValidatorToMcpInputSchema(
  validator?: z.ZodTypeAny
): McpToolInputSchema {
  if (!validator) {
    return {
      type: "object",
      required: [],
      properties: {},
    };
  }

  try {
    const raw = z.toJSONSchema(validator, {
      unrepresentable: "any",
      io: "input",
    }) as Record<string, any>;

    const topProps = raw.properties || {};
    const hasExpressEnvelope = ["params", "query", "body"].some(
      (key) => topProps[key]?.type === "object"
    );

    if (!hasExpressEnvelope) {
      const cleanProps = { ...topProps };
      return {
        type: "object",
        required: Array.isArray(raw.required) ? raw.required : [],
        properties: cleanProps,
      };
    }

    const mergedProperties: Record<string, any> = {};
    const mergedRequired = new Set<string>();

    for (const sectionKey of ["params", "query", "body"]) {
      const section = topProps[sectionKey];
      if (section && typeof section === "object" && section.properties) {
        for (const [propName, propDef] of Object.entries(section.properties)) {
          mergedProperties[propName] = propDef;
        }
        if (Array.isArray(section.required)) {
          for (const reqKey of section.required) {
            mergedRequired.add(reqKey);
          }
        }
      }
    }

    return {
      type: "object",
      required: Array.from(mergedRequired),
      properties: mergedProperties,
    };
  } catch (error) {
    throw new Error("Could not derive MCP input schema from its validator", { cause: error });
  }
}

/**
 * Helper to define an MCP tool whose `input_schema` is automatically derived from its Zod validator
 */
export function defineMcpTool(config: {
  name: string;
  server_name: McpServerName;
  description: string;
  execution_type:
    | "http_api"
    | "vector_kb"
    | "vector_tickets"
    | "local_session"
    | "local_screen";
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "VECTOR" | "LOCAL";
  route: string;
  zodSchema?: z.ZodTypeAny;
  expressSchema?: ExpressSchema;
  generatedInput?: GeneratedInput;
  is_local_tool?: boolean;
}): McpToolDefinition {
  if ([config.zodSchema, config.expressSchema, config.generatedInput].filter(Boolean).length > 1) throw new Error("Choose exactly one API validator source");
  return {
    id: deterministicUuid(`${config.server_name}:${config.name}`),
    name: config.name,
    server_name: config.server_name,
    description: config.description,
    execution_type: config.execution_type,
    method: config.method,
    route: config.route,
    zodSchema: config.zodSchema,
    expressSchema: config.expressSchema,
    generatedInput: config.generatedInput,
    input_schema: toolInputSchema(config),
    enabled: true,
    server_enabled: true,
    ...(config.is_local_tool ? { is_local_tool: true } : {}),
  };
}

export function toolInputSchema(tool: { zodSchema?: z.ZodTypeAny; expressSchema?: ExpressSchema; generatedInput?: GeneratedInput }) {
  if (tool.generatedInput) return validateGeneratedInput(tool.generatedInput).schema;
  return tool.expressSchema ? expressSchemaToJson(tool.expressSchema) : zodValidatorToMcpInputSchema(tool.zodSchema);
}

/**
 * Computes a SHA-256 content fingerprint of a tool's static spec + Zod-derived `input_schema`.
 * Excludes `enabled` / `server_enabled` so toggling connections doesn't re-embed vectors.
 */
export function computeContentHash(tool: McpToolDefinition): string {
  // Always refresh input_schema from zodSchema before hashing
  tool.input_schema = toolInputSchema(tool);
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        name: tool.name,
        server_name: tool.server_name,
        description: tool.description,
        method: tool.method,
        route: tool.route,
        input_schema: tool.input_schema,
        ...(tool.generatedInput ? { generatedInput: tool.generatedInput } : {}),
      })
    )
    .digest("hex");
}
