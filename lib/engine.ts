// Monthly consolidation-breakout shortlist engine.
//
// Rules (as agreed with the user):
//  - Level ("blue line") = the highest monthly close of a consolidation.
//  - Consolidation = at least MIN_BASE_MONTHS consecutive monthly closes, all
//    strictly below the level, ending the month before the breakout.
//  - Breakout = first monthly close above the level, within the last
//    BREAKOUT_WINDOW_MONTHS months.
//  - Closes must stay above the level after the breakout.
//  - Entry: pattern present AND close above the 12-month EMA.
//  - Exit: a monthly close below the 12-month EMA.
//  - Disqualifier: a monthly close below the level, at any time while on the list
//    (or while out, during the re-entry window).
//  - Re-entry: if a stock exited, it re-joins if it closes back above the 12-month
//    EMA within REENTRY_MONTHS months and has not closed below the level. After
//    that, it must meet the full entry rules again.

export interface MonthBar {
  month: string; // "YYYY-MM"
  close: number;
}

export interface EngineParams {
  emaSpan: number;
  minBaseMonths: number;
  breakoutWindowMonths: number;
  reentryMonths: number;
}

export const DEFAULT_PARAMS: EngineParams = {
  emaSpan: 12,
  minBaseMonths: 12,
  breakoutWindowMonths: 12,
  reentryMonths: 3,
};

export interface ShortlistResult {
  onList: boolean;
  level: number | null;
  levelMonth: string | null;
  breakoutMonth: string | null;
  consolidationMonths: number | null;
  latestMonth: string | null;
  latestClose: number | null;
  ema: number | null;
  pctAboveEma: number | null;
  lastEvent: string | null;
  events: { month: string; event: string }[];
  bars: number;
}

/** Exponential moving average, seeded with the first value (alpha = 2/(span+1)). */
export function ema(values: number[], span: number): number[] {
  const alpha = 2 / (span + 1);
  const out: number[] = [];
  let prev = values[0];
  for (const v of values) {
    prev = alpha * v + (1 - alpha) * prev;
    out.push(prev);
  }
  return out;
}

interface Consolidation {
  pivotIdx: number; // index of the level (highest close of the base)
  pivot: number;
  breakoutIdx: number;
}

/**
 * For a breakout at index j, find the earliest pivot p such that
 *  - every close in p+1 .. j-1 is strictly below closes[p],
 *  - the base length (j-1-p) is at least minBase,
 *  - closes[j] is above closes[p].
 * Scanning leftwards with a running max keeps this O(n) per j.
 */
export function findConsolidation(
  closes: number[],
  j: number,
  minBase: number,
): Consolidation | null {
  if (j < 1 || j >= closes.length) return null;
  let runMax = -Infinity; // max of closes[p+1 .. j-1]
  let found: Consolidation | null = null;
  for (let p = j - 1; p >= 0; p--) {
    const len = j - 1 - p;
    if (len >= minBase && closes[p] > runMax && closes[j] > closes[p]) {
      found = { pivotIdx: p, pivot: closes[p], breakoutIdx: j };
    }
    if (closes[p] > runMax) runMax = closes[p];
  }
  return found;
}

/** Run the monthly state machine over the full history. */
/**
 * Shortlist state for the bars. The state at month t uses only bars up to t, so when `trace` is
 * given it is filled with the on-list flag for every month (point-in-time, no look-ahead).
 */
export function evaluateShortlist(
  bars: MonthBar[],
  params: EngineParams = DEFAULT_PARAMS,
  trace?: boolean[],
): ShortlistResult {
  const cl = bars.map((b) => b.close);
  const months = bars.map((b) => b.month);
  const n = cl.length;
  const empty: ShortlistResult = {
    onList: false, level: null, levelMonth: null, breakoutMonth: null,
    consolidationMonths: null, latestMonth: months[n - 1] ?? null,
    latestClose: cl[n - 1] ?? null, ema: null, pctAboveEma: null,
    lastEvent: null, events: [], bars: n,
  };
  if (trace) trace.length = n;
  if (trace) trace.fill(false);
  if (n < params.minBaseMonths + 2) return empty;

  const e = ema(cl, params.emaSpan);
  const consCache = new Map<number, Consolidation | null>();
  const consAt = (j: number) => {
    if (!consCache.has(j)) consCache.set(j, findConsolidation(cl, j, params.minBaseMonths));
    return consCache.get(j) ?? null;
  };

  // Candidate for month t: earliest breakout j in the window whose consolidation is
  // still intact (every close from j to t above the level).
  const candidateAt = (t: number): Consolidation | null => {
    const from = Math.max(1, t - params.breakoutWindowMonths + 1);
    for (let j = from; j <= t; j++) {
      const c = consAt(j);
      if (!c) continue;
      let intact = true;
      for (let k = j; k <= t; k++) {
        if (cl[k] <= c.pivot) { intact = false; break; }
      }
      if (intact) return c;
    }
    return null;
  };

  let onList = false;
  let pivot: number | null = null;
  let pivotIdx: number | null = null;
  let breakoutIdx: number | null = null;
  let exitIdx: number | null = null;
  const events: { month: string; event: string }[] = [];

  for (let t = params.minBaseMonths; t < n; t++) {
    const cand = candidateAt(t);

    if (onList) {
      if (cl[t] < (pivot as number)) {
        onList = false; pivot = null; pivotIdx = null; breakoutIdx = null; exitIdx = null;
        events.push({ month: months[t], event: "DROP close below level" });
      } else if (cl[t] < e[t]) {
        onList = false; exitIdx = t;
        events.push({ month: months[t], event: "EXIT close below 12M EMA" });
      }
    } else if (exitIdx !== null) {
      if (cl[t] < (pivot as number)) {
        pivot = null; pivotIdx = null; breakoutIdx = null; exitIdx = null;
        events.push({ month: months[t], event: "DROP close below level while out" });
      } else if (t - exitIdx >= 1 && t - exitIdx <= params.reentryMonths && cl[t] > e[t]) {
        onList = true; exitIdx = null;
        events.push({ month: months[t], event: "RE-ADD close back above 12M EMA" });
      } else if (t - exitIdx > params.reentryMonths) {
        exitIdx = null; pivot = null; pivotIdx = null; breakoutIdx = null;
      }
    }

    if (!onList && exitIdx === null && cand && cl[t] > e[t]) {
      onList = true;
      pivot = cand.pivot; pivotIdx = cand.pivotIdx; breakoutIdx = cand.breakoutIdx;
      events.push({ month: months[t], event: "ADD pattern present, above 12M EMA" });
    }
    if (trace) trace[t] = onList;
  }

  const last = n - 1;
  const lastEvent = events.length ? events[events.length - 1].event : null;
  return {
    onList,
    level: pivot,
    levelMonth: pivotIdx !== null ? months[pivotIdx] : null,
    breakoutMonth: breakoutIdx !== null ? months[breakoutIdx] : null,
    consolidationMonths:
      pivotIdx !== null && breakoutIdx !== null ? breakoutIdx - 1 - pivotIdx : null,
    latestMonth: months[last],
    latestClose: cl[last],
    ema: e[last],
    pctAboveEma: ((cl[last] / e[last]) - 1) * 100,
    lastEvent,
    events,
    bars: n,
  };
}
