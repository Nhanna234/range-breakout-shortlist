// Weekly Setup B (pullback reversal) buy signal. Same rules as the monthly Setup B, with weeks for months and a
// 10-week EMA for the 12-month EMA. Decided on the weekly close, executed at the next week's open.
// Pure functions, no I/O. Thresholds live in SETUP_B_WEEKLY.
//
// Not included: the median daily turnover floor and the optional volume switches. Ali dropped both for now.
// Exits are a weekly close below the 10-week EMA only. This is separate from the monthly Setup B exits.

export interface Candle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export const SETUP_B_WEEKLY = {
  emaSpan: 10, // 10-week EMA, seeded with the first close, smoothing 2 / (span + 1)
  highLookback: 52, // recent high = highest close of the previous 52 weeks
  kMin: 1, // pullback candles between the high week and the signal week
  kMax: 4,
  slopeWindow: 10, // EMA slope measured over 10 weeks, before the signal week
  slopeMin: 0.06, // slope must be strictly above +6%
  lowVsEmaMin: -0.10, // signal week's low within -10% .. +5% of that week's EMA
  lowVsEmaMax: 0.05,
  minWeeklyReturn: 0.05, // weekly return at least +5%
  minClosingRange: 0.6, // (close - low) / (high - low) at least 0.60
  lowLookback: 52, // 52-week low includes the signal week
  minAboveLow: 0.3, // close at least 30% above its 52-week low
  maxExtension: 1.7, // close no more than 1.7x the EMA
  minHistoryWeeks: 24,
} as const;

export type SetupBWeeklyConfig = typeof SETUP_B_WEEKLY;

/** EMA seeded with the first close (the monthly Setup B engine's convention), smoothing 2 / (span + 1). */
export function emaFromFirstClose(closes: number[], span: number): number[] {
  const out = new Array<number>(closes.length);
  if (closes.length === 0) return out;
  const a = 2 / (span + 1);
  out[0] = closes[0];
  for (let t = 1; t < closes.length; t++) out[t] = a * closes[t] + (1 - a) * out[t - 1];
  return out;
}

export interface SetupBWeeklyEval {
  date: string; // signal week
  signal: boolean; // every check below passes (turnover not yet included)
  failed: string[];
  checks: {
    pullback: boolean; // recent high 1-4 weeks back, and every close since it is at or above the EMA
    slope: boolean;
    lowNearEma: boolean;
    closeAboveEma: boolean;
    weekReturn: boolean;
    closingRange: boolean;
    distFromLow: boolean;
    extension: boolean;
    history: boolean;
  };
  detail: {
    pullbackWeeks: number | null; // k: weeks between the high and the signal week
    ema: number;
    slope: number;
    lowVsEmaPct: number;
    weekReturnPct: number;
    closingRange: number;
    low52: number;
    closeOver52Low: number; // close / 52-week low
    extension: number; // close / EMA
  };
}

/**
 * Evaluates the weekly Setup B rules at week index `i` (the signal week, a completed candle).
 * Returns null when there is not enough history for the longest lookback.
 */
export function evaluateSetupBWeekly(
  candles: Candle[],
  i: number,
  cfg: SetupBWeeklyConfig = SETUP_B_WEEKLY,
  precomputed?: { closes: number[]; ema: number[] },
): SetupBWeeklyEval | null {
  const need = Math.max(cfg.highLookback, cfg.lowLookback, cfg.slopeWindow + 1);
  if (i < need || i >= candles.length) return null;

  // The backtest passes the closes and EMA once per stock, so the whole series is not rebuilt for every week.
  const closes = precomputed?.closes ?? candles.map((c) => c.close);
  const E = precomputed?.ema ?? emaFromFirstClose(closes, cfg.emaSpan);
  const c = candles[i];

  // Recent high: highest close of the highLookback weeks before the signal week.
  let hi = -Infinity;
  for (let j = i - cfg.highLookback; j <= i - 1; j++) hi = Math.max(hi, closes[j]);

  // Pullback length: the most recent week whose close reached that high. k = weeks between it and the signal week.
  // k = 0 means the last week was the high, which is no signal. The search reaches past kMax so the result can
  // be reported and rejected, as the monthly engine does.
  let k: number | null = null;
  for (let kk = 0; kk <= cfg.kMax + 2; kk++) {
    if (closes[i - kk - 1] >= hi) {
      k = kk;
      break;
    }
  }
  // Every close from the high week through the week before the signal must be at or above the EMA.
  let aboveRun = k !== null;
  if (k !== null) {
    for (let j = i - 1; j >= i - k - 1; j--) {
      if (closes[j] < E[j]) {
        aboveRun = false;
        break;
      }
    }
  }
  const pullback = k !== null && k >= cfg.kMin && k <= cfg.kMax && aboveRun;

  const slope = E[i - 1] / E[i - 1 - cfg.slopeWindow] - 1;
  const lowVsEma = c.low / E[i] - 1;
  const weekReturn = c.close / closes[i - 1] - 1;
  const range = c.high - c.low;
  const closingRange = range > 0 ? (c.close - c.low) / range : NaN;
  let low52 = Infinity;
  for (let j = i - cfg.lowLookback + 1; j <= i; j++) low52 = Math.min(low52, candles[j].low);
  const closeOver52Low = c.close / low52;
  const extension = c.close / E[i];

  const checks = {
    pullback,
    slope: slope > cfg.slopeMin,
    lowNearEma: lowVsEma >= cfg.lowVsEmaMin && lowVsEma <= cfg.lowVsEmaMax,
    closeAboveEma: c.close > E[i],
    weekReturn: weekReturn >= cfg.minWeeklyReturn,
    closingRange: closingRange >= cfg.minClosingRange, // NaN (no range) fails
    distFromLow: closeOver52Low - 1 >= cfg.minAboveLow,
    extension: extension <= cfg.maxExtension,
    history: i + 1 >= cfg.minHistoryWeeks,
  };
  const failed = Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name);

  return {
    date: c.date,
    signal: failed.length === 0,
    failed,
    checks,
    detail: {
      pullbackWeeks: k,
      ema: E[i],
      slope,
      lowVsEmaPct: lowVsEma * 100,
      weekReturnPct: weekReturn * 100,
      closingRange,
      low52,
      closeOver52Low,
      extension,
    },
  };
}

/** Held stock exit: weekly close below the 10-week EMA (the exit decided here; Setup B's 1.7x limit is not used). */
export function exitSignalWeekly(candles: Candle[], i: number, cfg: SetupBWeeklyConfig = SETUP_B_WEEKLY): boolean {
  const E = emaFromFirstClose(candles.map((c) => c.close), cfg.emaSpan);
  return candles[i].close < E[i];
}
