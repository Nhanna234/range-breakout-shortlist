// Weekly checks for the monthly shortlist: close vs the 10-week EMA, and the 52-week Sortino ratio.
import { ema } from "./engine";

export const WEEKLY_EMA_SPAN = 10;
export const SORTINO_WEEKS = 52;
/** Sortino is reported as this value when a stock has no down weeks (its ratio is unbounded). */
export const SORTINO_CAP = 99;
/** Annual risk-free rate (India, ~T-bill yield). Used as the Sortino target return. */
export const RISK_FREE_ANNUAL = 0.065;
/** The same rate expressed per week, compounded. */
export const RISK_FREE_WEEKLY = Math.pow(1 + RISK_FREE_ANNUAL, 1 / 52) - 1;

export interface WeekBar {
  /** Monday of the week, "YYYY-MM-DD" (Asia/Kolkata). */
  week: string;
  close: number;
  /** Opening price of the week's first trading day, split-adjusted. Null or absent if unknown. */
  open?: number | null;
  /** High and low of the week, split-adjusted. Null or absent if unknown. */
  high?: number | null;
  low?: number | null;
}

export interface WeeklyMetrics {
  weeks: number;
  latestWeek: string | null;
  latestClose: number | null;
  ema10: number | null;
  pctAboveEma: number | null;
  /** True when the latest completed weekly close is above the 10-week EMA. */
  aboveEma: boolean;
  sortino: number | null;
}

/**
 * Annualised Sortino ratio over the `weeks` weekly returns ending at index `end` (inclusive).
 * The target return is the weekly risk-free rate (6.5% a year), so the numerator is the excess
 * return over that rate. Downside deviation uses every week in the window, counting only the
 * weeks that fall below the target. Returns null if there is not enough history.
 */
export function sortinoAt(closes: (number | null)[], end: number, weeks = SORTINO_WEEKS): number | null {
  if (end - weeks < 0) return null;
  const excess: number[] = [];
  for (let i = end - weeks + 1; i <= end; i++) {
    const prev = closes[i - 1];
    const cur = closes[i];
    if (prev == null || cur == null) return null;
    excess.push(cur / prev - 1 - RISK_FREE_WEEKLY);
  }
  const mean = excess.reduce((s, r) => s + r, 0) / excess.length;
  const downsideVar = excess.reduce((s, r) => s + Math.min(r, 0) ** 2, 0) / excess.length;
  const downside = Math.sqrt(downsideVar);
  if (downside === 0) return mean > 0 ? SORTINO_CAP : 0;

  const annualised = (mean * 52) / (downside * Math.sqrt(52));
  return Math.min(annualised, SORTINO_CAP);
}

/** Sortino over the last `weeks` returns of a closes array. */
export function sortinoRatio(closes: number[], weeks = SORTINO_WEEKS): number | null {
  return sortinoAt(closes, closes.length - 1, weeks);
}

export function weeklyMetrics(bars: WeekBar[]): WeeklyMetrics {
  const n = bars.length;
  if (n === 0) {
    return { weeks: 0, latestWeek: null, latestClose: null, ema10: null, pctAboveEma: null, aboveEma: false, sortino: null };
  }
  const closes = bars.map((b) => b.close);
  const ema10 = ema(closes, WEEKLY_EMA_SPAN)[n - 1];
  const latestClose = closes[n - 1];
  return {
    weeks: n,
    latestWeek: bars[n - 1].week,
    latestClose,
    ema10,
    pctAboveEma: (latestClose / ema10 - 1) * 100,
    aboveEma: latestClose > ema10,
    sortino: sortinoRatio(closes),
  };
}
