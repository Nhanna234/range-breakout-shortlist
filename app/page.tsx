"use client";

import { useEffect, useMemo, useState } from "react";
import { INDEX_NAMES } from "@/lib/universes";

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

const fmt = (v: number | null | undefined, d = 2) =>
  v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-IN", { maximumFractionDigits: d, minimumFractionDigits: d });

export default function Page() {
  const [index, setIndex] = useState<string>("Nifty 50");
  const [data, setData] = useState<Response | null>(null);
  const [loading, setLoading] = useState(false);
  const [onlyOnList, setOnlyOnList] = useState(true);
  const [query, setQuery] = useState("");
  const [minBase, setMinBase] = useState(12);
  const [breakoutWindow, setBreakoutWindow] = useState(12);
  const [reentry, setReentry] = useState(3);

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

  const rows = useMemo(() => {
    if (!data?.rows) return [];
    return data.rows.filter(
      (r) =>
        (!onlyOnList || r.onList) &&
        (query === "" || r.symbol.toUpperCase().includes(query.toUpperCase())),
    );
  }, [data, onlyOnList, query]);

  function downloadCsv() {
    const header = ["Symbol", "On list", "Level", "Level month", "Breakout month", "Consolidation months", "Latest month", "Latest close", "12M EMA", "% above EMA", "Last event", "Error"];
    const lines = rows.map((r) =>
      [r.symbol, r.onList ? "yes" : "no", r.level ?? "", r.levelMonth ?? "", r.breakoutMonth ?? "", r.consolidationMonths ?? "", r.latestMonth ?? "", r.latestClose ?? "", r.ema ?? "", r.pctAboveEma?.toFixed(1) ?? "", (r.lastEvent ?? "").replace(/,/g, ";"), r.error ?? ""].join(","),
    );
    const blob = new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `shortlist_${index.replace(/\s+/g, "_")}.csv`;
    a.click();
  }

  return (
    <main className="mx-auto max-w-6xl p-6">
      <h1 className="text-2xl font-semibold">Consolidation breakout shortlist (monthly)</h1>
      <p className="mt-1 text-sm text-gray-600">
        Level = highest monthly close in the base. Entry = breakout in the last {breakoutWindow} months, still above the level and above the 12M EMA.
        Exit = monthly close below the 12M EMA. Drop = monthly close below the level.
      </p>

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
        <label className="text-sm">
          <input type="checkbox" className="mr-1" checked={onlyOnList} onChange={(e) => setOnlyOnList(e.target.checked)} />
          Only on list
        </label>
        <input className="rounded border px-2 py-1 text-sm" placeholder="Search symbol" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="rounded border px-3 py-1 text-sm" onClick={downloadCsv} disabled={!rows.length}>Download CSV</button>
      </div>

      {loading && <p className="mt-6 text-sm text-gray-600">Loading {index}… first run can take a minute for large indices.</p>}
      {data?.error && <p className="mt-6 text-sm text-red-600">{data.error}</p>}

      {data && !data.error && (
        <p className="mt-4 text-sm text-gray-700">
          {data.onList} on list out of {data.total} · {data.failed} failed to load · generated {new Date(data.generatedAt).toLocaleString("en-IN")}
        </p>
      )}

      {rows.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b text-left">
                <th className="py-2 pr-3">Symbol</th>
                <th className="pr-3">On list</th>
                <th className="pr-3 text-right">Level</th>
                <th className="pr-3">Level month</th>
                <th className="pr-3">Breakout</th>
                <th className="pr-3 text-right">Base (m)</th>
                <th className="pr-3 text-right">Close</th>
                <th className="pr-3 text-right">12M EMA</th>
                <th className="pr-3 text-right">% vs EMA</th>
                <th className="pr-3">Last event</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.symbol} className="border-b">
                  <td className="py-1 pr-3 font-medium">{r.symbol}</td>
                  <td className="pr-3">{r.error ? <span className="text-red-600">error</span> : r.onList ? "yes" : "no"}</td>
                  <td className="pr-3 text-right">{fmt(r.level)}</td>
                  <td className="pr-3">{r.levelMonth ?? "—"}</td>
                  <td className="pr-3">{r.breakoutMonth ?? "—"}</td>
                  <td className="pr-3 text-right">{r.consolidationMonths ?? "—"}</td>
                  <td className="pr-3 text-right">{fmt(r.latestClose)}</td>
                  <td className="pr-3 text-right">{fmt(r.ema)}</td>
                  <td className="pr-3 text-right">{r.pctAboveEma == null ? "—" : `${r.pctAboveEma >= 0 ? "+" : ""}${r.pctAboveEma.toFixed(1)}%`}</td>
                  <td className="pr-3 text-xs text-gray-600">{r.error ?? r.lastEvent ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && !data.error && rows.length === 0 && !loading && (
        <p className="mt-6 text-sm text-gray-600">No rows to show with the current filters.</p>
      )}
    </main>
  );
}
