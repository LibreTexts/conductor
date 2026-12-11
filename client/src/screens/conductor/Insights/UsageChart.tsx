import { useId, useState } from "react";
import { Button, Card, Collapsible } from "@libretexts/davis-react";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import type { InsightsUsageChart } from "../../../../../shared/insights-usage-chart";
import "./usage-chart.css";
import MonthlyForecastChart from "./MonthlyForecastChart";

const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: value > 0 && value < 0.01 ? 6 : 4 }).format(value);
const dateLabel = (value: string, month = false) => new Date(value).toLocaleDateString(undefined, { timeZone: "UTC", month: "short", ...(month ? {} : { day: "numeric" as const }), year: "numeric" });
const timeLabel = (value: string) => new Date(value).toLocaleString(undefined, { timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

export default function UsageChart({ chart }: { chart: InsightsUsageChart }) {
  if (chart.monthlyForecast?.months.length) return <MonthlyForecastChart chart={chart} />;
  return <RecordedUsageChart chart={chart} />;
}
function RecordedUsageChart({ chart }: { chart: InsightsUsageChart }) {
  const [cumulative, setCumulative] = useState(chart.defaultView ? chart.defaultView === "cumulative" : !!chart.projection);
  const [selected, setSelected] = useState<number | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  const captionId = useId();
  const intervalLabel = chart.interval === "month" ? "Monthly" : "Daily";
  const forecast = cumulative ? chart.projection : undefined;
  const limit = cumulative ? chart.monthlyLimit : undefined;
  const values = chart.points.map(point => cumulative ? point.cumulativeUsd : point.costUsd);
  const maximum = Math.max(0.01, ...values, forecast?.totalUsd || 0, limit?.usd || 0) * 1.12;
  const start = Date.parse(chart.start), end = Date.parse(forecast?.end || chart.end);
  const x = (date: string) => 66 + (Date.parse(date) - start) / Math.max(1, end - start) * 394;
  const y = (value: number) => 215 - value / maximum * 185;
  const observed = chart.points.map((point, index) => `${x(point.end)},${y(values[index])}`);
  if (cumulative && observed.length) observed.unshift(`${x(chart.start)},${y(0)}`);
  const actualPath = observed.length ? `M${observed.join(" L")}` : "";
  const last = chart.points.length - 1;
  const activeIndex = Math.min(selected ?? last, last + (forecast ? 1 : 0));
  const isForecast = activeIndex > last;
  const active = chart.points[Math.max(0, Math.min(activeIndex, last))];
  const activeValue = isForecast ? forecast!.totalUsd : values[Math.max(0, activeIndex)];
  const activeX = isForecast ? x(forecast!.end) : active ? x(active.end) : 66;
  const Chevron = tableOpen ? IconChevronDown : IconChevronRight;
  const changeView = (next: boolean) => { setCumulative(next); setSelected(null); };

  return <Card variant="outline" padding="sm" className="insights-usage-chart">
    <div className="insights-usage-chart-heading">
      <div><h3>{chart.title}</h3><p>{dateLabel(chart.start)} – {dateLabel(chart.end)} · UTC</p></div>
      <div className="insights-usage-chart-total"><strong>{money(chart.totalUsd)}</strong><span>recorded spend</span></div>
    </div>
    {chart.status !== "ready" || !chart.points.length ? <p role="status">{chart.status === "empty" ? "No usage recorded for this period. A spending trend is not available yet." : chart.reason || "Chart unavailable. Request a fresh report."}</p> : <>
      <div className="insights-usage-chart-controls" role="group" aria-label="Spending chart view">
        <Button size="sm" variant={cumulative ? "outline" : "primary"} aria-pressed={!cumulative} onClick={() => changeView(false)}>{intervalLabel}</Button>
        <Button size="sm" variant={cumulative ? "primary" : "outline"} aria-pressed={cumulative} onClick={() => changeView(true)}>Cumulative</Button>
      </div>
      <svg viewBox="0 0 480 260" className="insights-usage-plot" role="img" tabIndex={0}
        aria-label={`${cumulative ? "Cumulative" : intervalLabel} recorded spending in USD. Use left and right arrow keys to inspect dates.`} aria-describedby={captionId}
        onKeyDown={event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const count = last + (forecast ? 1 : 0);
          setSelected(event.key === "Home" ? 0 : event.key === "End" ? count : Math.max(0, Math.min(count, activeIndex + (event.key === "ArrowRight" ? 1 : -1))));
        }}
        onPointerMove={event => {
          const bounds = event.currentTarget.getBoundingClientRect();
          const position = (event.clientX - bounds.left) / bounds.width * 480;
          const positions = chart.points.map(point => x(point.end));
          if (forecast) positions.push(x(forecast.end));
          setSelected(positions.reduce((nearest, current, index) => Math.abs(current - position) < Math.abs(positions[nearest] - position) ? index : nearest, 0));
        }} onPointerLeave={() => setSelected(null)}>
        <title>{chart.title}</title>
        {[0, 0.5, 1].map(fraction => <g key={fraction}>
          <line x1="66" x2="460" y1={y(maximum * fraction)} y2={y(maximum * fraction)} stroke="#e2e8f0" />
          <text x="58" y={y(maximum * fraction) + 4} textAnchor="end">{new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: maximum < 0.1 ? 4 : 2 }).format(maximum * fraction)}</text>
        </g>)}
        {limit && <g>
          <line x1="66" x2="460" y1={y(limit.usd)} y2={y(limit.usd)} stroke="#64748b" strokeDasharray="4 5" data-testid="monthly-limit-line" />
        </g>}
        <path d={`${actualPath} L${x(chart.end)},${y(0)} L${x(chart.start)},${y(0)} Z`} fill="#397fbc" opacity="0.08" />
        <path d={actualPath} fill="none" stroke="#2d6fad" strokeWidth="2.5" strokeLinejoin="round" data-testid="recorded-spending-line" />
        {forecast && <path d={`M${x(chart.end)},${y(chart.totalUsd)} L${x(forecast.end)},${y(forecast.totalUsd)}`} fill="none" stroke="#b45309" strokeWidth="2.5" strokeDasharray="7 5" data-testid="projected-spending-line" />}
        <line x1={activeX} x2={activeX} y1="30" y2="215" stroke="#94a3b8" strokeDasharray="3 4" />
        <circle cx={activeX} cy={y(activeValue)} r="4" fill={isForecast ? "#b45309" : "#2d6fad"} />
        <text x="66" y="244">{dateLabel(chart.start)}</text>
        <text x="460" y="244" textAnchor="end">{dateLabel(forecast?.end || chart.end)}</text>
      </svg>
      <div className="insights-usage-chart-legend">
        <span><i />Recorded</span>
        {forecast && <span><i className="projection" />Projected · estimate</span>}
        {limit && <span><i className="limit" />{money(limit.usd)} {limit.waived ? "reference (waived)" : "monthly limit"}</span>}
      </div>
      <div id={captionId} className="insights-usage-chart-readout">
        <strong>{isForecast ? `Projected by ${dateLabel(forecast!.end)}` : dateLabel(active.start, chart.interval === "month")}: {money(activeValue)}</strong>
        <span>{isForecast ? "Assumes the same average daily spending rate." : `${active.calls} recorded calls${active.calls === 0 ? " · No recorded usage" : ""}${active.unpricedCalls ? ` · ${active.unpricedCalls} unpriced` : ""}${cumulative ? " · Cumulative total" : ""}`}</span>
      </div>
      {!cumulative && chart.projection && <p>Choose Cumulative to view the period-end projection.</p>}
      {chart.projection && <p>Projection assumes the same average rate; future budget caps, suspensions and changes in usage or pricing are not included.</p>}
      {chart.projectionUnavailable && <p>Projection unavailable: {chart.projectionUnavailable}</p>}
      <Collapsible open={tableOpen} onOpenChange={setTableOpen}>
        <Collapsible.Trigger className="mt-2 text-xs"><Chevron size={14} />View chart data</Collapsible.Trigger>
        <Collapsible.Content>
          <div className="insights-usage-chart-table"><table>
            <caption className="sr-only">Recorded spending by {chart.interval}, UTC</caption>
            <thead><tr><th scope="col">Date (UTC)</th><th scope="col">Recorded USD</th><th scope="col">Cumulative USD</th><th scope="col">Calls</th><th scope="col">Unpriced calls</th></tr></thead>
            <tbody>{chart.points.map(point => <tr key={point.start}><th scope="row">{dateLabel(point.start, chart.interval === "month")}</th><td>{money(point.costUsd)}</td><td>{money(point.cumulativeUsd)}</td><td>{point.calls}</td><td>{point.unpricedCalls}</td></tr>)}</tbody>
          </table></div>
        </Collapsible.Content>
      </Collapsible>
    </>}
    {!!chart.unpricedCalls && <p className="insights-usage-chart-warning">{chart.unpricedCalls} calls have unknown costs. Only priced costs are plotted.</p>}
    <p className="insights-usage-chart-note">Recorded calculated costs, not an invoice. Missing historical usage is excluded. As of {timeLabel(chart.asOf)} UTC.</p>
  </Card>;
}
