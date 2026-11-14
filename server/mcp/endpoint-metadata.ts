import type { z } from "zod";
import type { Schema } from "express-validator";

export type EndpointValidator = { zodSchema?: z.ZodTypeAny; expressSchema?: Schema };
export const ENDPOINT_VALIDATOR = Symbol.for("conductor.endpoint.validator");
export const LEGACY_VALIDATOR_SOURCE = Symbol.for("conductor.endpoint.legacy-source");
const capturedFactories = new WeakSet<object>();

// Capture evidence when the existing factory builds middleware, without interpreting
// private Express internals or changing its validation behavior.
export function captureLegacyValidatorSource(api: { validate?: (...args: any[]) => any }) {
  if (!api.validate || capturedFactories.has(api)) return;
  capturedFactories.add(api);
  const original = api.validate;
  api.validate = function (...args: any[]) {
    const handlers = original.apply(this, args);
    const first = [handlers].flat(Infinity).find(handler => typeof handler === "function");
    if (first) Object.defineProperty(first, LEGACY_VALIDATOR_SOURCE, {
      value: { selection: args, source: original.toString() }, configurable: true,
    });
    return handlers;
  };
}
export function withEndpointValidator<T extends Function>(handler: T, validator: EndpointValidator): T {
  Object.defineProperty(handler, ENDPOINT_VALIDATOR, { value: validator });
  return handler;
}
