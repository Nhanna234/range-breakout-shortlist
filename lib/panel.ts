// Builds the weekly panel the backtest runs on: per stock, the weekly close and the score
// (Sortino) for each week in which the stock is eligible. Eligible means: on the monthly
// shortlist as of the last completed month before that week, and weekly close above the 10W EMA.
import { DEFAULT_PARAMS, ema, evaluateShortlist, type MonthBar } from "./engine";
import { sortinoAt, WEEKLY_EMA_SPAN, type WeekBar } from "./weekly";
import type { Panel } from "./backtest";

export interface SymbolSeries {
  weeks: string[];
  close: (number | null)[];
  open: (number | null)[];
  score: (number | null)[];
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
 * Per-week series for one stock. Returns null if the stock is never eligible,
 * since such a stock can never be bought and is left out of the panel.
 */
export function symbolSeries(weekly: WeekBar[], monthly: MonthBar[]): SymbolSeries | null {
  if (weekly.length === 0 || monthly.length === 0) return null;

  const onListByMonth: boolean[] = [];
  evaluateShortlist(monthly, DEFAULT_PARAMS, onListByMonth);
  const months = monthly.map((b) => b.month);

  const closes = weekly.map((w) => w.close);
  const ema10 = ema(closes, WEEKLY_EMA_SPAN);

  const weeks: string[] = [];
  const close: (number | null)[] = [];
  const open: (number | null)[] = [];
  const score: (number | null)[] = [];
  let anyEligible = false;
  for (let w = 0; w < weekly.length; w++) {
    const k = latestMonthBefore(months, weekly[w].week.slice(0, 7));
    const onList = k >= 0 && onListByMonth[k];
    const sortino = sortinoAt(closes, w);
    const eligible = onList && closes[w] > ema10[w] && sortino != null;
    weeks.push(weekly[w].week);
    close.push(closes[w]);
    open.push(weekly[w].open ?? null);
    score.push(eligible ? sortino : null);
    if (eligible) anyEligible = true;
  }
  return anyEligible ? { weeks, close, open, score } : null;
}

const round = (v: number | null, d: number) => (v == null ? null : Number(v.toFixed(d)));

/**
 * Aligns the series of one index's stocks, plus LiquidBees and the benchmarks, onto one week
 * calendar. Stocks without an eligible week are left out.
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
    const close: (number | null)[] = new Array(weeks.length).fill(null);
    const open: (number | null)[] = new Array(weeks.length).fill(null);
    const score: (number | null)[] = new Array(weeks.length).fill(null);
    for (let i = 0; i < s.weeks.length; i++) {
      const p = pos.get(s.weeks[i])!;
      close[p] = round(s.close[i], 2);
      open[p] = round(s.open[i], 2);
      score[p] = round(s.score[i], 4);
    }
    stocks[sym] = { close, open, score };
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
