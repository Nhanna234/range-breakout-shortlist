// Price history from Yahoo Finance's public chart endpoint (no API key).
import type { MonthBar } from "./engine";
import type { WeekBar } from "./weekly";

const UA = "Mozilla/5.0 (compatible; range-shortlist/1.0)";
const DAY_MS = 24 * 3600 * 1000;

export function nseToYahoo(symbol: string): string {
  return `${symbol.trim().toUpperCase()}.NS`;
}

/** Shift a unix timestamp (seconds) to Asia/Kolkata wall-clock time, read with UTC getters. */
function istDate(tsSeconds: number): Date {
  return new Date(tsSeconds * 1000 + 5.5 * 3600 * 1000);
}

/** Month key "YYYY-MM" in Asia/Kolkata. */
function monthKeyIST(tsSeconds: number): string {
  const d = istDate(tsSeconds);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Monday of the week containing the timestamp, "YYYY-MM-DD" in Asia/Kolkata. */
function weekKeyIST(tsSeconds: number): string {
  const d = istDate(tsSeconds);
  const daysSinceMonday = (d.getUTCDay() + 6) % 7;
  const monday = new Date(d.getTime() - daysSinceMonday * DAY_MS);
  return `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, "0")}-${String(monday.getUTCDate()).padStart(2, "0")}`;
}

interface RawBar {
  ts: number;
  close: number;
}

/**
 * Fetch raw bars at the given interval. Uses adjusted closes (splits and bonuses applied)
 * when Yahoo supplies them, and falls back to raw closes otherwise.
 */
async function fetchChart(
  ySym: string,
  interval: "1mo" | "1wk",
  range: string,
  revalidateSeconds: number,
): Promise<RawBar[]> {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}` +
    `?interval=${interval}&range=${range}&includeAdjustedClose=true`;
  const init = {
    headers: { "User-Agent": UA, Accept: "application/json" },
    // Next's data cache option; ignored by plain Node (the snapshot script).
    next: { revalidate: revalidateSeconds },
  } as RequestInit;
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status} for ${ySym}`);
  const json = (await res.json()) as any;
  const result = json?.chart?.result?.[0];
  if (!result || !result.timestamp) {
    const msg = json?.chart?.error?.description ?? "no data";
    throw new Error(`Yahoo: ${msg} for ${ySym}`);
  }
  const ts: number[] = result.timestamp;
  const quote = result.indicators?.quote?.[0]?.close ?? [];
  const adj = result.indicators?.adjclose?.[0]?.adjclose ?? quote;

  const bars: RawBar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const c = adj[i] ?? quote[i];
    if (c == null || !Number.isFinite(c)) continue;
    bars.push({ ts: ts[i], close: c });
  }
  return bars;
}

/**
 * Full monthly history. The month that is still in progress is dropped,
 * so only completed months are used.
 */
export async function fetchMonthly(
  symbol: string,
  opts: { revalidateSeconds?: number } = {},
): Promise<MonthBar[]> {
  const bars = await fetchChart(nseToYahoo(symbol), "1mo", "max", opts.revalidateSeconds ?? 60 * 60 * 12);
  const currentMonth = monthKeyIST(Math.floor(Date.now() / 1000));
  return bars
    .map((b) => ({ month: monthKeyIST(b.ts), close: b.close }))
    .filter((b) => b.month !== currentMonth);
}

/**
 * Five years of weekly history (enough for a 10-week EMA and a 52-week Sortino).
 * The week still in progress is dropped, so the latest bar is the last completed week.
 */
export async function fetchWeekly(
  symbol: string,
  opts: { revalidateSeconds?: number; range?: string } = {},
): Promise<WeekBar[]> {
  return fetchWeeklyYahoo(nseToYahoo(symbol), opts);
}

/** Weekly history for any Yahoo symbol (e.g. "^NSEI", "^CRSLDX", "LIQUIDBEES.NS"). */
export async function fetchWeeklyYahoo(
  ySym: string,
  opts: { revalidateSeconds?: number; range?: string } = {},
): Promise<WeekBar[]> {
  const bars = await fetchChart(ySym, "1wk", opts.range ?? "5y", opts.revalidateSeconds ?? 60 * 60 * 12);
  const currentWeek = weekKeyIST(Math.floor(Date.now() / 1000));
  return bars
    .map((b) => ({ week: weekKeyIST(b.ts), close: b.close }))
    .filter((b) => b.week !== currentWeek);
}
