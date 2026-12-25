// Shared screening logic for the live API route and the daily snapshot script.
import { evaluateShortlist, type EngineParams, type ShortlistResult } from "./engine";
import { fetchMonthly, fetchWeekly } from "./yahoo";
import { weeklyMetrics, type WeeklyMetrics } from "./weekly";

export type Row = ShortlistResult & { symbol: string; error?: string };
export type WeeklyRow = WeeklyMetrics & { symbol: string; error?: string };

export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Screen each unique symbol once. Returns symbol -> result (errors are kept per symbol). */
export async function screenSymbols(
  symbols: string[],
  params: EngineParams,
  concurrency = 8,
): Promise<Map<string, Row>> {
  const unique = [...new Set(symbols)];
  const results = await mapLimit(unique, concurrency, async (symbol): Promise<Row> => {
    try {
      const bars = await fetchMonthly(symbol);
      return { symbol, ...evaluateShortlist(bars, params) };
    } catch (e) {
      return { symbol, error: (e as Error).message, ...evaluateShortlist([], params) };
    }
  });
  return new Map(results.map((r) => [r.symbol, r]));
}

/** Weekly checks (10W EMA, 52W Sortino) for each unique symbol, in input order. */
export async function screenWeekly(symbols: string[], concurrency = 8): Promise<WeeklyRow[]> {
  const unique = [...new Set(symbols)];
  return mapLimit(unique, concurrency, async (symbol): Promise<WeeklyRow> => {
    try {
      const bars = await fetchWeekly(symbol);
      return { symbol, ...weeklyMetrics(bars) };
    } catch (e) {
      return { symbol, error: (e as Error).message, ...weeklyMetrics([]) };
    }
  });
}

/** Rows for one index, sorted: on-list first, then by % above the 12M EMA. */
export function rowsFor(symbols: string[], results: Map<string, Row>): Row[] {
  const rows = symbols.map((s) => results.get(s)).filter((r): r is Row => !!r);
  rows.sort((a, b) => {
    if (a.onList !== b.onList) return a.onList ? -1 : 1;
    return (b.pctAboveEma ?? -Infinity) - (a.pctAboveEma ?? -Infinity);
  });
  return rows;
}

export interface IndexResponse {
  index: string;
  source: "live" | "snapshot";
  params: EngineParams;
  generatedAt: string;
  total: number;
  onList: number;
  failed: number;
  rows: Row[];
}

export function buildResponse(
  index: string,
  symbols: string[],
  results: Map<string, Row>,
  params: EngineParams,
  source: "live" | "snapshot",
): IndexResponse {
  const rows = rowsFor(symbols, results);
  return {
    index,
    source,
    params,
    generatedAt: new Date().toISOString(),
    total: rows.length,
    onList: rows.filter((r) => r.onList).length,
    failed: rows.filter((r) => r.error).length,
    rows,
  };
}

export function slugOf(index: string): string {
  return index.toLowerCase().replace(/\s+/g, "-");
}
