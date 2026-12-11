import { encode, decode } from "gpt-tokenizer";

const size = (value: string) => encode(value).length;
const NOTICE = "Partial tool data. Omitted values are unknown, not absent. Query a specific item for missing details; never infer success or permission from omissions.";
const protectedKey = /^(?:.*(?:id|uuid)|name|title|slug|url|status|http_status|success|is_error|err|error|errMsg|code|permission.*|access|visibility|role|license|published|enabled|pending|executed)$/i;
const contractKey = /^(?:input_schema|schema|properties|required|bindings|validatorEvidence|handlerSource)$/;

/** Shorten data without manufacturing facts or cutting JSON mid-field. Raw
 * results still drive execution/checklist handling; only the model copy changes. */
export function compactToolContent(content: string, budget = 1800, focus = ""): string {
  if (size(content) <= budget) return content;
  let source: any;
  try { source = JSON.parse(content); } catch {
    const allowance = Math.max(0, budget - size(NOTICE) - 30);
    const encoded = encode(content);
    const head = Math.ceil(allowance * 0.65), tail = allowance - head;
    return `${decode(encoded.slice(0, head))}\n[… omitted …]\n${tail ? decode(encoded.slice(-tail)) : ""}\n${NOTICE}`;
  }
  // Whitespace alone can consume much of an API response's budget.
  const compact = JSON.stringify(source);
  if (size(compact) <= budget) return compact;
  const focusLower = focus.toLowerCase();
  const mentioned = (value: string) => {
    const index = focusLower.indexOf(value.toLowerCase());
    return index >= 0 && !/[\p{L}\p{N}_-]/u.test(focusLower[index - 1] || " ")
      && !/[\p{L}\p{N}_-]/u.test(focusLower[index + value.length] || " ");
  };
  const relevance = (record: any): number => !record || typeof record !== "object" ? 0
    : Object.entries(record).reduce((score, [key, value]) => score + (protectedKey.test(key) && typeof value === "string" && value.length >= 3 && mentioned(value) ? 1 : 0), 0);
  for (const limit of [12, 6, 3, 1]) {
    let omitted = 0;
    const project = (value: any, key = "", depth = 0): any => {
      if (contractKey.test(key)) return value; // Never present a partial schema as a usable contract.
      if (depth > 14) { omitted++; return "[omitted: nesting limit]"; }
      if (typeof value === "string") {
        if (key === "query_response") {
          try { return JSON.stringify(project(JSON.parse(value), "", depth + 1)); } catch { /* plain text */ }
        }
        if (protectedKey.test(key)) return value;
        const encoded = encode(value), cap = limit * 20;
        if (encoded.length <= cap) return value;
        omitted++;
        return `${decode(encoded.slice(0, Math.ceil(cap / 2)))} [… omitted …] ${decode(encoded.slice(-Math.floor(cap / 2)))}`;
      }
      if (Array.isArray(value)) {
        // Keep every tool's outcome and checklist item, even in a mixed batch.
        const keepAll = key === "tool_results" || key === "items";
        const ranked = keepAll || !focus ? value : value.map((item, index) => ({ item, index, score: relevance(item) }))
          .sort((a, b) => b.score - a.score || a.index - b.index).map(row => row.item);
        const chosen = keepAll ? value : ranked.slice(0, limit);
        omitted += value.length - chosen.length;
        return chosen.map(item => project(item, "", depth + 1));
      }
      if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, project(v, k, depth + 1)]));
      }
      return value;
    };
    const data = project(source);
    const result = JSON.stringify({ context_compacted: true, notice: NOTICE, omitted_parts: omitted, data });
    if (size(result) <= budget) return result;
  }
  // Do not return a misleading partial schema or partial success envelope when
  // the essential fields themselves cannot fit. The caller must narrow its read.
  return JSON.stringify({ context_compacted: true, result_unavailable: true, notice: "This result exceeds the context budget even after compaction. Retrieve fewer records or one tool schema. No outcome, target, or permission can be inferred from this placeholder." });
}
