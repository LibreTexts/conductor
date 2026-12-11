import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import UsageChart from "./UsageChart";
import type { InsightsUsageChart } from "../../../../../shared/insights-usage-chart";
afterEach(cleanup);
export const fixture = (): InsightsUsageChart => ({ id: "chart-1", title: "Sample User · Benny spending", period: "this_month", interval: "day", start: "2026-12-01T00:00:00Z", end: "2026-12-03T12:00:00Z", asOf: "2026-12-03T12:00:00Z", totalUsd: 2, unpricedCalls: 0, status: "ready", points: [
  { start: "2026-12-01T00:00:00Z", end: "2026-12-02T00:00:00Z", costUsd: 0.5, cumulativeUsd: 0.5, calls: 1, unpricedCalls: 0 },
  { start: "2026-12-02T00:00:00Z", end: "2026-12-03T00:00:00Z", costUsd: 0, cumulativeUsd: 0.5, calls: 0, unpricedCalls: 0 },
  { start: "2026-12-03T00:00:00Z", end: "2026-12-03T12:00:00Z", costUsd: 1.5, cumulativeUsd: 2, calls: 2, unpricedCalls: 0 },
], projection: { end: "2027-01-01T00:00:00Z", totalUsd: 24.8, dailyRateUsd: 0.8 }, monthlyLimit: { usd: 10, waived: false } });
it("renders a distinct forecast and monthly limit only in cumulative view", () => {
  render(<UsageChart chart={fixture()} />);
  expect(screen.getByTestId("projected-spending-line")).toHaveAttribute("stroke-dasharray", "7 5");
  expect(screen.getByTestId("monthly-limit-line")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Daily" }));
  expect(screen.queryByTestId("monthly-limit-line")).not.toBeInTheDocument();
  expect(screen.queryByTestId("projected-spending-line")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Daily" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Cumulative" }));
  expect(screen.getByTestId("projected-spending-line")).toBeInTheDocument();
});
it("supports keyboard point inspection and a readable data table", () => {
  render(<UsageChart chart={fixture()} />);
  const plot = screen.getByRole("img", { name: /recorded spending/ });
  fireEvent.keyDown(plot, { key: "Home" });
  expect(screen.getByText(/Dec 1, 2026: \$0.50/)).toBeInTheDocument();
  fireEvent.keyDown(plot, { key: "ArrowRight" });
  expect(screen.getByText(/0 recorded calls · No recorded usage/)).toBeInTheDocument();
  fireEvent.keyDown(plot, { key: "End" });
  expect(screen.getByText(/Projected by Jan 1, 2027: \$24.80/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "View chart data" }));
  expect(screen.getByRole("table")).toBeInTheDocument();
  expect(screen.getAllByRole("row")).toHaveLength(4);
});
it("does not show a budget line for combined users, and labels waived limits", () => {
  const { rerender } = render(<UsageChart chart={{ ...fixture(), monthlyLimit: undefined }} />);
  expect(screen.queryByTestId("monthly-limit-line")).not.toBeInTheDocument();
  rerender(<UsageChart chart={{ ...fixture(), monthlyLimit: { usd: 10, waived: true } }} />);
  expect(screen.getByText(/reference \(waived\)/)).toBeInTheDocument();
});
it("shows unavailable data and unknown pricing without a misleading zero-cost line", () => {
  const { rerender } = render(<UsageChart chart={{ ...fixture(), status: "empty", points: [], totalUsd: 0 }} />);
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(screen.getByText(/No usage recorded/)).toBeInTheDocument();
  rerender(<UsageChart chart={{ ...fixture(), projection: undefined, unpricedCalls: 1, projectionUnavailable: "Unknown costs" }} />);
  expect(screen.getByText(/Only priced costs are plotted/)).toBeInTheDocument();
  expect(screen.queryByTestId("projected-spending-line")).not.toBeInTheDocument();
});
it("renders the requested future months instead of repeating the current-month chart", () => {
  const chart = { ...fixture(), monthlyForecast: { baselineStart: "2026-12-01T00:00:00Z", baselineEnd: "2026-12-11T00:00:00Z", dailyRateUsd: 0.2,
    months: [{ month: "2027-01", recordedUsd: 0, projectedUsd: 6.2, totalUsd: 6.2 }, { month: "2027-02", recordedUsd: 0, projectedUsd: 5.6, totalUsd: 5.6 }] } };
  render(<UsageChart chart={chart} />);
  expect(screen.getAllByTestId("forecast-month")).toHaveLength(2);
  expect(screen.queryByTestId("monthly-limit-line")).not.toBeInTheDocument();
  const plot = screen.getByRole("img", { name: /Monthly spending forecast/ });
  fireEvent.keyDown(plot, { key: "End" });
  expect(screen.getByText("Feb 2027: $5.60 estimated total", { selector: "strong" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cumulative" }));
  expect(screen.getByText("Feb 2027: $11.80 cumulative estimate", { selector: "strong" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "View forecast data" }));
  expect(screen.getAllByRole("row")).toHaveLength(3);
});
