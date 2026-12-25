// Builds the weekly panel the backtest runs on. Per stock and per week it stores the values the entry and exit
// rules need, so the browser only applies the user's thresholds:
//   close, open       weekly close, and the opening price of the week's first trading day
//   sortino           52-week Sortino ratio (raw, before any threshold)
//   rsi               Wilder RSI(14) on weekly closes
//   ratio             weekly close / lowest weekly low of the previous 52 weeks
//   eligible          1 if the stock is on the monthly shortlist and its close is above the 10W EMA (a holding's rank universe)
//   reversal          1 if the week is a reversal candle at the 10W EMA on the monthly shortlist (see lib/signals.ts)
import { DEFAULT_PARAMS, ema, evaluateShortlist, type MonthBar } from "./engine";
import { adjustBreaks, sortinoAt, WEEKLY_EMA_SPAN, type WeekBar } from "./weekly";
import { low52Ratio, reversalFlag, rsiSeries } from "./signals";
import type { Panel } from "./backtest";

export interface SymbolSeries {
  weeks: string[];
  close: (number | null)[];
  open: (number | null)[];
  high: (number | null)[];
  low: (number | null)[];
  sortino: (number | null)[];
  rsi: (number | null)[];
  ratio: (number | null)[];
  eligible: (number | null)[];
  reversal: (number | null)[];
}

/** Index of the latest month strictly before `month` ("YYYY-MM"), or -1. Months must be ascending. */
function latestMonthBefore(months: string[], month: string): number {
  let lo = 0;
  let hi = months.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (months[mid] < month) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Per-week series for one stock. Returns null if the stock never has a reversal week,
 * since such a stock can never be bought and is left out of the panel.
 * Throws if the weekly bars have no high and low (the panel cannot be built without them).
 */
export function symbolSeries(rawWeekly: WeekBar[], monthly: MonthBar[]): SymbolSeries | null {
  if (rawWeekly.length === 0 || monthly.length === 0) return null;
  if (rawWeekly.some((w) => w.high == null || w.low == null)) throw new Error("weekly high and low are missing");
  // Unadjusted corporate actions in the history would look like 3x-plus overnight moves. Put the series on one scale first.
  const weekly = adjustBreaks(rawWeekly).bars;

  const onListByMonth: boolean[] = [];
  evaluateShortlist(monthly, DEFAULT_PARAMS, onListByMonth);
  const months = monthly.map((b) => b.month);

  const closes = weekly.map((w) => w.close);
  const highs = weekly.map((w) => w.high ?? null);
  const lows = weekly.map((w) => w.low ?? null);
  const ema10 = ema(closes, WEEKLY_EMA_SPAN);
  const rsi = rsiSeries(closes);
  const ratio = low52Ratio(closes, lows);

  const weeks: string[] = [];
  const close: (number | null)[] = [];
  const open: (number | null)[] = [];
  const sortino: (number | null)[] = [];
  const reversal: (number | null)[] = [];
  const eligible: (number | null)[] = [];
  let anyReversal = false;
  for (let w = 0; w < weekly.length; w++) {
    const k = latestMonthBefore(months, weekly[w].week.slice(0, 7));
    const listed = k >= 0 && onListByMonth[k];
    const flag = reversalFlag(listed, closes[w], highs[w], lows[w], ema10[w]);
    weeks.push(weekly[w].week);
    close.push(closes[w]);
    open.push(weekly[w].open ?? null);
    sortino.push(sortinoAt(closes, w));
    reversal.push(flag);
    eligible.push(listed && ema10[w] != null && closes[w] > ema10[w] ? 1 : 0);
    if (flag === 1) anyReversal = true;
  }
  return anyReversal ? { weeks, close, open, high: highs, low: lows, sortino, rsi, ratio, eligible, reversal } : null;
}

const round = (v: number | null | undefined, d: number) => (v == null ? null : Number(v.toFixed(d)));

/**
 * Aligns the series of one index's stocks, plus LiquidBees and the benchmarks, onto one week
 * calendar. Stocks without a reversal week are left out.
 */
export function buildPanel(
  index: string,
  symbols: string[],
  series: Map<string, SymbolSeries>,
  liquidbees: WeekBar[],
  benchmarks: Record<string, WeekBar[]>,
  generatedAt: string,
): Panel {
  const included = symbols.filter((s) => series.has(s));
  const calendar = new Set<string>();
  for (const s of included) for (const w of series.get(s)!.weeks) calendar.add(w);
  for (const b of liquidbees) calendar.add(b.week);
  for (const bars of Object.values(benchmarks)) for (const b of bars) calendar.add(b.week);
  const weeks = [...calendar].sort();
  const pos = new Map(weeks.map((w, i) => [w, i]));

  const align = (bars: WeekBar[]): (number | null)[] => {
    const out: (number | null)[] = new Array(weeks.length).fill(null);
    for (const b of bars) out[pos.get(b.week)!] = round(b.close, 2);
    return out;
  };
  const alignOpen = (bars: WeekBar[]): (number | null)[] => {
    const out: (number | null)[] = new Array(weeks.length).fill(null);
    for (const b of bars) out[pos.get(b.week)!] = round(b.open ?? null, 2);
    return out;
  };

  const stocks: Panel["stocks"] = {};
  for (const sym of included) {
    const s = series.get(sym)!;
    const fill = () => new Array<number | null>(weeks.length).fill(null);
    const close = fill();
    const open = fill();
    const high = fill();
    const low = fill();
    const sortino = fill();
    const rsi = fill();
    const ratio = fill();
    const eligible = fill();
    const reversal = fill();
    for (let i = 0; i < s.weeks.length; i++) {
      const p = pos.get(s.weeks[i])!;
      close[p] = round(s.close[i], 2);
      open[p] = round(s.open[i], 2);
      high[p] = round(s.high[i], 2);
      low[p] = round(s.low[i], 2);
      sortino[p] = round(s.sortino[i], 3);
      rsi[p] = round(s.rsi[i], 1);
      ratio[p] = round(s.ratio[i], 3);
      eligible[p] = s.eligible[i];
      reversal[p] = s.reversal[i];
    }
    stocks[sym] = { close, open, high, low, sortino, rsi, ratio, eligible, reversal };
  }

  const benchOut: Record<string, (number | null)[]> = {};
  for (const [name, bars] of Object.entries(benchmarks)) benchOut[name] = align(bars);

  return {
    index,
    generatedAt,
    weeks,
    stocks,
    liquidbees: align(liquidbees),
    liquidbeesOpen: alignOpen(liquidbees),
    benchmarks: benchOut,
  };
}
