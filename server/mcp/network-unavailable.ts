export class ToolNetworkUnavailableError extends Error {
  readonly code = "TOOL_NETWORK_UNAVAILABLE";
  readonly retryAfterSeconds = 5;
  constructor(readonly cause: unknown) {
    super("Tool settings are temporarily unavailable. Wait a few seconds, then refresh the network before trying again.");
    this.name = "ToolNetworkUnavailableError";
  }
}

export function isConnectionFailure(error: unknown): boolean {
  const codes = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
  let current = error as any;
  for (let depth = 0; current && depth < 5; depth++, current = current.cause) {
    if (codes.has(current.code) || [502, 503, 504].includes(current.status) || current.message === "fetch failed") return true;
  }
  return false;
}
