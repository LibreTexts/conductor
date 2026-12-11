// Character limits, not token budgets. Each tool result is bounded independently.
export const TOOL_RESULT_MAX_CHARS = 14_000;
export const TRACE_PREVIEW_MAX_CHARS = 6_000;
const TRUNCATION_NOTICE = "\n… [truncated: request fewer results or a specific item for more detail]";

export function formatToolOutput(value: unknown, maxChars = TOOL_RESULT_MAX_CHARS): string {
  let formatted: string;
  if (typeof value === "string") {
    try {
      formatted = JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      // Preserve already-indented partial JSON and ordinary text verbatim.
      formatted = value;
    }
  } else {
    formatted = JSON.stringify(value, null, 2) ?? "";
  }
  if (formatted.length <= maxChars) return formatted;
  return formatted.slice(0, Math.max(0, maxChars - TRUNCATION_NOTICE.length)) +
    TRUNCATION_NOTICE.slice(0, maxChars);
}

export function formatToolTracePreview(value: unknown): string {
  return formatToolOutput(value, TRACE_PREVIEW_MAX_CHARS);
}
