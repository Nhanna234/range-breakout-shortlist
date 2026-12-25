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
  /** Opening price of the bar, adjusted for splits and bonuses the same way as the close. */
  open?: number;
  /** High and low of the bar, adjusted the same way as the close. */
  high?: number;
  low?: number;
}

/**
 * Fetch raw bars at the given interval. Uses adjusted closes (splits and bonuses applied)
 * when Yahoo supplies them, and falls back to raw closes otherwise.
 */
async function fetchChart(
  ySym: string,
  interval: "1mo" | "1wk",
  win: string | { period1: number; period2: number },
  revalidateSeconds: number,
): Promise<RawBar[]> {
  const span = typeof win === "string" ? `range=${win}` : `period1=${win.period1}&period2=${win.period2}`;
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}` +
    `?interval=${interval}&${span}&includeAdjustedClose=true`;
  const init = {
    headers: { "User-Agent": UA, Accept: "application/json" },
    // Next's data cache option; ignored by plain Node (the snapshot script).
    next: { revalidate: revalidateSeconds },
  } as RequestInit;
  // Retry rate limits and server errors a few times with a growing pause.
  let res = await fetch(url, init);
  for (let attempt = 1; attempt <= 3 && (res.status === 429 || res.status >= 500); attempt++) {
    await new Promise((r) => setTimeout(r, 1500 * attempt));
    res = await fetch(url, init);
  }
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status} for ${ySym}`);
  const json = (await res.json()) as any;
  const result = json?.chart?.result?.[0];
  if (!result || !result.timestamp) {
    const msg = json?.chart?.error?.description ?? "no data";
    throw new Error(`Yahoo: ${msg} for ${ySym}`);
  }
  const ts: number[] = result.timestamp;
  const quote = result.indicators?.quote?.[0]?.close ?? [];
  const rawOpen = result.indicators?.quote?.[0]?.open ?? [];
  const rawHigh = result.indicators?.quote?.[0]?.high ?? [];
  const rawLow = result.indicators?.quote?.[0]?.low ?? [];
  const adj = result.indicators?.adjclose?.[0]?.adjclose ?? quote;

  const bars: RawBar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const c = adj[i] ?? quote[i];
    if (c == null || !Number.isFinite(c)) continue;
    // Yahoo's open, high and low are not split-adjusted; scale them by the same factor as the adjusted close.
    const factor = quote[i] ? c / quote[i] : NaN;
    const scaled = (v: number | null | undefined) => (v != null && Number.isFinite(factor) ? v * factor : undefined);
    bars.push({ ts: ts[i], close: c, open: scaled(rawOpen[i]), high: scaled(rawHigh[i]), low: scaled(rawLow[i]) });
  }
  return bars;
}

/**
 * Raw bars for the whole listed history, requested in five-year windows from 1990 onward.
 * A single range=max request is not reliable: Yahoo returns some series at a finer or coarser
 * step than asked, so the caller must reduce the bars to one per period.
 * Bars come back in time order. A window with no data (before the listing) is skipped.
 */
async function fetchWindows(ySym: string, interval: "1mo" | "1wk", revalidateSeconds: number): Promise<RawBar[]> {
  const WINDOW_YEARS = 5;
  const nowSec = Math.floor(Date.now() / 1000);
  const endYear = new Date().getUTCFullYear() + 1;
  const bars: RawBar[] = [];
  let lastError: unknown = null;
  for (let y = 1990; y <= endYear; y += WINDOW_YEARS) {
    const period1 = Math.floor(Date.UTC(y, 0, 1) / 1000);
    const period2 = Math.min(nowSec, Math.floor(Date.UTC(y + WINDOW_YEARS, 0, 1) / 1000));
    if (period2 <= period1) break;
    try {
      bars.push(...(await fetchChart(ySym, interval, { period1, period2 }, revalidateSeconds)));
    } catch (e) {
      lastError = e;
    }
  }
  if (bars.length === 0) throw lastError ?? new Error(`no ${interval} data for ${ySym}`);
  return bars;
}

/** Reduce bars to one per month (the last bar of each month) and drop the month still in progress. */
function toMonthBars(bars: RawBar[]): MonthBar[] {
  const currentMonth = monthKeyIST(Math.floor(Date.now() / 1000));
  const byMonth = new Map<string, number>();
  for (const b of bars) byMonth.set(monthKeyIST(b.ts), b.close); // time order: later bar wins
  return [...byMonth.keys()]
    .filter((m) => m !== currentMonth)
    .sort()
    .map((month) => ({ month, close: byMonth.get(month)! }));
}

/**
 * Monthly history for the live shortlist: one request, one bar per month, in-progress month dropped.
 */
export async function fetchMonthly(
  symbol: string,
  opts: { revalidateSeconds?: number } = {},
): Promise<MonthBar[]> {
  const bars = await fetchChart(nseToYahoo(symbol), "1mo", "max", opts.revalidateSeconds ?? 60 * 60 * 12);
  return toMonthBars(bars);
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

/**
 * Full weekly history, requested in five-year windows and merged by week. A single
 * interval=1wk&range=max request comes back sparse for older history (about one bar a month),
 * which breaks the 10-week EMA and the weekly rebalance, so the backtest uses this instead.
 * Throws if the merged series is still not weekly.
 */
export async function fetchWeeklyFull(ySym: string, opts: { revalidateSeconds?: number } = {}): Promise<WeekBar[]> {
  const bars = await fetchWindows(ySym, "1wk", opts.revalidateSeconds ?? 60 * 60 * 12);
  const byWeek = new Map<string, RawBar>();
  for (const b of bars) byWeek.set(weekKeyIST(b.ts), b); // time order: later bar wins

  const currentWeek = weekKeyIST(Math.floor(Date.now() / 1000));
  const weeks = [...byWeek.keys()].filter((w) => w !== currentWeek).sort();
  const gaps = weeks.slice(1).map((w, i) => (Date.parse(w) - Date.parse(weeks[i])) / DAY_MS).sort((a, b) => a - b);
  const medianGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 7;
  if (medianGap > 8) throw new Error(`${ySym}: weekly history is sparse (median gap ${medianGap} days)`);
  // A week's bar opens on its first trading day, so its open is the next working day's open after the prior week's close.
  return weeks.map((week) => {
    const b = byWeek.get(week)!;
    return { week, close: b.close, open: b.open ?? null, high: b.high ?? null, low: b.low ?? null };
  });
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
