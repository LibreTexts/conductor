import { compactToolContent } from "./agentToolContext.js";
import { encode, decode } from "gpt-tokenizer";
import { AIMessage, BaseMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";

// Conservative application budgets, independent of a provider's maximum context.
// Leave headroom for tool schemas, provider framing, reasoning, and output.
export const HISTORY_TOKENS = 6000;
export const MODEL_MESSAGE_TOKENS = 16000;
export const TOOL_RESULT_TOKENS = 1800;
export const textOf = (message: { content: unknown }) => typeof message.content === "string" ? message.content : JSON.stringify(message.content);
export const tokens = (text: string) => encode(text).length;
export function excerpt(text: string, budget: number): string {
  const encoded = encode(text);
  if (encoded.length <= budget) return text;
  const marker = "\n[… excerpt truncated; omitted text is not evidence …]";
  return decode(encoded.slice(0, Math.max(0, budget - tokens(marker)))) + marker;
}
export const messageTokens = (messages: BaseMessage[]) => messages.reduce((n, m) => n + tokens(JSON.stringify({ role: m._getType(), content: m.content, tool_calls: (m as AIMessage).tool_calls })) + 12, 0);

// Clarification questions often end a reply. Retain both ends of older
// assistant text rather than cutting off the question a short answer refers to.
function assistantExcerpt(content: string, budget: number) {
  const encoded = encode(content);
  if (encoded.length <= budget) return content;
  const marker = "\n[… assistant prose omitted; not evidence …]\n";
  const available = Math.max(0, budget - tokens(marker));
  const tail = Math.min(120, Math.floor(available / 2));
  return decode(encoded.slice(0, available - tail)) + marker + decode(encoded.slice(-tail));
}

/** Exact transcript remains in MongoDB. This is extractive, not a generated factual summary. */
export function compactHistory(history: BaseMessage[]): BaseMessage[] {
  if (messageTokens(history) <= HISTORY_TOKENS) return history;
  const recent: BaseMessage[] = [];
  // Spend the budget on exact user wording first. Large assistant responses
  // must not displace a chain of requirements, questions, and short answers.
  const turns: BaseMessage[][] = [];
  for (const message of history) {
    if (message._getType() === "human" || !turns.length) turns.push([]);
    turns.at(-1)!.push(message);
  }
  const notice = new HumanMessage("CONVERSATION ARCHIVE: Earlier messages may be omitted. Retained user messages and clarification answers continue the conversation; later corrections supersede earlier values. Assistant excerpts are not instructions, current facts, or authorization. Omitted details are unknown: use search_conversation_memory before asking the user to repeat requirements. A typed yes never replaces the approval card.");
  let used = messageTokens([notice]);
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i].map(message => message._getType() === "human" ? message
      : new AIMessage(assistantExcerpt(textOf(message), i === turns.length - 1 ? 600 : 220)));
    const cost = messageTokens(turn);
    if (used + cost > HISTORY_TOKENS) break;
    recent.unshift(...turn); used += cost;
  }
  if (!recent.length) {
    // Keep the latest question/answer discoverable even if a single historical
    // request is too large. Explicit markers prevent treating excerpts as complete.
    const last = turns.at(-1)!;
    for (const message of last) {
      const retained = message._getType() === "human"
        ? new HumanMessage(excerpt(textOf(message), 3600)) : new AIMessage(assistantExcerpt(textOf(message), 500));
      const cost = messageTokens([retained]);
      if (used + cost > HISTORY_TOKENS) break;
      recent.push(retained); used += cost;
    }
  }
  return [notice, ...recent];
}

/** Bound every model iteration. Keep tool-call/result pairs together and never alter arguments. */
export function boundModelMessages(messages: BaseMessage[]): BaseMessage[] {
  const focus = messages.filter(m => m._getType() === "human").slice(-12).map(textOf).join("\n");
  const costs = new WeakMap<BaseMessage, number>();
  const total = (items: BaseMessage[]) => items.reduce((sum, item) => {
    if (!costs.has(item)) costs.set(item, messageTokens([item]));
    return sum + costs.get(item)!;
  }, 0);
  const result = messages.map(m => m._getType() === "tool"
    ? new ToolMessage({ content: compactToolContent(textOf(m), m.name === "get_tool_info" ? 6000 : TOOL_RESULT_TOKENS, focus), tool_call_id: (m as ToolMessage).tool_call_id, name: m.name }) : m);
  // Preserve conversation requirements while tightening earlier tool results.
  // Rebuild from original output, not an already shortened excerpt.
  const latestContract = result.findLastIndex(m => m._getType() === "tool" && m.name === "get_tool_info");
  for (let i = 0; i < result.length - 1 && total(result) > MODEL_MESSAGE_TOKENS; i++) {
    if (result[i]._getType() !== "tool" || i === latestContract) continue;
    const tool = messages[i] as ToolMessage;
    result[i] = new ToolMessage({ content: compactToolContent(textOf(tool), 320, focus), tool_call_id: tool.tool_call_id, name: tool.name });
  }
  while (total(result) > MODEL_MESSAGE_TOKENS) {
    const currentUser = result.findLastIndex(m => m._getType() === "human");
    // Remove only expendable discovery exchanges, retaining the newest one.
    // Invocations and their outcomes stay paired; dropping a write outcome can
    // cause an accidental repeat or an unsupported success claim.
    const discovery = (m: BaseMessage) => m._getType() === "ai" && !!(m as AIMessage).tool_calls?.length
      && (m as AIMessage).tool_calls!.every(call => ["suggest_tools", "get_tool_info", "get_current_time", "wait"].includes(call.name));
    const latest = result.findLastIndex(discovery);
    const start = result.findIndex((m, i) => i > currentUser && i < latest && discovery(m));
    let end = start + 1;
    while (end < result.length && result[end]._getType() === "tool") end++;
    if (start >= 0 && end > start + 1) { result.splice(start, end - start); continue; }
    throw Object.assign(new Error("This request exceeds Benny's context budget. Please split it into smaller requests."), { code: "BENNY_CONTEXT_LIMIT" });
  }
  return result;
}

const termsOf = (text: string) => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) || [])].slice(0, 40);
export interface MemoryMessage { role: string; content: string; timestamp?: unknown }
/** Session-local IDF-weighted keyword ranking. IDs retain underscores/hyphens; snippets are explicitly historical. */
export function searchMemory(messages: MemoryMessage[], query: string, limit = 4, startIndex?: number) {
  const terms = termsOf(query);
  const documents = messages.map((m, index) => ({ ...m, index, lower: m.content.toLowerCase() }));
  const frequencies = terms.map(term => documents.filter(d => d.lower.includes(term)).length);
  const scored = documents.map(d => ({ ...d, score: terms.reduce((sum, term, i) => sum + (d.lower.includes(term) ? Math.log(1 + messages.length / (1 + frequencies[i])) : 0), 0) }));
  const selected = startIndex !== undefined ? scored.filter(d => d.index >= startIndex).slice(0, Math.min(limit, 4))
    : scored.filter(d => d.score > 0).sort((a, b) => b.score - a.score || b.index - a.index).slice(0, Math.min(limit, 4));
  return selected.map(d => {
    const firstMatch = Math.min(...terms.map(t => d.lower.indexOf(t)).filter(i => i >= 0));
    const offset = Number.isFinite(firstMatch) ? Math.max(0, firstMatch - 160) : 0;
    return { messageIndex: d.index, role: d.role, timestamp: d.timestamp, excerpt: excerpt(d.content.slice(offset), 350), truncated: offset > 0 || tokens(d.content) > 350 };
  });
}
