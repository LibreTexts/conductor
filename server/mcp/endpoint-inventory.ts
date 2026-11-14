import { createHash } from "node:crypto";
import { z } from "zod";
import { ENDPOINT_VALIDATOR, LEGACY_VALIDATOR_SOURCE, type EndpointValidator } from "./endpoint-metadata.js";
import { deterministicUuid, toolInputSchema, type McpToolInputSchema } from "./types.js";

export interface EndpointEntry extends EndpointValidator {
  id: string; method: string; route: string; handler: string; purpose: string;
  middleware: string[]; input_schema?: McpToolInputSchema;
  status: "supported" | "unsupported"; reason?: string; fingerprint: string;
  handlerSource: string;
  schemaFallbackEligible?: boolean;
  validatorEvidence?: { selection: unknown[]; source: string }[];
}
const endpoints = new Map<string, EndpointEntry>();
export const endpointId = (method: string, route: string) => deterministicUuid(`${method.toUpperCase()} ${route}`);
export const listEndpoints = () => [...endpoints.values()];
export const findEndpoint = (id: string) => endpoints.get(id);
export function endpointForRoute(method: string, route: string) {
  return endpoints.get(endpointId(method, route)) || (route === "/project" ? endpoints.get(endpointId(method, "/project/:projectID?")) : undefined);
}
export function publicEndpoint(entry: EndpointEntry, includeSource = false) {
  const { zodSchema, expressSchema, handlerSource, validatorEvidence, ...data } = entry;
  return { ...data, ...(includeSource ? { handlerSource: handlerSource.slice(0, 24000),
    handlerSourceTruncated: handlerSource.length > 24000,
    validatorEvidence: validatorEvidence?.map(e => ({ ...e, source: e.source.slice(0, 24000), truncated: e.source.length > 24000 })) } : {}) };
}

// Called after Express registers its routes. No handlers are executed by discovery.
export function registerApiRouter(router: { stack: any[] }) {
  endpoints.clear();
  for (const layer of router.stack) {
    const route = layer.route;
    if (!route || typeof route.path !== "string") continue;
    for (const method of Object.keys(route.methods).filter(m => route.methods[m])) {
      if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
      const handlers = route.stack.filter((s: any) => !s.method || s.method === method).map((s: any) => s.handle);
      const names = handlers.map((fn: Function) => fn.name || "anonymous");
      const last = handlers.at(-1);
      const source = last ? Function.prototype.toString.call(last) : "";
      const validators = handlers.map((fn: any) => fn[ENDPOINT_VALIDATOR]).filter(Boolean) as EndpointValidator[];
      const validator = validators[0] || {};
      const validatorEvidence = handlers.map((fn: any) => fn[LEGACY_VALIDATOR_SOURCE]).filter(Boolean);
      const transportBlocked = names.some((name: string) => /upload|multer|stream|download|proxy/i.test(name)) || /req\.(file|files)\b|res\.(download|sendFile|redirect)\(/.test(source);
      const protectedRoute = /^\/(agent|auth|oauth|apiclient|payments|store\/webhook)(\/|$)/i.test(route.path);
      const schemaFallbackEligible = !validators.length && validatorEvidence.length > 0 && !transportBlocked && !protectedRoute
        && source.length <= 24000 && validatorEvidence.every((e: any) => e.source.length <= 24000);
      let reason: string | undefined;
      let input_schema: McpToolInputSchema | undefined;
      try {
        if (transportBlocked) throw new Error("This operation requires a file, stream, redirect, or special transport adapter.");
        if (protectedRoute) throw new Error("Authentication, agent administration, and payment integration routes cannot be exposed as instructor tools.");
        if (validators.length !== 1) throw new Error(validators.length ? "Multiple input validators require an explicit request adapter." : schemaFallbackEligible ? "Legacy validator source available. Insights can draft a JSON input schema and request bindings for approval." : "No supported validator metadata or complete legacy validator evidence available.");
        if (validator.zodSchema) {
          // Never silently widen an unrepresentable type for a newly registered tool.
          const raw: any = z.toJSONSchema(validator.zodSchema, { io: "input", unrepresentable: "throw" });
          const seen = new Set<string>();
          for (const location of ["params", "query", "body"]) {
            for (const key of Object.keys(raw.properties?.[location]?.properties || {})) {
              if (seen.has(key)) throw new Error(`Parameter ${key} occurs in multiple request locations.`);
              seen.add(key);
            }
          }
        }
        input_schema = toolInputSchema(validator);
        for (const match of route.path.matchAll(/:([A-Za-z0-9_]+)(\?)?/g)) {
          if (!match[2] && !input_schema.properties[match[1]]) throw new Error(`Route parameter ${match[1]} is absent from the input validator.`);
        }
      } catch (err) { reason = err instanceof Error ? err.message : "Unsupported input contract."; }
      const handler = last?.name || "anonymous";
      const purpose = handler.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ");
      const comment = (source.match(/\/\*\*[\s\S]*?\*\//)?.[0] || "").replace(/[/*]/g, " ").replace(/\s+/g, " ").slice(0, 700);
      const fingerprint = createHash("sha256").update(JSON.stringify({ method, path: route.path, schema: input_schema, handlers: handlers.map((fn: Function) => fn.toString()), ...(validatorEvidence.length ? { validatorEvidence } : {}) })).digest("hex");
      const entry: EndpointEntry = { id: endpointId(method, route.path), method: method.toUpperCase(), route: route.path,
        handler, purpose: `${purpose}${comment ? `. ${comment}` : ""}`, middleware: names.slice(0, -1),
        ...validator, input_schema, status: reason ? "unsupported" : "supported", reason, fingerprint, handlerSource: source,
        schemaFallbackEligible, validatorEvidence };
      endpoints.set(entry.id, entry);
    }
  }
  return listEndpoints();
}
