import { useState } from "react";
import { Button, Card, Collapsible } from "@libretexts/davis-react";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import type { InsightsUsageChart } from "../../../../../shared/insights-usage-chart";

const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: value < 0.01 ? 6 : 4 }).format(value);
const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" });
export default function MonthlyForecastChart({ chart }: { chart: InsightsUsageChart }) {
  const forecast = chart.monthlyForecast!;
  const [cumulative, setCumulative] = useState(chart.defaultView === "cumulative");
  const [selected, setSelected] = useState(0);
  const [tableOpen, setTableOpen] = useState(false);
  let recorded = 0, projected = 0;
  const values = forecast.months.map(month => {
    recorded += month.recordedUsd; projected += month.projectedUsd;
    return { ...month, recorded: cumulative ? recorded : month.recordedUsd, projected: cumulative ? projected : month.projectedUsd };
  });
  const active = values[Math.min(selected, values.length - 1)];
  const maximum = Math.max(0.01, ...values.map(month => month.recorded + month.projected)) * 1.12;
  const y = (value: number) => 215 - value / maximum * 185;
  const width = 394 / values.length;
  const Chevron = tableOpen ? IconChevronDown : IconChevronRight;
  return <Card variant="outline" padding="sm" className="insights-usage-chart">
    <div className="insights-usage-chart-heading"><div><h3>{chart.title}</h3>
      <p>{monthLabel(values[0].month)} – {monthLabel(values[values.length - 1].month)} · UTC · estimate</p></div></div>
    <div className="insights-usage-chart-controls" role="group" aria-label="Forecast chart view">
      <Button size="sm" variant={cumulative ? "outline" : "primary"} aria-pressed={!cumulative} onClick={() => setCumulative(false)}>Monthly</Button>
      <Button size="sm" variant={cumulative ? "primary" : "outline"} aria-pressed={cumulative} onClick={() => setCumulative(true)}>Cumulative</Button>
    </div>
    <svg viewBox="0 0 480 260" className="insights-usage-plot" role="img" tabIndex={0}
      aria-label={`${cumulative ? "Cumulative" : "Monthly"} spending forecast in USD. Use arrow keys to inspect each month.`}
      onKeyDown={event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        setSelected(event.key === "Home" ? 0 : event.key === "End" ? values.length - 1 : Math.max(0, Math.min(values.length - 1, selected + (event.key === "ArrowRight" ? 1 : -1))));
      }} onPointerMove={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        setSelected(Math.max(0, Math.min(values.length - 1, Math.floor(((event.clientX - bounds.left) / bounds.width * 480 - 66) / width))));
      }}>
      <title>{chart.title}</title>
      {[0, 0.5, 1].map(fraction => <g key={fraction}><line x1="66" x2="460" y1={y(maximum * fraction)} y2={y(maximum * fraction)} stroke="#e2e8f0" />
        <text x="58" y={y(maximum * fraction) + 4} textAnchor="end">{new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: maximum < 0.1 ? 4 : 2 }).format(maximum * fraction)}</text></g>)}
      {values.map((month, index) => <g key={month.month} opacity={index === selected ? 1 : 0.75} data-testid="forecast-month">
        <title>{monthLabel(month.month)}: {money(month.recorded + month.projected)} {cumulative ? "cumulative estimate" : "estimated total"}</title>
        <rect x={66 + index * width + width * 0.15} y={y(month.recorded)} width={width * 0.7} height={215 - y(month.recorded)} fill="#2d6fad" />
        <rect x={66 + index * width + width * 0.15} y={y(month.recorded + month.projected)} width={width * 0.7} height={y(month.recorded) - y(month.recorded + month.projected)} fill="#fef3c7" stroke="#b45309" strokeDasharray="3 2" />
      </g>)}
      <text x="66" y="244">{monthLabel(values[0].month)}</text><text x="460" y="244" textAnchor="end">{monthLabel(values[values.length - 1].month)}</text>
    </svg>
    <div className="insights-usage-chart-legend"><span><i />Recorded</span><span><i className="projection" />Projected · estimate</span></div>
    <div className="insights-usage-chart-readout" aria-live="polite"><strong>{monthLabel(active.month)}: {money(active.recorded + active.projected)} {cumulative ? "cumulative estimate" : "estimated total"}</strong>
      <span>{money(active.recorded)} recorded + {money(active.projected)} projected</span></div>
    <p>Baseline: {forecast.baselineStart.slice(0, 10)} – {forecast.baselineEnd.slice(0, 10)} UTC · {money(forecast.dailyRateUsd)}/day.</p>
    <p>Months use their actual day counts. Current month includes recorded spending plus the estimated remainder. Future caps, suspensions, and usage or pricing changes are not included.</p>
    <Collapsible open={tableOpen} onOpenChange={setTableOpen}><Collapsible.Trigger className="mt-2 text-xs"><Chevron size={14} />View forecast data</Collapsible.Trigger>
      <Collapsible.Content><div className="insights-usage-chart-table"><table><caption className="sr-only">Monthly spending estimates, UTC</caption>
        <thead><tr><th scope="col">Month</th><th scope="col">Recorded USD</th><th scope="col">Projected USD</th><th scope="col">Estimated total USD</th></tr></thead>
        <tbody>{forecast.months.map(month => <tr key={month.month}><th scope="row">{monthLabel(month.month)}</th><td>{money(month.recordedUsd)}</td><td>{money(month.projectedUsd)}</td><td>{money(month.totalUsd)}</td></tr>)}</tbody>
      </table></div></Collapsible.Content></Collapsible>
    <p className="insights-usage-chart-note">Forecast based on recorded calculated costs, not an invoice. Missing tracking can understate costs. As of {new Date(chart.asOf).toLocaleString(undefined, { timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })} UTC.</p>
  </Card>;
}
