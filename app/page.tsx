"use client";

import { useEffect, useMemo, useState } from "react";
import { INDEX_NAMES } from "@/lib/universes";
import SortableTable, { type Column } from "@/components/SortableTable";
import { SORTINO_CAP } from "@/lib/weekly";
import BacktestPanel from "@/components/BacktestPanel";
import SetupBWeeklyPanel from "@/components/SetupBWeeklyPanel";

type Row = {
  symbol: string;
  onList?: boolean;
  level?: number | null;
  levelMonth?: string | null;
  breakoutMonth?: string | null;
  consolidationMonths?: number | null;
  latestMonth?: string | null;
  latestClose?: number | null;
  ema?: number | null;
  pctAboveEma?: number | null;
  lastEvent?: string | null;
  error?: string;
};

type Response = {
  index: string;
  generatedAt: string;
  total: number;
  onList: number;
  failed: number;
  rows: Row[];
  error?: string;
};

type WeeklyRow = {
  symbol: string;
  weeks: number;
  latestWeek: string | null;
  latestClose: number | null;
  ema10: number | null;
  pctAboveEma: number | null;
  aboveEma: boolean;
  sortino: number | null;
  error?: string;
};

type WeeklyResponse = {
  generatedAt: string;
  total: number;
  aboveEma: number;
  failed: number;
  rows: WeeklyRow[];
  error?: string;
};

type Tab = "monthly" | "weekly" | "backtest" | "setupb";

const fmt = (v: number | null | undefined, d = 2) =>
  v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-IN", { maximumFractionDigits: d, minimumFractionDigits: d });

const pct = (v: number | null | undefined) =>
  v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;

// Column definitions are module-level so they are not rebuilt on every render.
const MONTHLY_COLUMNS: Column<Row>[] = [
  { key: "symbol", label: "Symbol", value: (r) => r.symbol, render: (r) => <span className="font-medium">{r.symbol}</span> },
  {
    key: "onList",
    label: "On list",
    value: (r) => (r.error ? null : r.onList ? 1 : 0),
    render: (r) => (r.error ? <span className="text-red-600">error</span> : r.onList ? "yes" : "no"),
  },
  { key: "level", label: "Level", align: "right", value: (r) => r.level ?? null, render: (r) => fmt(r.level) },
  { key: "levelMonth", label: "Level month", value: (r) => r.levelMonth ?? null, render: (r) => r.levelMonth ?? "—" },
  { key: "breakoutMonth", label: "Breakout", value: (r) => r.breakoutMonth ?? null, render: (r) => r.breakoutMonth ?? "—" },
  { key: "consolidationMonths", label: "Base (m)", align: "right", value: (r) => r.consolidationMonths ?? null },
  { key: "latestClose", label: "Close", align: "right", value: (r) => r.latestClose ?? null, render: (r) => fmt(r.latestClose) },
  { key: "ema", label: "12M EMA", align: "right", value: (r) => r.ema ?? null, render: (r) => fmt(r.ema) },
  { key: "pctAboveEma", label: "% vs EMA", align: "right", value: (r) => r.pctAboveEma ?? null, render: (r) => pct(r.pctAboveEma) },
  {
    key: "lastEvent",
    label: "Last event",
    value: (r) => r.error ?? r.lastEvent ?? null,
    render: (r) => <span className="text-xs text-gray-600">{r.error ?? r.lastEvent ?? "—"}</span>,
  },
];

type WeeklyView = WeeklyRow & { level: number | null; levelMonth: string | null; breakoutMonth: string | null };

const WEEKLY_COLUMNS: Column<WeeklyView>[] = [
  { key: "symbol", label: "Symbol", value: (r) => r.symbol, render: (r) => <span className="font-medium">{r.symbol}</span> },
  { key: "latestWeek", label: "Last week", value: (r) => r.latestWeek, render: (r) => r.latestWeek ?? "—" },
  { key: "latestClose", label: "Weekly close", align: "right", value: (r) => r.latestClose, render: (r) => fmt(r.latestClose) },
  { key: "ema10", label: "10W EMA", align: "right", value: (r) => r.ema10, render: (r) => fmt(r.ema10) },
  { key: "pctAboveEma", label: "% vs 10W EMA", align: "right", value: (r) => r.pctAboveEma, render: (r) => pct(r.pctAboveEma) },
  {
    key: "sortino",
    label: "Sortino (52W)",
    align: "right",
    value: (r) => r.sortino,
    render: (r) => (r.sortino == null ? "—" : r.sortino >= SORTINO_CAP ? `${SORTINO_CAP}+` : fmt(r.sortino)),
  },
  { key: "weeks", label: "Weeks of data", align: "right", value: (r) => r.weeks },
  { key: "level", label: "Monthly level", align: "right", value: (r) => r.level, render: (r) => fmt(r.level) },
  { key: "levelMonth", label: "Level month", value: (r) => r.levelMonth, render: (r) => r.levelMonth ?? "—" },
  { key: "breakoutMonth", label: "Breakout", value: (r) => r.breakoutMonth, render: (r) => r.breakoutMonth ?? "—" },
  {
    key: "error",
    label: "Error",
    value: (r) => r.error ?? null,
    render: (r) => (r.error ? <span className="text-xs text-red-600">{r.error}</span> : "—"),
  },
];

export default function Page() {
  const [tab, setTab] = useState<Tab>("monthly");
  const [index, setIndex] = useState<string>("Nifty 50");
  const [data, setData] = useState<Response | null>(null);
  const [loading, setLoading] = useState(false);
  const [onlyOnList, setOnlyOnList] = useState(true);
  const [query, setQuery] = useState("");
  const [minBase, setMinBase] = useState(12);
  const [breakoutWindow, setBreakoutWindow] = useState(12);
  const [reentry, setReentry] = useState(3);

  const [weekly, setWeekly] = useState<WeeklyResponse | null>(null);
  const [weeklyLoading, setWeeklyLoading] = useState(false);
  const [weeklyOnlyAbove, setWeeklyOnlyAbove] = useState(true);

  // Monthly shortlist for the selected index and settings.
  useEffect(() => {
    setLoading(true);
    setData(null);
    const qs = new URLSearchParams({
      index,
      minBase: String(minBase),
      breakoutWindow: String(breakoutWindow),
      reentry: String(reentry),
    });
    fetch(`/api/shortlist?${qs}`)
      .then((r) => r.json())
      .then((j: Response) => setData(j))
      .catch((e) => setData({ index, generatedAt: "", total: 0, onList: 0, failed: 0, rows: [], error: String(e) }))
      .finally(() => setLoading(false));
  }, [index, minBase, breakoutWindow, reentry]);

  // Weekly checks for the stocks that are on the monthly list. Runs when that tab is open.
  useEffect(() => {
    if (tab !== "weekly" || !data || data.error) return;
    const symbols = data.rows.filter((r) => r.onList).map((r) => r.symbol);
    setWeekly(null);
    if (symbols.length === 0) {
      setWeekly({ generatedAt: "", total: 0, aboveEma: 0, failed: 0, rows: [] });
      return;
    }
    let cancelled = false;
    setWeeklyLoading(true);
    fetch("/api/weekly", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbols }),
    })
      .then((r) => r.json())
      .then((j: WeeklyResponse) => {
        if (!cancelled) setWeekly(j);
      })
      .catch((e) => {
        if (!cancelled) setWeekly({ generatedAt: "", total: 0, aboveEma: 0, failed: 0, rows: [], error: String(e) });
      })
      .finally(() => {
        if (!cancelled) setWeeklyLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, data]);

  const monthlyRows = useMemo(() => {
    if (!data?.rows) return [];
    return data.rows.filter(
      (r) =>
        (!onlyOnList || r.onList) &&
        (query === "" || r.symbol.toUpperCase().includes(query.toUpperCase())),
    );
  }, [data, onlyOnList, query]);

  const weeklyRows = useMemo<WeeklyView[]>(() => {
    if (!weekly?.rows) return [];
    const monthly = new Map((data?.rows ?? []).map((r) => [r.symbol, r]));
    return weekly.rows
      .filter(
        (r) =>
          (!weeklyOnlyAbove || r.aboveEma) &&
          (query === "" || r.symbol.toUpperCase().includes(query.toUpperCase())),
      )
      .map((r) => {
        const m = monthly.get(r.symbol);
        return { ...r, level: m?.level ?? null, levelMonth: m?.levelMonth ?? null, breakoutMonth: m?.breakoutMonth ?? null };
      })
      // Default ranking: highest Sortino first. Stocks with no Sortino go last.
      .sort((a, b) => (b.sortino ?? -Infinity) - (a.sortino ?? -Infinity));
  }, [weekly, data, weeklyOnlyAbove, query]);

  const WEEKLY_DEFAULT_SORT = { key: "sortino", dir: "desc" as const };

  function downloadCsv() {
    const header = ["Symbol", "On list", "Level", "Level month", "Breakout month", "Consolidation months", "Latest month", "Latest close", "12M EMA", "% above EMA", "Last event", "Error"];
    const lines = monthlyRows.map((r) =>
      [r.symbol, r.onList ? "yes" : "no", r.level ?? "", r.levelMonth ?? "", r.breakoutMonth ?? "", r.consolidationMonths ?? "", r.latestMonth ?? "", r.latestClose ?? "", r.ema ?? "", r.pctAboveEma?.toFixed(1) ?? "", (r.lastEvent ?? "").replace(/,/g, ";"), r.error ?? ""].join(","),
    );
    const blob = new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `shortlist_${index.replace(/\s+/g, "_")}.csv`;
    a.click();
  }

  const tabButton = (t: Tab, label: string) => (
    <button
      type="button"
      onClick={() => setTab(t)}
      className={`rounded-t border px-4 py-2 text-sm ${tab === t ? "border-b-white bg-white font-semibold" : "bg-gray-50 text-gray-600"}`}
    >
      {label}
    </button>
  );

  return (
    <main className="mx-auto max-w-6xl p-6">
      <h1 className="text-2xl font-semibold">Consolidation breakout shortlist (monthly)</h1>
      <p className="mt-1 text-sm text-gray-600">
        Level = highest monthly close in the base. Entry = breakout in the last {breakoutWindow} months, still above the level and above the 12M EMA.
        Exit = monthly close below the 12M EMA. Drop = monthly close below the level.
      </p>

      {tab !== "backtest" && tab !== "setupb" && (
      <div className="mt-4 flex flex-wrap items-end gap-4">
        <label className="text-sm">
          Index
          <select className="ml-2 rounded border px-2 py-1" value={index} onChange={(e) => setIndex(e.target.value)}>
            {INDEX_NAMES.map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Min base (months)
          <input type="number" className="ml-2 w-20 rounded border px-2 py-1" value={minBase} min={3} max={120} onChange={(e) => setMinBase(Number(e.target.value))} />
        </label>
        <label className="text-sm">
          Breakout window (months)
          <input type="number" className="ml-2 w-20 rounded border px-2 py-1" value={breakoutWindow} min={1} max={60} onChange={(e) => setBreakoutWindow(Number(e.target.value))} />
        </label>
        <label className="text-sm">
          Re-entry (months)
          <input type="number" className="ml-2 w-20 rounded border px-2 py-1" value={reentry} min={0} max={12} onChange={(e) => setReentry(Number(e.target.value))} />
        </label>
        {tab === "monthly" && (
          <label className="text-sm">
            <input type="checkbox" className="mr-1" checked={onlyOnList} onChange={(e) => setOnlyOnList(e.target.checked)} />
            Only on list
          </label>
        )}
        {tab === "weekly" && (
          <label className="text-sm">
            <input type="checkbox" className="mr-1" checked={weeklyOnlyAbove} onChange={(e) => setWeeklyOnlyAbove(e.target.checked)} />
            Only close above 10W EMA
          </label>
        )}
        <input className="rounded border px-2 py-1 text-sm" placeholder="Search symbol" value={query} onChange={(e) => setQuery(e.target.value)} />
        {tab === "monthly" && (
          <button className="rounded border px-3 py-1 text-sm" onClick={downloadCsv} disabled={!monthlyRows.length}>Download CSV</button>
        )}
      </div>
      )}

      <div className="mt-6 flex gap-1 border-b">
        {tabButton("monthly", "Monthly shortlist")}
        {tabButton("weekly", "Weekly: above 10W EMA")}
        {tabButton("backtest", "Backtest")}
        {tabButton("setupb", "Setup B weekly backtest")}
      </div>

      {tab === "backtest" && <BacktestPanel />}
      {tab === "setupb" && <SetupBWeeklyPanel />}

      {tab === "monthly" && (
        <>
          {loading && <p className="mt-6 text-sm text-gray-600">Loading {index}… first run can take a minute for large indices.</p>}
          {data?.error && <p className="mt-6 text-sm text-red-600">{data.error}</p>}

          {data && !data.error && (
            <p className="mt-4 text-sm text-gray-700">
              {data.onList} on list out of {data.total} · {data.failed} failed to load · generated {new Date(data.generatedAt).toLocaleString("en-IN")}
            </p>
          )}

          {monthlyRows.length > 0 && (
            <SortableTable rows={monthlyRows} columns={MONTHLY_COLUMNS} rowKey={(r) => r.symbol} />
          )}

          {data && !data.error && monthlyRows.length === 0 && !loading && (
            <p className="mt-6 text-sm text-gray-600">No rows to show with the current filters.</p>
          )}
        </>
      )}

      {tab === "weekly" && (
        <>
          <p className="mt-4 text-sm text-gray-600">
            Stocks on the monthly list whose last completed weekly close is above their 10-week EMA. Ranked by the annualised
            Sortino ratio over the last 52 weeks (risk-free rate 6.5% a year as the target). Sortino values of {SORTINO_CAP} or more mean no down weeks in that period.
          </p>
          {!data && <p className="mt-6 text-sm text-gray-600">Loading the monthly list first…</p>}
          {data?.error && <p className="mt-6 text-sm text-red-600">{data.error}</p>}
          {weeklyLoading && <p className="mt-6 text-sm text-gray-600">Fetching weekly prices for the monthly list… this can take a minute.</p>}
          {weekly?.error && <p className="mt-6 text-sm text-red-600">{weekly.error}</p>}

          {weekly && !weekly.error && !weeklyLoading && (
            <p className="mt-4 text-sm text-gray-700">
              {weekly.aboveEma} of {weekly.total} monthly-list stocks close above the 10W EMA · {weekly.failed} failed to load · generated {weekly.generatedAt ? new Date(weekly.generatedAt).toLocaleString("en-IN") : "—"}
            </p>
          )}

          {weeklyRows.length > 0 && (
            <SortableTable rows={weeklyRows} columns={WEEKLY_COLUMNS} rowKey={(r) => r.symbol} defaultSort={WEEKLY_DEFAULT_SORT} />
          )}

          {weekly && !weekly.error && !weeklyLoading && weeklyRows.length === 0 && (
            <p className="mt-6 text-sm text-gray-600">No stocks to show with the current filters.</p>
          )}
        </>
      )}
    </main>
  );
}
