import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  DataTableRoot, DataTableElement, DataTableHeader, DataTableBody,
  DataTableHeaderRow, DataTableHeaderCell, DataTableRow, DataTableCell,
  getDataTableSlots,
} from "@libretexts/davis-react-table";
import "./agent-markdown.css";

const slots = getDataTableSlots({ density: "compact", bordered: true });
const tableComponents: Components = {
  table: ({ children }) => (
    <DataTableRoot slots={slots} className="agent-markdown-table" role="region" aria-label="Response table" tabIndex={0}>
      <DataTableElement slots={slots}>{children}</DataTableElement>
    </DataTableRoot>
  ),
  thead: ({ children }) => <DataTableHeader slots={slots}>{children}</DataTableHeader>,
  tbody: ({ children }) => <DataTableBody slots={slots}>{children}</DataTableBody>,
  tr: ({ node, children }) => node?.children.some(child => child.type === "element" && child.tagName === "th")
    ? <DataTableHeaderRow slots={slots}>{children}</DataTableHeaderRow>
    : <DataTableRow slots={slots}>{children}</DataTableRow>,
  th: ({ children, style }) => <DataTableHeaderCell slots={slots} scope="col" style={style}>{children}</DataTableHeaderCell>,
  td: ({ children, style }) => <DataTableCell slots={slots} style={style}>{children}</DataTableCell>,
};

/** Shared Markdown parsing for chat, compact voice replies and saved transcripts. */
export function AgentMarkdown({ children, components }: { children?: string; components?: Components }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ ...tableComponents, ...components }}>
    {children || ""}
  </ReactMarkdown>;
}
