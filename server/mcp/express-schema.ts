import { checkSchema, validationResult, matchedData, type Schema } from "express-validator";

/** Public express-validator schema format; no inspection of private chain internals. */
export function expressSchemaToJson(schema: Schema) {
  const properties: Record<string, any> = {};
  const required: string[] = [];
  const supported = new Set(["in", "errorMessage", "optional", "exists", "isString", "isLength", "isIn", "isBoolean", "isInt", "isFloat", "isArray", "isObject", "isEmail", "isURL", "isUUID"]);
  for (const [name, rules] of Object.entries(schema)) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error(`Unsupported nested/wildcard field: ${name}`);
    if (typeof rules.in !== "string" || !["body", "params", "query"].includes(rules.in)) throw new Error(`Explicit input location required: ${name}`);
    for (const [rule, options] of Object.entries(rules)) {
      if (!supported.has(rule) || (options && typeof options === "object" && ("if" in options || "negated" in options))) {
        throw new Error(`Cannot safely expose express-validator rule ${name}.${rule}; use supported declarative rules or Zod`);
      }
    }
    if (rules.optional && rules.optional !== true) throw new Error(`Conditional optional input unsupported: ${name}`);
    const field: Record<string, any> = {};
    if (rules.isString) field.type = "string";
    if (rules.isBoolean) field.type = "boolean";
    if (rules.isInt) field.type = "integer";
    if (rules.isFloat) field.type = "number";
    if (rules.isArray) field.type = "array";
    if (rules.isObject) field.type = "object";
    const length = typeof rules.isLength === "object" ? rules.isLength.options as any : undefined;
    if (length?.min !== undefined) field.minLength = length.min;
    if (length?.max !== undefined) field.maxLength = length.max;
    const choices = typeof rules.isIn === "object" ? rules.isIn.options as any : undefined;
    if (choices) field.enum = Array.isArray(choices[0]) ? choices[0] : choices;
    for (const [rule, format] of [["isEmail", "email"], ["isURL", "uri"], ["isUUID", "uuid"]]) {
      if ((rules as any)[rule]) { field.type = "string"; field.format = format; }
    }
    for (const rule of ["isInt", "isFloat"]) {
      const options = (rules as any)[rule]?.options;
      if (options?.min !== undefined) field.minimum = options.min;
      if (options?.max !== undefined) field.maximum = options.max;
    }
    if (!rules.optional) required.push(name);
    properties[name] = field;
  }
  return { type: "object" as const, properties, required };
}

export async function parseExpressToolInput(schema: Schema, input: Record<string, any>) {
  expressSchemaToJson(schema); // Unsupported rules fail explicitly, never become empty schemas.
  const req: any = { body: {}, params: {}, query: {} };
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(schema, key)) throw new Error(`Unknown tool parameter: ${key}`);
    req[schema[key].in as string][key] = value;
  }
  for (const chain of checkSchema(schema)) await chain.run(req);
  const errors = validationResult(req);
  if (!errors.isEmpty()) throw new Error(`Invalid tool parameters: ${errors.array().map(e => e.param).join(", ")}`);
  return { params: matchedData(req, { locations: ["params"] }), query: matchedData(req, { locations: ["query"] }), body: matchedData(req, { locations: ["body"] }) };
}
