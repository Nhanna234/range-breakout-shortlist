// Mark Minervini's trend template, on weekly bars. Used as the universe filter for the Setup B weekly backtest:
// a stock can be bought only in a week when it passes every condition below.
//
// Daily to weekly: 150-day MA = 30-week, 200-day MA = 40-week, 50-day MA = 10-week. All averages are simple
// averages of weekly closes, as in Minervini's template.
//
// Conditions (week t, all must hold):
//   1. Close above the 30-week and 40-week averages.
//   2. 30-week average above the 40-week average.
//   3. 40-week average higher than it was 4 weeks earlier (rising for a month).
//   4. 10-week average above the 30-week and 40-week averages.
//   5. Close above the 10-week average.
//   6. Close at least 75% of the 52-week high (within 25% of the high). The high is the highest weekly high
//      of the 52 weeks up to and including week t.
//
// Not included: the 30%-above-52-week-low condition (Setup B already requires it) and the relative-strength rank.
export const MINERVINI_WEEKLY = {
  ma10: 10,
  ma30: 30,
  ma40: 40,
  risingWeeks: 4,
  highLookback: 52,
  minOfHigh: 0.75,
} as const;

/** Trailing simple average of `values` over `n` values, ending at each index. Null until n values exist. */
export function sma(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

/**
 * For one continuous run of weekly bars, whether the template holds at each index.
 * Indices before the run has enough history (the 40-week average plus the 4-week rise) are false.
 */
export function templateFlags(closes: number[], highs: number[], cfg = MINERVINI_WEEKLY): boolean[] {
  const n = closes.length;
  const flags = new Array<boolean>(n).fill(false);
  const m10 = sma(closes, cfg.ma10);
  const m30 = sma(closes, cfg.ma30);
  const m40 = sma(closes, cfg.ma40);
  for (let t = 0; t < n; t++) {
    if (t < cfg.ma40 - 1 + cfg.risingWeeks || t < cfg.highLookback - 1) continue;
    const c = closes[t];
    const a10 = m10[t] as number;
    const a30 = m30[t] as number;
    const a40 = m40[t] as number;
    const a40Earlier = m40[t - cfg.risingWeeks] as number;
    let high = -Infinity;
    for (let k = t - cfg.highLookback + 1; k <= t; k++) high = Math.max(high, highs[k]);
    flags[t] =
      c > a30 &&
      c > a40 &&
      a30 > a40 &&
      a40 > a40Earlier &&
      a10 > a30 &&
      a10 > a40 &&
      c > a10 &&
      c >= cfg.minOfHigh * high;
  }
  return flags;
}
