import { Ajv, type ValidateFunction } from "ajv";
import { z } from "zod";
import type { McpToolInputSchema } from "./types.js";

// JSON data only: no generated JavaScript, remote references or validator replacement.
export const generatedInputSchema = z.object({
  schemaJson: z.string().min(2).max(24000).describe("JSON Schema object serialized as JSON. Use type, properties, required, additionalProperties:false, items, enum, const, anyOf, string length and numeric/array bounds. No $ref, patterns, formats or code."),
  bindings: z.array(z.object({ name: z.string().min(1).max(100), in: z.enum(["params", "query", "body"]) }).strict()).max(100),
  limitations: z.array(z.string().min(1).max(500)).max(20).describe("Custom validation, helper behavior or constraints that cannot be established from the inspected source. Original backend validation still applies."),
}).strict();
export type GeneratedInput = z.infer<typeof generatedInputSchema>;
const ajv = new Ajv({ strict: true, allErrors: false, ownProperties: true, validateFormats: false });
const cache = new Map<string, { schema: McpToolInputSchema; validate: ValidateFunction }>();
const keywords = new Set(["type", "properties", "required", "additionalProperties", "items", "enum", "const", "anyOf", "description", "title", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems", "uniqueItems"]);
const safeName = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !["__proto__", "prototype", "constructor"].includes(name);

function compile(schemaJson: string) {
  if (cache.has(schemaJson)) return cache.get(schemaJson)!;
  const schema = JSON.parse(schemaJson);
  let nodes = 0;
  function inspect(node: any, depth: number) {
    if (++nodes > 400 || depth > 12) throw new Error("Generated schema is too complex.");
    if (!node || typeof node !== "object" || Array.isArray(node)) throw new Error("Each schema must be an object.");
    for (const key of Object.keys(node)) if (!keywords.has(key)) throw new Error(`Unsupported generated schema keyword: ${key}`);
    if (node.type === "object") {
      if (!node.properties || Array.isArray(node.properties) || typeof node.properties !== "object" || node.additionalProperties !== false) throw new Error("Object schemas must declare properties and additionalProperties:false.");
      if (!Array.isArray(node.required) || node.required.some((key: string) => !Object.hasOwn(node.properties, key))) throw new Error("Object schemas must declare a valid required list.");
      for (const [key, value] of Object.entries(node.properties)) {
        if (!safeName(key)) throw new Error(`Unsupported property name: ${key}`);
        inspect(value, depth + 1);
      }
    } else if (node.properties || node.required || node.additionalProperties !== undefined) throw new Error("Object keywords require type:object.");
    if (node.type === "array") {
      if (!node.items) throw new Error("Array schemas must declare items.");
      inspect(node.items, depth + 1);
    } else if (node.items) throw new Error("items requires type:array.");
    if (node.anyOf) {
      if (!Array.isArray(node.anyOf) || node.anyOf.length < 2 || node.anyOf.length > 8) throw new Error("Invalid anyOf alternatives.");
      node.anyOf.forEach((child: any) => inspect(child, depth + 1));
    } else if (!node.type || Array.isArray(node.type)) throw new Error("Declare an explicit type for each input; use anyOf for alternatives.");
  }
  inspect(schema, 0);
  if (schema.type !== "object" || schema.anyOf) throw new Error("Tool inputs must be a single object schema.");
  const result = { schema: schema as McpToolInputSchema, validate: ajv.compile(schema) };
  if (cache.size >= 100) cache.delete(cache.keys().next().value!);
  cache.set(schemaJson, result);
  return result;
}

export function validateGeneratedInput(raw: unknown, route?: string) {
  const contract = generatedInputSchema.parse(raw);
  const { schema } = compile(contract.schemaJson);
  const fields = Object.keys(schema.properties);
  const bindings = new Map(contract.bindings.map(binding => [binding.name, binding.in]));
  if (bindings.size !== contract.bindings.length || fields.length !== bindings.size || fields.some(key => !bindings.has(key))) throw new Error("Every input must have exactly one request binding; no extra bindings are allowed.");
  if (route !== undefined) {
    const pathFields = new Map([...route.matchAll(/:([A-Za-z0-9_]+)(\?)?/g)].map(match => [match[1], !match[2]]));
    for (const [key, required] of pathFields) {
      if (required && (bindings.get(key) !== "params" || !schema.required.includes(key))) throw new Error(`Required URL parameter ${key} must be a required params input.`);
    }
    for (const [key, location] of bindings) {
      if (location === "params" && (!pathFields.has(key) || !["string", "integer", "number"].includes(schema.properties[key].type))) throw new Error(`Invalid URL parameter binding: ${key}`);
    }
  }
  return { contract, schema };
}

export function parseGeneratedInput(contract: GeneratedInput, input: Record<string, unknown>) {
  validateGeneratedInput(contract);
  const { validate } = compile(contract.schemaJson);
  if (!validate(input)) throw new Error(`Invalid tool inputs: ${ajv.errorsText(validate.errors)}`);
  const request: Record<"params" | "query" | "body", Record<string, unknown>> = { params: {}, query: {}, body: {} };
  for (const binding of contract.bindings) if (Object.hasOwn(input, binding.name)) request[binding.in][binding.name] = input[binding.name];
  return request;
}
