import { z } from "zod";
import snapshot from "./bootstrap.json";
import * as Book from "../api/validators/book.js";
import * as Search from "../api/validators/search.js";
import * as Project from "../api/validators/projects.js";
import * as File from "../api/validators/projectfiles.js";
import * as Writes from "../api/validators/project-writes.js";
import { defineMcpTool, type McpServerDefinition } from "./types.js";

// One-time compatibility seed for existing installs. Active definitions live in
// persistence; new tools are registered by endpoint ID, not added to this file.
const bindings = Object.fromEntries(Object.entries({ Book, Search, Project, File, Writes })
  .flatMap(([prefix, module]) => Object.entries(module).map(([name, value]) => [`${prefix}.${name}`, value])));
const vectorQuery = z.object({
  query: z.string().min(1).describe("Semantic search query describing the topic, feature, or technical question."),
  limit: z.number().int().min(1).max(10).default(3).optional().describe("Maximum number of results to return (default 3)."),
});
export const BOOTSTRAP_SERVERS = snapshot.servers as McpServerDefinition[];
export const BOOTSTRAP_TOOLS = snapshot.tools.map(record => defineMcpTool({
  ...record,
  execution_type: record.execution_type as "http_api" | "vector_kb" | "vector_tickets",
  method: record.method as "GET" | "POST" | "PATCH" | "VECTOR",
  ...(record.validator.startsWith("Writes.") ? { expressSchema: bindings[record.validator] as any }
    : { zodSchema: record.validator === "vectorQuery" ? vectorQuery : bindings[record.validator] as z.ZodTypeAny }),
}));
