"use client";

import { useEffect, useState } from "react";
import { INDEX_NAMES } from "@/lib/universes";
import SortableTable, { type Column } from "@/components/SortableTable";
import { runBacktest, PARK, type BacktestResult, type Candidate, type Metrics, type Panel, type Trade, type Holding, type Position } from "@/lib/backtest";
import { RISK_FREE_ANNUAL } from "@/lib/weekly";

type SubTab = "settings" | "rules" | "results" | "holdings" | "positions" | "trades";

const inr = (v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: 0 });
const pct = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(d)}%`);
const num = (v: number | null | undefined, d = 2) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(d));
/** Signed rupee and percent values, coloured green for gains and red for losses. */
const signedInr = (v: number) => (
  <span className={v > 0 ? "text-green-700" : v < 0 ? "text-red-600" : ""}>{`${v > 0 ? "+" : ""}${inr(v)}`}</span>
);
const signedPct = (v: number) => (
  <span className={v > 0 ? "text-green-700" : v < 0 ? "text-red-600" : ""}>{`${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`}</span>
);

const HOLDING_COLUMNS: Column<Holding>[] = [
  { key: "symbol", label: "Symbol", value: (h) => h.symbol, render: (h) => <span className="font-medium">{h.symbol === PARK ? "LiquidBees (parked)" : h.symbol}</span> },
  { key: "shares", label: "Units / shares", align: "right", value: (h) => h.shares, render: (h) => h.shares.toFixed(2) },
  { key: "price", label: "Price", align: "right", value: (h) => h.price, render: (h) => num(h.price) },
  { key: "value", label: "Value (₹)", align: "right", value: (h) => h.value, render: (h) => inr(h.value) },
  { key: "weight", label: "Weight", align: "right", value: (h) => h.weight, render: (h) => pct(h.weight) },
  { key: "sortino", label: "Sortino (52W)", align: "right", value: (h) => h.sortino, render: (h) => num(h.sortino) },
];

const TRADE_COLUMNS: Column<Trade>[] = [
  { key: "week", label: "Week (Mon)", value: (t) => t.week },
  { key: "symbol", label: "Symbol", value: (t) => t.symbol, render: (t) => <span className="font-medium">{t.symbol === PARK ? "LiquidBees" : t.symbol}</span> },
  { key: "side", label: "Side", value: (t) => t.side },
  { key: "price", label: "Price (₹)", align: "right", value: (t) => t.price, render: (t) => num(t.price) },
  { key: "shares", label: "Units", align: "right", value: (t) => t.shares, render: (t) => t.shares.toFixed(2) },
  { key: "value", label: "Value (₹)", align: "right", value: (t) => t.value, render: (t) => inr(t.value) },
  { key: "cost", label: "Cost (₹)", align: "right", value: (t) => t.cost, render: (t) => inr(t.cost) },
  { key: "reason", label: "Reason", value: (t) => t.reason },
];

/** One row per round trip, in the order a reader follows it: what, when bought, held, sold, result, why. */
const POSITION_COLUMNS: Column<Position>[] = [
  { key: "symbol", label: "Symbol", value: (p) => p.symbol, render: (p) => <span className="font-medium">{p.symbol}</span> },
  { key: "status", label: "Status", value: (p) => p.status, render: (p) => (p.status === "closed" ? "Closed" : "Open at end") },
  { key: "entryWeek", label: "Entry week (Mon)", value: (p) => p.entryWeek },
  { key: "entryPrice", label: "Entry price (₹)", align: "right", value: (p) => p.entryPrice, render: (p) => num(p.entryPrice) },
  { key: "units", label: "Units", align: "right", value: (p) => p.units, render: (p) => p.units.toFixed(2) },
  { key: "invested", label: "Invested (₹)", align: "right", value: (p) => p.invested, render: (p) => inr(p.invested) },
  { key: "exitWeek", label: "Exit week (Mon)", value: (p) => p.exitWeek },
  { key: "exitPrice", label: "Exit price (₹)", align: "right", value: (p) => p.exitPrice, render: (p) => num(p.exitPrice) },
  { key: "daysHeld", label: "Days held", align: "right", value: (p) => p.daysHeld },
  { key: "proceeds", label: "Proceeds (₹)", align: "right", value: (p) => p.proceeds, render: (p) => inr(p.proceeds) },
  { key: "pnl", label: "P&L (₹)", align: "right", value: (p) => p.pnl, render: (p) => signedInr(p.pnl) },
  { key: "returnPct", label: "Return (%)", align: "right", value: (p) => p.returnPct, render: (p) => signedPct(p.returnPct) },
  { key: "entryReason", label: "Entry reason", value: (p) => p.entryReason },
  { key: "exitReason", label: "Exit reason", value: (p) => p.exitReason },
];

const PICK_COLUMNS: Column<Candidate & { role: "replacement" | "fill" }>[] = [
  { key: "symbol", label: "Symbol", value: (p) => p.symbol, render: (p) => <span className="font-medium">{p.symbol}</span> },
  { key: "ratio", label: "Close / 52W low", align: "right", value: (p) => p.ratio, render: (p) => num(p.ratio, 3) },
  { key: "sortino", label: "Sortino (52W)", align: "right", value: (p) => p.sortino, render: (p) => num(p.sortino) },
  { key: "rsi", label: "RSI (14, weekly)", align: "right", value: (p) => p.rsi, render: (p) => num(p.rsi, 1) },
  { key: "role", label: "Role", value: (p) => p.role, render: (p) => (p.role === "replacement" ? "Replaces a sold holding" : "Fills an empty slot") },
];

function MetricsTable({ result }: { result: BacktestResult }) {
  const benchNames = Object.keys(result.metrics.benchmarks);
  const cols = ["Strategy", ...benchNames];
  const all: Metrics[] = [result.metrics.strategy, ...benchNames.map((n) => result.metrics.benchmarks[n])];
  const rows: { label: string; get: (m: Metrics) => string }[] = [
    { label: "Total return", get: (m) => pct(m.totalReturn) },
    { label: "CAGR", get: (m) => pct(m.cagr) },
    { label: "Volatility (annual)", get: (m) => pct(m.vol) },
    { label: "Sharpe (rf 6.5%)", get: (m) => num(m.sharpe) },
    { label: "Sortino (rf 6.5%)", get: (m) => num(m.sortino) },
    { label: "Max drawdown", get: (m) => pct(m.maxDrawdown) },
    { label: "Calmar", get: (m) => num(m.calmar) },
    { label: "Years", get: (m) => num(m.years, 1) },
  ];
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b text-left">
            <th className="py-2 pr-3">Metric</th>
            {cols.map((c) => <th key={c} className="py-2 pr-3 text-right">{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-b">
              <td className="py-1 pr-3">{r.label}</td>
              {all.map((m, i) => <td key={i} className="py-1 pr-3 text-right">{r.get(m)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EquityChart({ result }: { result: BacktestResult }) {
  const series: { name: string; values: number[]; color: string; dash?: boolean }[] = [
    { name: "Strategy", values: result.equity, color: "#2563eb" },
    ...Object.entries(result.benchmarks).map(([name, values], i) => ({
      name,
      values,
      color: i === 0 ? "#f97316" : "#16a34a",
      dash: true,
    })),
  ];
  const W = 800;
  const H = 300;
  const P = 40;
  const all = series.flatMap((s) => s.values);
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const n = result.weeks.length;
  const x = (i: number) => P + (i / Math.max(n - 1, 1)) * (W - 2 * P);
  const y = (v: number) => H - P - ((v - lo) / Math.max(hi - lo, 1e-9)) * (H - 2 * P);

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Equity curve">
        <line x1={P} y1={H - P} x2={W - P} y2={H - P} stroke="#9ca3af" />
        <line x1={P} y1={P} x2={P} y2={H - P} stroke="#9ca3af" />
        <text x={P} y={P - 8} fontSize="11" fill="#6b7280">₹{inr(hi)}</text>
        <text x={P} y={H - P + 14} fontSize="11" fill="#6b7280">₹{inr(lo)}</text>
        <text x={P} y={H - 8} fontSize="11" fill="#6b7280">{result.weeks[0]}</text>
        <text x={W - P} y={H - 8} fontSize="11" fill="#6b7280" textAnchor="end">{result.weeks[n - 1]}</text>
        {series.map((s) => (
          <polyline
            key={s.name}
            fill="none"
            stroke={s.color}
            strokeWidth={s.name === "Strategy" ? 2 : 1.5}
            strokeDasharray={s.dash ? "5 4" : undefined}
            points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
          />
        ))}
      </svg>
      <div className="mt-2 flex flex-wrap gap-4 text-sm">
        {series.map((s) => (
          <span key={s.name} className="flex items-center gap-2">
            <span className="inline-block h-0.5 w-6" style={{ background: s.color }} />
            {s.name}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function BacktestPanel() {
  const [sub, setSub] = useState<SubTab>("settings");
  const [index, setIndex] = useState("Nifty 50");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [start, setStart] = useState("2016-01-04");
  const [end, setEnd] = useState("");
  const [capital, setCapital] = useState(1000000);
  const [picks, setPicks] = useState(10);
  const [costs, setCosts] = useState(true);
  const [minSortino, setMinSortino] = useState(2);
  const [minRsi, setMinRsi] = useState(50);
  const [slippagePct, setSlippagePct] = useState(0.5);
  const [trimToSlot, setTrimToSlot] = useState(true);

  useEffect(() => {
    setLoading(true);
    setPanel(null);
    setPanelError(null);
    setResult(null);
    setRunError(null);
    fetch(`/api/backtest?index=${encodeURIComponent(index)}`)
      .then((r) => r.json())
      .then((j) => {
        if (j.error) setPanelError(j.error);
        else setPanel(j as Panel);
      })
      .catch((e) => setPanelError(String(e)))
      .finally(() => setLoading(false));
  }, [index]);

  // Default end date: the last week in the panel. Start date is clamped into the panel range.
  useEffect(() => {
    if (!panel) return;
    const first = panel.weeks[0];
    const last = panel.weeks[panel.weeks.length - 1];
    setEnd((e) => (e && e <= last ? e : last));
    setStart((s) => (s < first ? first : s > last ? first : s));
  }, [panel]);

  // Results are computed only when the user clicks Run, using the settings at that moment.
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [ranAt, setRanAt] = useState<string | null>(null);

  function run() {
    if (!panel) return;
    try {
      const r = runBacktest(panel, { start, end, capital, picks, costs, minSortino, minRsi, slippage: slippagePct / 100, trimToSlot });
      setResult(r);
      setRunError(null);
      setRanAt(new Date().toLocaleTimeString("en-IN"));
      setSub("results");
    } catch (e) {
      setResult(null);
      setRunError((e as Error).message);
    }
  }

  const tabBtn = (t: SubTab, label: string) => (
    <button
      type="button"
      onClick={() => setSub(t)}
      className={`rounded-t border px-4 py-2 text-sm ${sub === t ? "border-b-white bg-white font-semibold" : "bg-gray-50 text-gray-600"}`}
    >
      {label}
    </button>
  );

  const r = result;

  return (
    <section className="mt-4">
      <div className="flex gap-1 border-b">
        {tabBtn("settings", "Settings")}
        {tabBtn("rules", "Rules")}
        {tabBtn("results", "Results")}
        {tabBtn("holdings", "Present holdings")}
        {tabBtn("positions", "Position log")}
        {tabBtn("trades", "Trades")}
      </div>

      {sub === "settings" && (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-end gap-4">
            <label className="text-sm">
              Index (stock universe)
              <select className="ml-2 rounded border px-2 py-1" value={index} onChange={(e) => setIndex(e.target.value)}>
                {INDEX_NAMES.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <label className="text-sm">
              Start date
              <input type="date" className="ml-2 rounded border px-2 py-1" value={start} min={panel?.weeks[0]} max={panel?.weeks[panel.weeks.length - 1]} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label className="text-sm">
              End date
              <input type="date" className="ml-2 rounded border px-2 py-1" value={end} min={panel?.weeks[0]} max={panel?.weeks[panel.weeks.length - 1]} onChange={(e) => setEnd(e.target.value)} />
            </label>
            <label className="text-sm">
              Capital (₹)
              <input type="number" className="ml-2 w-40 rounded border px-2 py-1" value={capital} min={1000} step={10000} onChange={(e) => setCapital(Number(e.target.value))} />
            </label>
            <label className="text-sm">
              Stocks to hold
              <input type="number" className="ml-2 w-20 rounded border px-2 py-1" value={picks} min={1} max={50} onChange={(e) => setPicks(Number(e.target.value))} />
            </label>
            <label className="text-sm">
              Min. 52W Sortino (buy only above)
              <input type="number" step={0.1} className="ml-2 w-20 rounded border px-2 py-1" value={minSortino} onChange={(e) => setMinSortino(Number(e.target.value))} />
            </label>
            <label className="text-sm">
              Min. weekly RSI(14) (buy only above)
              <input type="number" step={1} min={0} max={100} className="ml-2 w-20 rounded border px-2 py-1" value={minRsi} onChange={(e) => setMinRsi(Number(e.target.value))} />
            </label>
            <label className="text-sm">
              <input type="checkbox" className="mr-1" checked={trimToSlot} onChange={(e) => setTrimToSlot(e.target.checked)} />
              Trim holdings to one slot at each month-end
            </label>
            <label className="text-sm">
              Slippage per trade (%)
              <input type="number" step={0.1} min={0} max={5} className="ml-2 w-20 rounded border px-2 py-1" value={slippagePct} onChange={(e) => setSlippagePct(Number(e.target.value))} />
            </label>
            <label className="text-sm">
              <input type="checkbox" className="mr-1" checked={costs} onChange={(e) => setCosts(e.target.checked)} />
              Include Zerodha-style transaction costs
            </label>
          </div>
          <div className="text-sm text-gray-700">
            Slippage: {slippagePct}% per trade (buys above the open, sells below it) · Entry: weekly reversal candle at the 10W EMA, Sortino above {minSortino}, RSI(14) above {minRsi}, ranked by close / 52W low, whole shares · Signal at the weekly close, trade at the next week's open · Weights are not rebalanced, except that the month-end trim (when on) cuts a holding above one slot back to the slot · Month-end: sell holdings outside the top {picks} by close / 52W low (holdable list) and fill empty slots · Weekly: sell a holding closing below its 10W EMA · Cash raised is split equally among new entrants · Parking: LiquidBees · Benchmarks: Nifty 50 and Nifty 500 (price index)
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={run}
              disabled={!panel || loading}
              className="rounded bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:bg-gray-300"
            >
              Run backtest
            </button>
            {ranAt && <span className="text-sm text-gray-600">Last run at {ranAt}</span>}
          </div>
          {loading && <p className="text-sm text-gray-600">Loading {index} data…</p>}
          {panelError && <p className="text-sm text-red-600">{panelError}</p>}
          {runError && <p className="text-sm text-red-600">{runError}</p>}
          {panel && (
            <p className="text-sm text-gray-600">
              Data: {panel.weeks[0]} to {panel.weeks[panel.weeks.length - 1]} · {Object.keys(panel.stocks).length} stocks with eligible weeks · built {new Date(panel.generatedAt).toLocaleString("en-IN")}
            </p>
          )}
        </div>
      )}

      {sub === "rules" && (
        <div className="mt-4 max-w-3xl space-y-3 text-sm">
          <p><strong>Universe:</strong> the stocks in the selected index, using today&apos;s constituent list.</p>
          <p><strong>Reversal candle (entry signal):</strong> in the week, the stock is on the monthly consolidation-breakout shortlist (using only completed months before that week), its weekly close is above its 10-week EMA, its weekly low is between 5% below and 2% above the 10-week EMA, and its close is in the top 25% of the week&apos;s range (the close is more than 0.75 of the way from the low to the high).</p>
          <p><strong>Slippage:</strong> every buy fills {slippagePct}% above the week's opening price and every sell fills {slippagePct}% below it. Set it to 0 to ignore slippage. Open positions are marked at their close, less the slippage a sale would pay. This is an assumption, not a measured cost.</p>
          <p><strong>Filters:</strong> a reversal candle is a buy only if the 52-week Sortino ratio (risk-free rate 6.5% a year) is above {minSortino} and the weekly RSI(14) is above {minRsi}. Both thresholds are set in Settings.</p>
          <p><strong>Ranking:</strong> the candidates that pass every filter are sorted by close divided by the lowest weekly low of the previous 52 weeks, highest first. The top {picks} are the stocks the portfolio can hold.</p>
          <p><strong>Holdable list:</strong> the stocks that may be held are on the monthly shortlist, have a close above their 10-week EMA, have a 52-week Sortino above {minSortino} and an RSI above {minRsi}. A reversal candle is not needed to keep a holding. This list is ranked by close divided by the 52-week low.</p>
          <p><strong>Month-end trim:</strong> when the setting is on, the slot is the portfolio value (holdings, cash and LiquidBees at their closes) divided by {picks}. Any holding above one slot is cut back to the slot at the next week's open, and each month-end entrant is capped at one slot. Cash left over is parked in LiquidBees until the next trade. Between month-ends a replacement can still be larger than one slot.</p>
          <p><strong>Month-end check:</strong> at the last weekly close of each calendar month, any held stock outside the top {picks} of the holdable list is sold. This includes a holding whose Sortino has fallen to {minSortino} or below. Empty slots are then filled from the top-ranked entry candidates not held.</p>
          <p><strong>Weekly exit and replacement:</strong> every week, a held stock whose weekly close is below its 10-week EMA is sold. The top-ranked candidate not already held is bought to replace it. Mid-month buys happen only in this replacement step.</p>
          <p><strong>Cash distribution:</strong> all cash raised in a step (the sale proceeds, plus any cash already in LiquidBees) is split equally among the new entrants. With one candidate for several sales, that one stock takes all the cash, so the position size is not capped. If there is no candidate, the cash stays in LiquidBees.</p>
          <p><strong>Whole shares:</strong> every buy rounds down to whole shares. The rupees left over stay in cash, and the next parking step puts them into LiquidBees.</p>
          <p><strong>Weights:</strong> holdings are not resized. A stock that rises keeps its larger weight until it is sold, and no other holding is trimmed to restore equal weights.</p>
          <p><strong>Timing:</strong> the signal is taken at the weekly close of week <em>t</em>, using only information up to that close. The trade is made at the opening price of week <em>t+1</em>, the first trading day after the signal.</p>
          <p><strong>Costs:</strong> STT 0.1% on buys and sells, stamp duty 0.015% on buys, NSE and SEBI charges, 18% GST on those charges, and the ₹15.34 DP charge per stock sold. Brokerage on delivery is zero. Check these rates against Zerodha&apos;s charges page.</p>
          <p><strong>Benchmarks:</strong> Nifty 50 and Nifty 500 price indices (dividends excluded), bought and held from the start date.</p>
          <p className="rounded border border-amber-300 bg-amber-50 p-3">
            <strong>Known limits:</strong> (1) Survivorship bias: the stock lists are today&apos;s constituents, so stocks that were removed from an index earlier are left out. This flatters the results. (2) Fractional shares are assumed. (3) Yahoo prices are adjusted for splits and bonuses; the Yahoo history for old or delisted stocks may be incomplete. (4) The first signal needs a monthly base, so the early years of data are not traded.
          </p>
          <p className="text-gray-600">Risk-free rate used for Sharpe and Sortino: {(RISK_FREE_ANNUAL * 100).toFixed(1)}% a year.</p>
        </div>
      )}

      {sub === "results" && (
        <div className="mt-4 space-y-6">
          {!r && <p className="text-sm text-gray-600">No results yet. Set the options in Settings and click Run backtest.</p>}
          {r && (
            <>
              <p className="text-sm text-gray-700">
                {r.weeks[0]} to {r.weeks[r.weeks.length - 1]} · Capital ₹{inr(capital)} → ₹{inr(r.endValue)} · Costs paid ₹{inr(r.totalCost)} · {r.trades.length} trades
              </p>
              <EquityChart result={r} />
              <MetricsTable result={r} />
            </>
          )}
        </div>
      )}

      {sub === "holdings" && (
        <div className="mt-4 space-y-6">
          {!r && <p className="text-sm text-gray-600">No results yet. Click Run backtest in Settings.</p>}
          {r && (
            <>
              <div>
                <h2 className="font-semibold">Holdings at {r.weeks[r.weeks.length - 1]}</h2>
                <p className="text-sm text-gray-700">Portfolio value ₹{inr(r.endValue)} · cash ₹{inr(r.cash)}</p>
                <SortableTable rows={r.holdings} columns={HOLDING_COLUMNS} rowKey={(h) => h.symbol} defaultSort={{ key: "weight", dir: "desc" }} />
              </div>
              <div>
                <h2 className="font-semibold">Next trade (from the close of {r.weeks[r.weeks.length - 1]})</h2>
                <p className="text-sm text-gray-700">
                  {r.nextAction.kind === "hold" && `No trade: no holding is below its 10-week EMA, and every holding is in the top ${picks} of the holdable list (checked at month-ends only). Trades would be made at the next week's open.`}
                  {r.nextAction.kind === "trade" && [
                    r.nextAction.exits.length > 0 &&
                      `Sell ${r.nextAction.exits.join(", ")} (below its 10-week EMA, or outside the top ${picks} of the holdable list at a month-end).`,
                    (r.nextAction.trims?.length ?? 0) > 0 &&
                      `Trim ${r.nextAction.trims!.map((t) => `${t.symbol} by ${t.shares} shares`).join(", ")} to one slot.`,
                    r.nextAction.replacements.length > 0 &&
                      `Buy ${r.nextAction.replacements.join(", ")}.`,
                    r.nextAction.fills.length > 0 &&
                      `Fill ${r.nextAction.fills.length} empty slot${r.nextAction.fills.length > 1 ? "s" : ""} with ${r.nextAction.fills.join(", ")}.`,
                    r.nextAction.replacements.length === 0 && r.nextAction.fills.length === 0 &&
                      "Nothing to buy: no eligible stock is free.",
                    (r.nextAction.replacements.length > 0 || r.nextAction.fills.length > 0) &&
                      (r.nextAction.entrantCap !== undefined
                        ? `All cash raised, including any in LiquidBees, is split equally among the new entrants, each capped at one slot (${inr(r.nextAction.entrantCap)}). Cash left over is parked in LiquidBees. Trades happen at the next week's open.`
                        : "All cash raised, including any in LiquidBees, is split equally among the new entrants. Trades happen at the next week's open."),
                  ].filter(Boolean).join(" ")}
                </p>
                <SortableTable rows={r.nextPicks} columns={PICK_COLUMNS} rowKey={(p) => p.symbol} defaultSort={{ key: "ratio", dir: "desc" }} />
              </div>
            </>
          )}
        </div>
      )}

      {sub === "positions" && (
        <div className="mt-4 space-y-3">
          {!r && <p className="text-sm text-gray-600">No results yet. Click Run backtest in Settings.</p>}
          {r && (() => {
            const closed = r.positions.filter((p) => p.status === "closed");
            const open = r.positions.filter((p) => p.status === "open");
            const winners = closed.filter((p) => p.pnl > 0).length;
            const realised = closed.reduce((s, p) => s + p.pnl, 0);
            const avgDays = closed.length > 0 ? closed.reduce((s, p) => s + p.daysHeld, 0) / closed.length : null;
            return (
              <>
                <p className="text-sm text-gray-700">
                  {closed.length} closed round trips ({winners} profitable, {closed.length - winners} loss-making) · realised P&amp;L{" "}
                  {signedInr(realised)} · average holding {avgDays == null ? "—" : `${avgDays.toFixed(0)} days`} · {open.length} still held at the end date (P&amp;L marked at the end-date close, less the sell costs).
                </p>
                <p className="text-xs text-gray-500">
                  Prices are the opening price of the trade week (split-adjusted). Days held counts calendar days from the Monday of the entry week to the Monday of the exit week, so it is approximate to the week. Invested and proceeds include the Zerodha-style costs.
                </p>
                {r.positions.length === 0
                  ? <p className="text-sm text-gray-600">No round trips in this period.</p>
                  : <SortableTable rows={r.positions} columns={POSITION_COLUMNS} rowKey={(p) => `${p.symbol}|${p.entryWeek}`} defaultSort={{ key: "entryWeek", dir: "asc" }} />}
              </>
            );
          })()}
        </div>
      )}

      {sub === "trades" && (
        <div className="mt-4">
          {!r && <p className="text-sm text-gray-600">No results yet. Click Run backtest in Settings.</p>}
          {r && (r.trades.length === 0
            ? <p className="text-sm text-gray-600">No trades in this period.</p>
            : <SortableTable rows={r.trades} columns={TRADE_COLUMNS} rowKey={(t) => `${t.week}|${t.symbol}|${t.side}|${t.value.toFixed(2)}`} defaultSort={{ key: "week", dir: "desc" }} />
          )}
        </div>
      )}
    </section>
  );
}
