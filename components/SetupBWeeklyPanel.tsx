"use client";

import { useEffect, useState } from "react";
import { INDEX_NAMES } from "@/lib/universes";
import SortableTable, { type Column } from "@/components/SortableTable";
import type { Panel, Metrics, Trade, Position } from "@/lib/backtest";
import {
  runSetupBBacktest,
  SETUP_B_DEFAULTS,
  type SetupBBacktestResult,
  type SetupBPick,
} from "@/lib/setup-b-weekly-backtest";
import { RISK_FREE_ANNUAL } from "@/lib/weekly";

type SubTab = "settings" | "rules" | "results" | "positions" | "trades" | "next";

const DEFAULT_START = "2025-01-01";
/** Today's date in India, YYYY-MM-DD. */
const todayIst = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

const inr = (v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: 0 });
const pct = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(d)}%`);
const num = (v: number | null | undefined, d = 2) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(d));
const signedInr = (v: number) => (
  <span className={v > 0 ? "text-green-700" : v < 0 ? "text-red-600" : ""}>{`${v > 0 ? "+" : ""}${inr(v)}`}</span>
);
const signedPct = (v: number) => (
  <span className={v > 0 ? "text-green-700" : v < 0 ? "text-red-600" : ""}>{`${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`}</span>
);

const TRADE_COLUMNS: Column<Trade>[] = [
  { key: "week", label: "Week (Mon)", value: (t) => t.week },
  { key: "symbol", label: "Symbol", value: (t) => t.symbol, render: (t) => <span className="font-medium">{t.symbol}</span> },
  { key: "side", label: "Side", value: (t) => t.side },
  { key: "price", label: "Open price (₹)", align: "right", value: (t) => t.price, render: (t) => num(t.price) },
  { key: "shares", label: "Units", align: "right", value: (t) => t.shares, render: (t) => t.shares.toFixed(2) },
  { key: "value", label: "Value (₹)", align: "right", value: (t) => t.value, render: (t) => inr(t.value) },
  { key: "cost", label: "Cost (₹)", align: "right", value: (t) => t.cost, render: (t) => inr(t.cost) },
  { key: "reason", label: "Reason", value: (t) => t.reason },
];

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
  { key: "pnl", label: "P&L (₹)", align: "right", value: (p) => p.pnl, render: (p) => signedInr(p.pnl) },
  { key: "returnPct", label: "Return (%)", align: "right", value: (p) => p.returnPct, render: (p) => signedPct(p.returnPct) },
  { key: "exitReason", label: "Exit reason", value: (p) => p.exitReason },
];

const PICK_COLUMNS: Column<SetupBPick>[] = [
  { key: "symbol", label: "Symbol", value: (p) => p.symbol, render: (p) => <span className="font-medium">{p.symbol}</span> },
  { key: "close", label: "Close (₹)", align: "right", value: (p) => p.close, render: (p) => num(p.close) },
  { key: "ratio", label: "Close / 52W low", align: "right", value: (p) => p.closeOver52Low, render: (p) => num(p.closeOver52Low, 3) },
  { key: "pullback", label: "Pullback (weeks)", align: "right", value: (p) => p.pullbackWeeks, render: (p) => p.pullbackWeeks ?? "—" },
  { key: "ema", label: "10W EMA (₹)", align: "right", value: (p) => p.ema, render: (p) => num(p.ema) },
];

function MetricsTable({ result }: { result: SetupBBacktestResult }) {
  const benchNames = Object.keys(result.metrics.benchmarks);
  const cols = ["Setup B weekly", ...benchNames];
  const all: Metrics[] = [result.metrics.strategy, ...benchNames.map((n) => result.metrics.benchmarks[n])];
  const rows: { label: string; get: (m: Metrics) => string }[] = [
    { label: "Total return", get: (m) => pct(m.totalReturn) },
    { label: "CAGR", get: (m) => pct(m.cagr) },
    { label: "Volatility (annual)", get: (m) => pct(m.vol) },
    { label: `Sharpe (rf ${(RISK_FREE_ANNUAL * 100).toFixed(1)}%)`, get: (m) => num(m.sharpe) },
    { label: `Sortino (rf ${(RISK_FREE_ANNUAL * 100).toFixed(1)}%)`, get: (m) => num(m.sortino) },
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

function EquityChart({ result }: { result: SetupBBacktestResult }) {
  const series: { name: string; values: number[]; color: string; dash?: boolean }[] = [
    { name: "Setup B weekly", values: result.equity, color: "#2563eb" },
    ...Object.entries(result.benchmarks).map(([name, values], i) => ({ name, values, color: i === 0 ? "#f97316" : "#16a34a", dash: true })),
  ];
  const W = 800;
  const H = 300;
  const P = 40;
  const all = series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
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
            strokeWidth={s.name === "Setup B weekly" ? 2 : 1.5}
            strokeDasharray={s.dash ? "5 4" : undefined}
            points={s.values.map((v, i) => (Number.isFinite(v) ? `${x(i)},${y(v)}` : "")).filter(Boolean).join(" ")}
          />
        ))}
      </svg>
      <div className="mt-2 flex flex-wrap gap-4 text-sm">
        {series.map((s) => (
          <span key={s.name} className="flex items-center gap-2">
            <span className="inline-block h-0.5 w-6" style={{ background: s.color, borderTop: s.dash ? "2px dashed " + s.color : undefined }} />
            {s.name}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function SetupBWeeklyPanel() {
  const [index, setIndex] = useState("Nifty 50");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [capital, setCapital] = useState(SETUP_B_DEFAULTS.capital);
  const [slots, setSlots] = useState(SETUP_B_DEFAULTS.slots);
  const [costPct, setCostPct] = useState(SETUP_B_DEFAULTS.cost * 100);
  const [cashYieldPct, setCashYieldPct] = useState(SETUP_B_DEFAULTS.cashYield * 100);
  const [minAllocPct, setMinAllocPct] = useState(SETUP_B_DEFAULTS.minAllocFrac * 100);
  const [requireTemplate, setRequireTemplate] = useState(SETUP_B_DEFAULTS.requireTemplate);
  const [maxLots, setMaxLots] = useState(SETUP_B_DEFAULTS.maxLotsPerStock);
  const [result, setResult] = useState<SetupBBacktestResult | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [ranAt, setRanAt] = useState<string | null>(null);
  const [sub, setSub] = useState<SubTab>("settings");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setPanel(null);
    setPanelError(null);
    setResult(null);
    fetch(`/api/backtest?index=${encodeURIComponent(index)}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        return body as Panel;
      })
      .then((p) => {
        if (cancelled) return;
        setPanel(p);
        const first = p.weeks[0] ?? "";
        const last = p.weeks[p.weeks.length - 1] ?? "";
        setStart(DEFAULT_START >= first && DEFAULT_START <= last ? DEFAULT_START : first);
        setEnd(todayIst());
      })
      .catch((e: Error) => !cancelled && setPanelError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [index]);

  const run = () => {
    if (!panel) return;
    setRunError(null);
    try {
      const r = runSetupBBacktest(panel, {
        start,
        end,
        capital,
        slots,
        cost: costPct / 100,
        cashYield: cashYieldPct / 100,
        minAllocFrac: minAllocPct / 100,
        requireTemplate,
        maxLotsPerStock: maxLots,
      });
      setResult(r);
      setRanAt(new Date().toLocaleTimeString("en-IN"));
      setSub("results");
    } catch (e) {
      setResult(null);
      setRunError((e as Error).message);
    }
  };

  const tabBtn = (t: SubTab, label: string) => (
    <button
      type="button"
      onClick={() => setSub(t)}
      className={`rounded-t border px-3 py-2 text-sm ${sub === t ? "border-b-white bg-white font-semibold" : "bg-gray-50 text-gray-600"}`}
    >
      {label}
    </button>
  );

  return (
    <div>
      <div className="flex gap-1 border-b">
        {tabBtn("settings", "Settings")}
        {tabBtn("rules", "Rules")}
        {tabBtn("results", "Results")}
        {tabBtn("positions", "Position log")}
        {tabBtn("trades", "Trades")}
        {tabBtn("next", "Next week")}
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
              <input type="date" className="ml-2 rounded border px-2 py-1" value={start} min={panel?.weeks[0]} max={todayIst()} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label className="text-sm">
              End date
              <input type="date" className="ml-2 rounded border px-2 py-1" value={end} min={panel?.weeks[0]} max={todayIst()} onChange={(e) => setEnd(e.target.value)} />
            </label>
            <label className="text-sm">
              Capital (₹)
              <input type="number" className="ml-2 w-40 rounded border px-2 py-1" value={capital} min={1000} step={10000} onChange={(e) => setCapital(Number(e.target.value))} />
            </label>
            <label className="text-sm">
              Slots
              <input type="number" className="ml-2 w-20 rounded border px-2 py-1" value={slots} min={1} max={50} onChange={(e) => setSlots(Number(e.target.value))} />
            </label>
            <label className="text-sm">
              Cost per side (%)
              <input type="number" step={0.1} min={0} max={5} className="ml-2 w-20 rounded border px-2 py-1" value={costPct} onChange={(e) => setCostPct(Number(e.target.value))} />
            </label>
            <label className="text-sm">
              Cash yield (% a year)
              <input type="number" step={0.5} min={0} max={20} className="ml-2 w-20 rounded border px-2 py-1" value={cashYieldPct} onChange={(e) => setCashYieldPct(Number(e.target.value))} />
            </label>
            <label className="text-sm">
              <input type="checkbox" className="mr-1" checked={requireTemplate} onChange={(e) => setRequireTemplate(e.target.checked)} />
              Only stocks passing Minervini&apos;s weekly trend template
            </label>
            <label className="text-sm">
              Max buys per stock (incl. first)
              <input type="number" step={1} min={1} max={10} className="ml-2 w-20 rounded border px-2 py-1" value={maxLots} onChange={(e) => setMaxLots(Number(e.target.value))} />
            </label>
            <label className="text-sm">
              Minimum buy (% of target)
              <input type="number" step={5} min={0} max={100} className="ml-2 w-20 rounded border px-2 py-1" value={minAllocPct} onChange={(e) => setMinAllocPct(Number(e.target.value))} />
            </label>
          </div>
          <div className="flex items-center gap-4">
            <button type="button" onClick={run} disabled={!panel || loading} className="rounded bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:bg-gray-300">
              Run Setup B weekly backtest
            </button>
            {ranAt && <span className="text-sm text-gray-600">Last run at {ranAt}</span>}
          </div>
          {loading && <p className="text-sm text-gray-600">Loading {index} data…</p>}
          {panelError && <p className="text-sm text-red-600">{panelError}</p>}
          {runError && <p className="text-sm text-red-600">{runError}</p>}
          {panel && (
            <p className="text-sm text-gray-600">
              Data: {panel.weeks[0]} to {panel.weeks[panel.weeks.length - 1]} · {Object.keys(panel.stocks).length} stocks · built {new Date(panel.generatedAt).toLocaleString("en-IN")}
            </p>
          )}
        </div>
      )}

      {sub === "rules" && (
        <div className="mt-4 max-w-3xl space-y-3 text-sm">
          <p><strong>Universe:</strong> every stock in the selected index, using today&apos;s constituent list. No monthly shortlist step.</p>
          <p><strong>Trend template (when on):</strong> a stock can be bought only in a week when, on weekly closes, it is above its 30-week and 40-week simple averages, the 30-week average is above the 40-week, the 40-week average is higher than four weeks earlier, the 10-week average is above the 30-week and 40-week, and the close is above the 10-week average. The close must also be at least 75% of the 52-week high (weekly highs). The 30%-above-52-week-low rule is already part of the signal; the relative-strength rule is not used. Held stocks are not sold when they leave the template; only the 10-week EMA exit applies.</p>
          <p><strong>Entry signal (weekly close):</strong> the recent high is the highest weekly close of the 52 weeks before the signal week, and it was 1 to 4 weeks back. Every close from that high week up to the week before the signal is at or above the 10-week EMA. The 10-week EMA slope over the last 10 weeks is strictly above +6%. The signal week&apos;s low is between 5% below and 0% (at or below the 10-week EMA). Its weekly return is at least +5%, its close is above the EMA, its closing range is at least 0.60 of the week&apos;s high-low range, its close is at least 30% above the 52-week low, and its close is no more than 1.7 times the EMA. The stock needs at least 24 weeks of history.</p>
          <p><strong>Ranking:</strong> qualifying stocks are ranked by close divided by the 52-week low, highest first. Free slots are filled from the top.</p>
          <p><strong>Exit:</strong> a held stock whose weekly close is below its 10-week EMA is sold. The 1.7x extension exit from the monthly Setup B is not used.</p>
          <p><strong>Timing:</strong> decisions use the weekly close. Trades execute at the next week&apos;s opening price.</p>
          <p><strong>Sizing:</strong> the slot count is fixed (default 10). Target = total equity at the close divided by the slot count. Each buy = min(target, cash divided by the number of buys). If that allocation is below the minimum share of target, no buys happen that week. Positions are not resized after entry.</p>
          <p><strong>Add-ons:</strong> a stock already held can be bought again on a new signal, up to the &quot;max buys per stock&quot; setting (default 3, counting the first buy). Each add-on is sized like a new buy and uses one of the slots, so the slot limit counts buys. The 10-week EMA exit sells all of a stock&apos;s buys together.</p>
          <p><strong>Costs:</strong> the cost per side is taken from quantity on buys and from proceeds on sells. No slippage and no whole-share rounding, matching the monthly Setup B engine.</p>
          <p><strong>Cash:</strong> unused cash earns the cash yield, compounded weekly.</p>
          <p><strong>Not included yet:</strong> the median daily turnover floor (₹1 crore) and the volume switches. The Yahoo data would need daily volume to compute them.</p>
          <p className="rounded border border-amber-300 bg-amber-50 p-3">
            <strong>Known limits:</strong> survivorship bias (today&apos;s constituents are used for past periods, which flatters results). Yahoo history can be incomplete for old or delisted stocks. The first signals need 52 weeks of history.
          </p>
          <p className="text-gray-600">Risk-free rate used for Sharpe and Sortino: {(RISK_FREE_ANNUAL * 100).toFixed(1)}% a year.</p>
        </div>
      )}

      {sub === "results" && (
        <div className="mt-4 space-y-6">
          {!result && <p className="text-sm text-gray-600">Run the backtest from Settings first.</p>}
          {result && (
            <>
              <div className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
                <div className="rounded border p-3"><div className="text-gray-600">End value</div><div className="text-lg font-semibold">₹{inr(result.endValue)}</div></div>
                <div className="rounded border p-3"><div className="text-gray-600">Total cost paid</div><div className="text-lg font-semibold">₹{inr(result.totalCost)}</div></div>
                <div className="rounded border p-3"><div className="text-gray-600">Round trips</div><div className="text-lg font-semibold">{result.positions.length}</div></div>
                <div className="rounded border p-3"><div className="text-gray-600">Cash at end</div><div className="text-lg font-semibold">₹{inr(result.cash)}</div></div>
              </div>
              <EquityChart result={result} />
              <MetricsTable result={result} />
              <div>
                <h3 className="mb-2 font-semibold">Holdings at end date</h3>
                {result.holdings.length === 0 ? (
                  <p className="text-sm text-gray-600">No open positions.</p>
                ) : (
                  <table className="w-full border-collapse text-sm">
                    <thead>
                      <tr className="border-b text-left"><th className="py-1">Symbol</th><th className="py-1 text-right">Units</th><th className="py-1 text-right">Close (₹)</th><th className="py-1 text-right">Value (₹)</th><th className="py-1 text-right">Weight</th></tr>
                    </thead>
                    <tbody>
                      {result.holdings.map((h) => (
                        <tr key={h.symbol} className="border-b">
                          <td className="py-1 font-medium">{h.symbol}</td>
                          <td className="py-1 text-right">{h.units.toFixed(2)}</td>
                          <td className="py-1 text-right">{num(h.price)}</td>
                          <td className="py-1 text-right">{inr(h.value)}</td>
                          <td className="py-1 text-right">{pct(h.weight)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {sub === "positions" && (
        <div className="mt-4">
          {!result ? <p className="text-sm text-gray-600">Run the backtest from Settings first.</p> : (
            <SortableTable rows={result.positions} columns={POSITION_COLUMNS} rowKey={(p) => `${p.symbol}-${p.entryWeek}`} />
          )}
        </div>
      )}

      {sub === "trades" && (
        <div className="mt-4">
          {!result ? <p className="text-sm text-gray-600">Run the backtest from Settings first.</p> : (
            <SortableTable rows={result.trades} columns={TRADE_COLUMNS} rowKey={(t) => `${t.week}-${t.side}-${t.symbol}`} />
          )}
        </div>
      )}

      {sub === "next" && (
        <div className="mt-4 space-y-4 text-sm">
          {!result ? <p className="text-gray-600">Run the backtest from Settings first.</p> : (
            <>
              <p>
                At the close of the end date, these would be sold at the next week&apos;s open:{" "}
                {result.nextSells.length ? result.nextSells.join(", ") : "none"}.
              </p>
              <p>Stocks that would be bought at the next open, if the allocation rule allows it:</p>
              {result.nextPicks.length === 0 ? <p className="text-gray-600">None.</p> : (
                <SortableTable rows={result.nextPicks} columns={PICK_COLUMNS} rowKey={(p) => p.symbol} />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
