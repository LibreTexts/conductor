import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AgentMarkdown } from "./agent-markdown";

afterEach(cleanup);
const alerts = `## Your Saved Alerts

You have **2 alerts**:

| Search query | Resource | Frequency | Scope |
|---|---|---|---|
| **fiesfnwe** | Books | Daily | LibreTexts |
| **ss** | Projects | Instant | Global projects |

Both alerts were created on **May 28, 2026**.`;
it("renders the saved-alert response as a semantic Davis table with all cells", () => {
  render(<AgentMarkdown>{alerts}</AgentMarkdown>);
  const table = screen.getByRole("table");
  expect(within(table).getAllByRole("columnheader")).toHaveLength(4);
  expect(within(table).getAllByRole("row")).toHaveLength(3);
  expect(within(table).getAllByRole("cell")).toHaveLength(8);
  expect(within(table).getByText("fiesfnwe").tagName).toBe("STRONG");
  expect(screen.getByRole("region", { name: "Response table" })).toHaveAttribute("tabindex", "0");
  expect(screen.getByText("May 28, 2026")).toBeInTheDocument();
});
it("preserves inline code, links, escaped pipes and alignment inside cells", () => {
  render(<AgentMarkdown>{'| Capability | Availability |\n| :--- | ---: |\n| `prepare_attachment_action` | **Enabled** for [Assets](/projects/abcdefghij) |\n| A \\| B | Supported |'}</AgentMarkdown>);
  expect(screen.getByText("prepare_attachment_action").tagName).toBe("CODE");
  expect(screen.getByRole("link", { name: "Assets" })).toHaveAttribute("href", "/projects/abcdefghij");
  expect(screen.getByRole("cell", { name: "A | B" })).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "Availability" })).toHaveStyle({ textAlign: "right" });
});
it("keeps code examples literal and does not guess table structure for ordinary pipes", () => {
  render(<AgentMarkdown>{'```text\n| A | B |\n|---|---|\n| 1 | 2 |\n```\n\nUse A | B in your command.'}</AgentMarkdown>);
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.getByText("Use A | B in your command.")).toBeInTheDocument();
});
it("keeps caller typography overrides without losing table support or safe URL handling", () => {
  const { container } = render(<AgentMarkdown components={{ p: ({ children }) => <p data-testid="paragraph">{children}</p> }}>
    {'[unsafe](javascript:alert%281%29)\n\n| A | B |\n|---|---|\n| 1 | 2 |'}
  </AgentMarkdown>);
  expect(screen.getByTestId("paragraph")).toBeInTheDocument();
  expect(screen.getByRole("table")).toBeInTheDocument();
  expect(container.querySelector('a')?.getAttribute('href')).not.toMatch(/^javascript:/);
});
