// Weekly Setup B portfolio backtest, run on the weekly panel (data/backtests/*.json).
//
// Rules, as Ali specified them (same as the monthly Setup B, with weeks for months and a 10-week EMA):
//   - Decision at a week's close, execution at the next week's open.
//   - Entry: the signal rules in lib/setup-b-weekly.ts. Candidates are ranked by close / 52-week low, highest first,
//     and fill the free slots from the top.
//   - Exit: a weekly close below the 10-week EMA. Sold at the next open.
//   - Sizing: 10 equal slots, one slot per lot. Target = total equity at the close / slots. Each buy = min(target, cash / number of buys).
//     No buys that week if that allocation is below 20% of target. Positions are never resized after entry.
//   - Costs: 1% per side, taken from quantity on buys and from proceeds on sells.
//   - Unused cash earns 6% a year.
//   - Add-ons: a stock already held can be bought again on a new signal, up to maxLotsPerStock lots in total. Each add-on
//     is sized like a new buy and uses one slot. The 10-week EMA exit sells all of the stock's lots.
//   - Universe: every stock in the index panel. No monthly shortlist step.
//   - No slippage and no whole-share rounding, matching the monthly Setup B engine.
import type { Panel, Metrics, Trade, Position } from "./backtest";
import { computeMetrics } from "./backtest";
import { templateFlags } from "./minervini-weekly";
import {
  evaluateSetupBWeekly,
  emaFromFirstClose,
  SETUP_B_WEEKLY,
  type Candle,
  type SetupBWeeklyEval,
} from "./setup-b-weekly";

export interface SetupBParams {
  start: string;
  end: string;
  capital: number;
  slots: number;
  /** Cost per side as a fraction of the traded value. 0.01 = 1%. */
  cost: number;
  /** Annual yield on unused cash. 0.06 = 6%. */
  cashYield: number;
  /** A buy is skipped if its allocation is below this fraction of the target. */
  minAllocFrac: number;
  /** Only stocks that pass Minervini's weekly trend template in that week can be bought. */
  requireTemplate: boolean;
  /** Most buys (lots) that one stock can have open at once, counting the first buy. Each lot uses one slot. */
  maxLotsPerStock: number;
}

export const SETUP_B_DEFAULTS: SetupBParams = {
  start: "",
  end: "",
  capital: 1_000_000,
  slots: 10,
  cost: 0.01,
  cashYield: 0.06,
  minAllocFrac: 0.2,
  requireTemplate: true,
  maxLotsPerStock: 3,
};

/** One buy of a stock. A stock can hold several lots, one per buy. */
interface Lot {
  units: number;
  entryWeek: string;
  entryPrice: number;
  invested: number;
  entryReason: string;
}

export interface SetupBHolding {
  symbol: string;
  units: number;
  price: number;
  value: number;
  weight: number;
}

export interface SetupBPick {
  symbol: string;
  close: number;
  closeOver52Low: number;
  pullbackWeeks: number | null;
  ema: number;
  role: "fill";
}

export interface SetupBBacktestResult {
  weeks: string[];
  equity: number[];
  benchmarks: Record<string, number[]>;
  metrics: { strategy: Metrics; benchmarks: Record<string, Metrics> };
  trades: Trade[];
  /** Round trips: closed ones in sell order, then any still held at the end date, marked at the last close. */
  positions: Position[];
  totalCost: number;
  holdings: SetupBHolding[];
  cash: number;
  endValue: number;
  /** Stocks the next week's open would buy (decided at the end date's close). */
  nextPicks: SetupBPick[];
  /** Holdings the next week's open would sell (close below the 10-week EMA at the end date). */
  nextSells: string[];
}

type StockData = Panel["stocks"][string];

interface Segment {
  from: number;
  to: number;
  candles: Candle[];
  closes: number[];
  ema: number[];
  /** Minervini weekly trend template, per bar of this run. */
  template: boolean[];
}

interface Prepared {
  segments: Segment[];
  /** For each panel week: index into segments, or -1 when the stock has no complete bar that week. */
  segOf: Int32Array;
}

function hasBar(s: StockData, p: number): boolean {
  return s.close[p] != null && s.high?.[p] != null && s.low?.[p] != null;
}

/** Splits a stock's history into runs of complete weekly bars. Each run gets its own EMA seeded at its first close. */
function prepare(weeks: string[], s: StockData): Prepared {
  const W = weeks.length;
  const segOf = new Int32Array(W).fill(-1);
  const segments: Segment[] = [];
  let p = 0;
  while (p < W) {
    if (!hasBar(s, p)) {
      p++;
      continue;
    }
    let q = p;
    while (q + 1 < W && hasBar(s, q + 1)) q++;
    const candles: Candle[] = [];
    for (let k = p; k <= q; k++) {
      const close = s.close[k] as number;
      candles.push({
        date: weeks[k],
        open: s.open?.[k] ?? close,
        high: s.high![k] as number,
        low: s.low![k] as number,
        close,
      });
    }
    const closes = candles.map((c) => c.close);
    const ema = emaFromFirstClose(closes, SETUP_B_WEEKLY.emaSpan);
    const template = templateFlags(closes, candles.map((c) => c.high));
    segments.push({ from: p, to: q, candles, closes, ema, template });
    for (let k = p; k <= q; k++) segOf[k] = segments.length - 1;
    p = q + 1;
  }
  return { segments, segOf };
}

function evalAt(prep: Prepared, p: number): SetupBWeeklyEval | null {
  const si = prep.segOf[p];
  if (si < 0) return null;
  const seg = prep.segments[si];
  return evaluateSetupBWeekly(seg.candles, p - seg.from, SETUP_B_WEEKLY, { closes: seg.closes, ema: seg.ema });
}

function templateAt(prep: Prepared, p: number): boolean {
  const si = prep.segOf[p];
  if (si < 0) return false;
  const seg = prep.segments[si];
  return seg.template[p - seg.from];
}

function emaAt(prep: Prepared, p: number): number | null {
  const si = prep.segOf[p];
  if (si < 0) return null;
  const seg = prep.segments[si];
  return seg.ema[p - seg.from];
}

/** Price a trade executes at: the week's open, falling back to its close if the open is missing. */
function tradePx(s: StockData, p: number): number | null {
  return s.open?.[p] ?? s.close[p] ?? null;
}

const MS_PER_DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / MS_PER_DAY);

export function runSetupBBacktest(panel: Panel, params: SetupBParams): SetupBBacktestResult {
  const weeks = panel.weeks;
  const syms = Object.keys(panel.stocks);
  const startIdx = weeks.findIndex((w) => w >= params.start);
  let endIdx = -1;
  for (let i = weeks.length - 1; i >= 0; i--) {
    if (weeks[i] <= params.end) {
      endIdx = i;
      break;
    }
  }
  if (startIdx < 0 || endIdx < startIdx) throw new Error("The date range contains no weeks in the data.");

  const preps = new Map<string, Prepared>();
  let anyBars = false;
  for (const sym of syms) {
    const prep = prepare(weeks, panel.stocks[sym]);
    if (prep.segments.length > 0) anyBars = true;
    preps.set(sym, prep);
  }
  if (!anyBars) {
    throw new Error("This backtest data has no weekly highs and lows. Rebuild it with npm run build-backtest, then try again.");
  }

  const cashFactor = Math.pow(1 + params.cashYield, 1 / 52);
  const buyCost = params.cost;
  let cash = params.capital;
  const held = new Map<string, Lot[]>();
  const lotCount = (lots: Map<string, Lot[]> = held) => {
    let n = 0;
    for (const l of lots.values()) n += l.length;
    return n;
  };
  const lastPrice = new Map<string, number>();

  let pendingSells: string[] = [];
  let pendingBuys: SetupBPick[] = [];
  let pendingTarget = 0;

  const trades: Trade[] = [];
  const positions: Position[] = [];
  let totalCost = 0;
  const equity: number[] = [];
  const outWeeks: string[] = [];
  let nextPicks: SetupBPick[] = [];
  let nextSells: string[] = [];

  const closePx = (sym: string, p: number): number | null => {
    const c = panel.stocks[sym].close[p];
    return c == null ? null : c;
  };

  for (let p = startIdx; p <= endIdx; p++) {
    const week = weeks[p];
    outWeeks.push(week);

    // 1. Cash earns its yield over the week, then the orders decided at the last close execute at this open.
    if (p > startIdx) cash *= cashFactor;

    // Sells: every lot of a stock that closed below its EMA.
    for (const sym of pendingSells) {
      const lots = held.get(sym);
      const px = tradePx(panel.stocks[sym], p);
      if (!lots || px == null) continue; // no price this week: keep the holding
      for (const h of lots) {
        const value = h.units * px;
        const cost = value * buyCost;
        const proceeds = value - cost;
        cash += proceeds;
        totalCost += cost;
        trades.push({ week, symbol: sym, side: "SELL", price: px, shares: h.units, value, cost, reason: "Closed below 10W EMA" });
        positions.push({
          symbol: sym,
          status: "closed",
          entryWeek: h.entryWeek,
          entryPrice: h.entryPrice,
          units: h.units,
          invested: h.invested,
          entryReason: h.entryReason,
          exitWeek: week,
          exitPrice: px,
          exitReason: "Closed below 10W EMA",
          daysHeld: daysBetween(h.entryWeek, week),
          proceeds,
          pnl: proceeds - h.invested,
          returnPct: (proceeds - h.invested) / h.invested,
        });
      }
      held.delete(sym);
    }

    // Buys: sized at execution from the cash on hand, against the target set at the last close.
    const executable = pendingBuys.filter(
      (c) => (held.get(c.symbol)?.length ?? 0) < params.maxLotsPerStock && tradePx(panel.stocks[c.symbol], p) != null,
    );
    if (executable.length > 0 && pendingTarget > 0) {
      const alloc = Math.min(pendingTarget, cash / executable.length);
      if (alloc >= params.minAllocFrac * pendingTarget && alloc > 0) {
        for (const c of executable) {
          const px = tradePx(panel.stocks[c.symbol], p) as number;
          const units = (alloc * (1 - buyCost)) / px;
          const cost = alloc * buyCost;
          cash -= alloc;
          totalCost += cost;
          const lots = held.get(c.symbol) ?? [];
          const lotNo = lots.length + 1;
          const reason = lotNo === 1 ? "Setup B weekly signal" : `Add-on ${lotNo - 1}`;
          lots.push({ units, entryWeek: week, entryPrice: px, invested: alloc, entryReason: `${reason} (k=${c.pullbackWeeks ?? "?"})` });
          held.set(c.symbol, lots);
          trades.push({ week, symbol: c.symbol, side: "BUY", price: px, shares: units, value: units * px, cost, reason });
        }
      }
    }

    // 2. Value the portfolio at this close.
    let value = cash;
    for (const [sym, lots] of held) {
      const c = closePx(sym, p);
      if (c != null) lastPrice.set(sym, c);
      const price = lastPrice.get(sym);
      for (const h of lots) value += h.units * (price ?? h.entryPrice);
    }
    equity.push(value);

    // 3. Decide the next open's orders from this close.
    const sells: string[] = [];
    for (const sym of held.keys()) {
      const ev = evalAt(preps.get(sym)!, p);
      const ema = emaAt(preps.get(sym)!, p);
      const c = closePx(sym, p);
      if (ev && ema != null && c != null && c < ema) sells.push(sym);
    }
    const sellSet = new Set(sells);
    const lotsSold = sells.reduce((n, sym) => n + (held.get(sym)?.length ?? 0), 0);
    const lotsAfterSells = lotCount() - lotsSold;

    const candidates: SetupBPick[] = [];
    for (const sym of syms) {
      if (sellSet.has(sym)) continue;
      if ((held.get(sym)?.length ?? 0) >= params.maxLotsPerStock) continue;
      if (params.requireTemplate && !templateAt(preps.get(sym)!, p)) continue;
      const ev = evalAt(preps.get(sym)!, p);
      if (!ev || !ev.signal) continue;
      candidates.push({
        symbol: sym,
        close: panel.stocks[sym].close[p] as number,
        closeOver52Low: ev.detail.closeOver52Low,
        pullbackWeeks: ev.detail.pullbackWeeks,
        ema: ev.detail.ema,
        role: "fill",
      });
    }
    candidates.sort((a, b) => b.closeOver52Low - a.closeOver52Low || a.symbol.localeCompare(b.symbol));
    const freeSlots = Math.max(0, params.slots - lotsAfterSells);
    const picks = candidates.slice(0, freeSlots);

    pendingSells = sells;
    pendingBuys = picks;
    pendingTarget = value / params.slots;
    nextSells = sells;
    nextPicks = picks;
  }

  // Lots still open at the end date, marked at the last close and net of the cost to sell.
  const endWeek = weeks[endIdx];
  let endValue = cash;
  const holdings: SetupBHolding[] = [];
  for (const [sym, lots] of held) {
    const price = lastPrice.get(sym) ?? lots[0].entryPrice;
    let units = 0;
    let value = 0;
    for (const h of lots) {
      const v = h.units * price;
      units += h.units;
      value += v;
      const proceeds = v * (1 - buyCost);
      positions.push({
        symbol: sym,
        status: "open",
        entryWeek: h.entryWeek,
        entryPrice: h.entryPrice,
        units: h.units,
        invested: h.invested,
        entryReason: h.entryReason,
        exitWeek: endWeek,
        exitPrice: price,
        exitReason: "Open at end date",
        daysHeld: daysBetween(h.entryWeek, endWeek),
        proceeds,
        pnl: proceeds - h.invested,
        returnPct: (proceeds - h.invested) / h.invested,
      });
    }
    endValue += value;
    holdings.push({ symbol: sym, units, price, value, weight: 0 });
  }
  for (const h of holdings) h.weight = endValue > 0 ? h.value / endValue : 0;

  const benchmarks: Record<string, number[]> = {};
  const benchMetrics: Record<string, Metrics> = {};
  for (const [name, series] of Object.entries(panel.benchmarks)) {
    let base: number | null = null;
    const vals: number[] = [];
    let last: number | null = null;
    for (let p = startIdx; p <= endIdx; p++) {
      const v = series[p];
      if (v != null) last = v;
      if (base == null && last != null) base = last;
      vals.push(base != null && last != null ? (params.capital * last) / base : NaN);
    }
    const clean = vals.filter((v) => Number.isFinite(v));
    if (clean.length < 2) continue;
    benchmarks[name] = vals;
    benchMetrics[name] = computeMetrics(clean, 52);
  }

  return {
    weeks: outWeeks,
    equity,
    benchmarks,
    metrics: { strategy: computeMetrics(equity, 52), benchmarks: benchMetrics },
    trades,
    positions,
    totalCost,
    holdings,
    cash,
    endValue,
    nextPicks,
    nextSells,
  };
}
