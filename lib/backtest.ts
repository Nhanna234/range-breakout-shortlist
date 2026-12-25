// Sortino-ranked, equal-slot backtest with a weekly 10W EMA exit and a monthly rank check.
// Pure functions: the same code runs in the browser (for date/cost changes) and in tests.
//
// Rules:
//  - Eligible at week t: on the monthly shortlist (as of the prior completed month) and weekly close above
//    its 10W EMA. Ranked by 52W Sortino, highest first. A stock with no Sortino that week has no rank.
//  - Weekly exit: at any week t, a held stock whose weekly close is below its 10W EMA is sold.
//  - Month-end check: at the last weekly bar of each calendar month, a held stock that is outside the top N
//    by Sortino (or has no rank) is also sold. No other holding is resized: weights are not reset.
//  - Replacement: each sale is replaced by the highest-ranked eligible stock that is not already held, with
//    the sale proceeds split equally across the replacements. If there is no candidate, the cash is parked
//    in LiquidBees.
//  - Fill: at a month-end, any empty slots (fewer than N holdings) are filled from the top unheld stocks,
//    each up to 1/N of the portfolio value, funded from LiquidBees. Slots with no candidate stay in LiquidBees.
//  - Trades execute at the close of week t+1 (so no trade uses a price from before the signal).
//  - Every buy and sell pays the Zerodha-style costs in lib/costs.ts (if costs are switched on).
import { buyCost, sellCost } from "./costs";
import { ema } from "./engine";
import { RISK_FREE_WEEKLY, WEEKLY_EMA_SPAN } from "./weekly";

export const PARK = "LIQUIDBEES";

/** Pre-computed weekly data for one index. Built by scripts/build-backtest.ts. */
export interface Panel {
  index: string;
  generatedAt: string;
  /** Monday of each week, "YYYY-MM-DD", ascending. */
  weeks: string[];
  /** score = Sortino when the stock is eligible that week (on monthly list and above 10W EMA), else null. */
  stocks: Record<string, { close: (number | null)[]; score: (number | null)[] }>;
  liquidbees: (number | null)[];
  benchmarks: Record<string, (number | null)[]>;
}

export interface BacktestParams {
  start: string;
  end: string;
  capital: number;
  picks: number;
  costs: boolean;
}

export interface Metrics {
  totalReturn: number;
  cagr: number;
  vol: number;
  sharpe: number | null;
  sortino: number | null;
  maxDrawdown: number;
  calmar: number | null;
  years: number;
}

export interface Trade {
  week: string;
  symbol: string;
  side: "BUY" | "SELL";
  value: number;
  cost: number;
}

export interface Holding {
  symbol: string;
  shares: number;
  price: number;
  value: number;
  weight: number;
  score: number | null;
}

/**
 * What the strategy does at the next trade (decided at the close of the end week).
 * `replacements` are bought with the proceeds of `exits`; `fills` take empty slots (month-ends only).
 */
export type Action =
  | { kind: "trade"; exits: string[]; replacements: string[]; fills: string[] }
  | { kind: "hold" };

export interface BacktestResult {
  weeks: string[];
  equity: number[];
  benchmarks: Record<string, number[]>;
  metrics: { strategy: Metrics; benchmarks: Record<string, Metrics> };
  trades: Trade[];
  totalCost: number;
  /** Portfolio at the end date, after that week's trades. */
  holdings: Holding[];
  cash: number;
  endValue: number;
  /** The next trade the rules call for, from the close of the end date. */
  nextAction: Action;
  /** Stocks that the next trade would buy, with their Sortino at the end date and their role in the trade. */
  nextPicks: { symbol: string; score: number; role: "replacement" | "fill" }[];
}

interface Portfolio {
  cash: number;
  shares: Record<string, number>;
  lastPrice: Record<string, number>;
}

function stockPrice(panel: Panel, sym: string, i: number): number | null {
  if (sym === PARK) return panel.liquidbees[i] ?? null;
  return panel.stocks[sym]?.close[i] ?? null;
}

/** Weekly 10W EMA of each stock's own closes (the same EMA the weekly tab uses), aligned to the panel weeks. */
export function computeEmas(panel: Panel): Record<string, (number | null)[]> {
  const out: Record<string, (number | null)[]> = {};
  for (const [sym, s] of Object.entries(panel.stocks)) {
    const values: number[] = [];
    const at: number[] = [];
    s.close.forEach((c, i) => {
      if (c != null) {
        values.push(c);
        at.push(i);
      }
    });
    const series: (number | null)[] = new Array(s.close.length).fill(null);
    if (values.length > 0) {
      const e = ema(values, WEEKLY_EMA_SPAN);
      at.forEach((i, k) => (series[i] = e[k]));
    }
    out[sym] = series;
  }
  return out;
}

/** True if week i is the last weekly bar of its calendar month (the Monday a week later is in another month). */
export function isMonthEnd(weeks: string[], i: number): boolean {
  const next = new Date(Date.parse(weeks[i]) + 7 * 24 * 3600 * 1000).toISOString().slice(0, 7);
  return next !== weeks[i].slice(0, 7);
}

/** Stocks eligible at week i (score and close present), best Sortino first. */
function rankEligible(panel: Panel, i: number): { symbol: string; score: number }[] {
  const cands: { symbol: string; score: number }[] = [];
  for (const [symbol, s] of Object.entries(panel.stocks)) {
    const score = s.score[i];
    if (score != null && s.close[i] != null) cands.push({ symbol, score });
  }
  cands.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  return cands;
}

/**
 * The action decided at the close of week i, given the holdings the portfolio has at that close.
 * Exits: a held stock closing below its 10W EMA (any week), or at a month-end a held stock ranked outside the
 * top `picks` by Sortino (or with no rank). Candidates: the best-ranked eligible stocks not held.
 */
export function planAt(
  panel: Panel,
  port: Portfolio,
  emas: Record<string, (number | null)[]>,
  i: number,
  picks: number,
  monthEnd: boolean,
): Action {
  const ranked = rankEligible(panel, i);
  const rank = new Map<string, number>();
  ranked.forEach((c, k) => rank.set(c.symbol, k));
  const held = Object.keys(port.shares)
    .filter((s) => s !== PARK && port.shares[s] > 0)
    .sort();

  const exits: string[] = [];
  for (const sym of held) {
    const close = panel.stocks[sym]?.close[i];
    const e = emas[sym]?.[i];
    const belowEma = close != null && e != null && close < e;
    const outOfTop = monthEnd && (rank.get(sym) ?? Infinity) >= picks;
    if (belowEma || outOfTop) exits.push(sym);
  }

  // Month-ends also refill empty slots. Mid-month, a slot only reopens through an exit.
  const kept = held.length - exits.length;
  const slots = monthEnd ? Math.max(0, picks - kept) : exits.length;
  if (exits.length === 0 && slots === 0) return { kind: "hold" };

  const heldSet = new Set(held);
  const candidates = ranked
    .filter((c) => !heldSet.has(c.symbol))
    .slice(0, slots)
    .map((c) => c.symbol);
  const replacements = candidates.slice(0, exits.length);
  const fills = candidates.slice(exits.length);
  if (exits.length === 0 && candidates.length === 0) return { kind: "hold" };
  return { kind: "trade", exits, replacements, fills };
}

/** Trade the portfolio to target weights at week i. Returns the trades made. */
function rebalance(
  panel: Panel,
  port: Portfolio,
  target: Record<string, number>,
  i: number,
  week: string,
  costsOn: boolean,
): Trade[] {
  const trades: Trade[] = [];
  const assets = new Set<string>([...Object.keys(port.shares).filter((s) => port.shares[s] > 0), ...Object.keys(target)]);

  // Value at this week's close, using the last known price for any asset with a gap.
  const priceOf = (sym: string): number | null => {
    const p = stockPrice(panel, sym, i);
    if (p != null) port.lastPrice[sym] = p;
    return p ?? port.lastPrice[sym] ?? null;
  };
  let value = port.cash;
  for (const sym of assets) {
    const p = priceOf(sym);
    if (p != null) value += (port.shares[sym] ?? 0) * p;
  }

  // Sells first, so cash is available for buys.
  for (const sym of assets) {
    const held = port.shares[sym] ?? 0;
    const p = stockPrice(panel, sym, i);
    if (held <= 0 || p == null) continue;
    const current = held * p;
    const wanted = value * (target[sym] ?? 0);
    if (current <= wanted) continue;
    const sellValue = wanted <= 0 ? current : current - wanted;
    const soldShares = wanted <= 0 ? held : sellValue / p;
    const cost = costsOn ? sellCost(soldShares * p) : 0;
    port.shares[sym] = held - soldShares;
    if (port.shares[sym] < 1e-9) port.shares[sym] = 0;
    port.cash += soldShares * p - cost;
    trades.push({ week, symbol: sym, side: "SELL", value: soldShares * p, cost });
  }

  // Buys: size all buys to fit the cash on hand, after costs.
  const buys: { sym: string; value: number; price: number }[] = [];
  for (const sym of assets) {
    const p = stockPrice(panel, sym, i);
    if (p == null) continue;
    const current = (port.shares[sym] ?? 0) * p;
    const wanted = value * (target[sym] ?? 0);
    if (wanted > current) buys.push({ sym, value: wanted - current, price: p });
  }
  const totalBuy = buys.reduce((s, b) => s + b.value, 0);
  if (totalBuy > 0) {
    const costRatio = costsOn ? buyCost(totalBuy) / totalBuy : 0;
    const scale = Math.min(1, port.cash / (totalBuy * (1 + costRatio)));
    for (const b of buys) {
      const v = b.value * scale;
      const cost = costsOn ? buyCost(v) : 0;
      port.shares[b.sym] = (port.shares[b.sym] ?? 0) + v / b.price;
      port.cash -= v + cost;
      trades.push({ week, symbol: b.sym, side: "BUY", value: v, cost });
    }
  }

  parkCash(panel, port, i, week, costsOn, trades);
  return trades;
}

/** Sell every share of the given stocks at week i's prices. Their proceeds go to cash. */
function sellInFull(panel: Panel, port: Portfolio, syms: string[], i: number, week: string, costsOn: boolean, trades: Trade[]): void {
  for (const sym of syms) {
    const held = port.shares[sym] ?? 0;
    const p = stockPrice(panel, sym, i);
    if (held <= 0 || p == null) continue;
    const value = held * p;
    const cost = costsOn ? sellCost(value) : 0;
    port.shares[sym] = 0;
    port.cash += value - cost;
    trades.push({ week, symbol: sym, side: "SELL", value, cost });
  }
}

/** Buy one stock with up to `budget` of cash (costs included), and at most `cap` of value. Unused cash stays. */
function buyOne(
  panel: Panel,
  port: Portfolio,
  sym: string,
  budget: number,
  cap: number,
  i: number,
  week: string,
  costsOn: boolean,
  trades: Trade[],
): void {
  const p = stockPrice(panel, sym, i);
  if (p == null || budget <= 1) return;
  const ratio = costsOn ? 1 + buyCost(1) : 1; // costs are linear in value
  const v = Math.min(cap, budget / ratio);
  const cost = costsOn ? buyCost(v) : 0;
  port.shares[sym] = (port.shares[sym] ?? 0) + v / p;
  port.cash -= v + cost;
  trades.push({ week, symbol: sym, side: "BUY", value: v, cost });
}

/** Sell all LiquidBees into cash, so the cash can fund new positions. */
function liquidatePark(panel: Panel, port: Portfolio, i: number, week: string, costsOn: boolean, trades: Trade[]): void {
  sellInFull(panel, port, [PARK], i, week, costsOn, trades);
}

/**
 * Carry out an exit-and-replace trade at week i.
 * - Each exit is sold in full, and its proceeds buy one replacement (one for one). A replacement never takes
 *   another exit's proceeds, so with fewer candidates than exits the surplus stays in LiquidBees.
 * - Fills (empty slots, month-ends only) are funded from LiquidBees, each capped at 1/N of the portfolio value.
 * - No other holding is touched.
 */
function executeTrade(
  panel: Panel,
  port: Portfolio,
  exits: string[],
  replacements: string[],
  fills: string[],
  picks: number,
  i: number,
  week: string,
  costsOn: boolean,
): Trade[] {
  const trades: Trade[] = [];
  const portfolioValue = markValue(panel, port, i);

  const proceeds: number[] = [];
  for (const sym of exits) {
    const before = port.cash;
    sellInFull(panel, port, [sym], i, week, costsOn, trades);
    proceeds.push(port.cash - before);
  }

  replacements.forEach((sym, k) => {
    if (k < proceeds.length) buyOne(panel, port, sym, proceeds[k], Infinity, i, week, costsOn, trades);
  });

  const fillable = fills.filter((s) => stockPrice(panel, s, i) != null);
  if (fillable.length > 0) {
    liquidatePark(panel, port, i, week, costsOn, trades);
    const each = port.cash / fillable.length;
    for (const sym of fillable) buyOne(panel, port, sym, each, portfolioValue / picks, i, week, costsOn, trades);
  }

  parkCash(panel, port, i, week, costsOn, trades);
  return trades;
}

/** Any cash left over (small, or with no buyable stock) goes into LiquidBees. */
function parkCash(panel: Panel, port: Portfolio, i: number, week: string, costsOn: boolean, trades: Trade[]): void {
  const parkPrice = stockPrice(panel, PARK, i);
  if (parkPrice != null && port.cash > 1) {
    const ratio = costsOn ? 1 + buyCost(1) : 1;
    const v = port.cash / ratio;
    const cost = costsOn ? buyCost(v) : 0;
    port.shares[PARK] = (port.shares[PARK] ?? 0) + v / parkPrice;
    port.cash -= v + cost;
    trades.push({ week, symbol: PARK, side: "BUY", value: v, cost });
  }
}

/** Carry out a planned action at week i (prices of week i). */
function execute(
  panel: Panel,
  port: Portfolio,
  action: Action,
  i: number,
  week: string,
  picks: number,
  costsOn: boolean,
): Trade[] {
  if (action.kind === "hold") return [];
  return executeTrade(panel, port, action.exits, action.replacements, action.fills, picks, i, week, costsOn);
}

function markValue(panel: Panel, port: Portfolio, i: number): number {
  let v = port.cash;
  for (const [sym, n] of Object.entries(port.shares)) {
    if (n <= 0) continue;
    const p = stockPrice(panel, sym, i);
    if (p != null) port.lastPrice[sym] = p;
    v += n * (p ?? port.lastPrice[sym] ?? 0);
  }
  return v;
}

export function computeMetrics(values: number[], weeksPerYear = 52): Metrics {
  const n = values.length;
  const years = Math.max((n - 1) / weeksPerYear, 1e-9);
  const first = values[0];
  const last = values[n - 1];
  const totalReturn = last / first - 1;
  const cagr = Math.pow(last / first, 1 / years) - 1;

  const rets: number[] = [];
  for (let k = 1; k < n; k++) rets.push(values[k] / values[k - 1] - 1);
  const mean = rets.reduce((s, r) => s + r, 0) / Math.max(rets.length, 1);
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(rets.length - 1, 1);
  const vol = Math.sqrt(variance) * Math.sqrt(weeksPerYear);
  const excess = rets.map((r) => r - RISK_FREE_WEEKLY);
  const meanExcess = excess.reduce((s, r) => s + r, 0) / Math.max(excess.length, 1);
  const sharpe = vol > 0 ? (meanExcess * weeksPerYear) / vol : null;
  const dd = Math.sqrt(excess.reduce((s, r) => s + Math.min(r, 0) ** 2, 0) / Math.max(excess.length, 1));
  const sortino = dd > 0 ? (meanExcess * weeksPerYear) / (dd * Math.sqrt(weeksPerYear)) : null;

  let peak = values[0];
  let maxDrawdown = 0;
  for (const v of values) {
    peak = Math.max(peak, v);
    maxDrawdown = Math.min(maxDrawdown, v / peak - 1);
  }
  const calmar = maxDrawdown < 0 ? cagr / -maxDrawdown : null;
  return { totalReturn, cagr, vol, sharpe, sortino, maxDrawdown, calmar, years };
}

/** Benchmark closes from week i0 to iN, forward-filled over gaps and scaled to the capital. */
function benchmarkPath(closes: (number | null)[], i0: number, iN: number, capital: number, name: string): number[] {
  let last: number | null = null;
  const out: number[] = [];
  for (let i = i0; i <= iN; i++) {
    if (closes[i] != null) last = closes[i];
    if (last == null) throw new Error(`No ${name} price at or before the start date.`);
    out.push(last);
  }
  const base = out[0];
  return out.map((c) => (c / base) * capital);
}

export function runBacktest(panel: Panel, params: BacktestParams): BacktestResult {
  const { weeks } = panel;
  const i0 = weeks.findIndex((w) => w >= params.start);
  let iN = -1;
  for (let i = weeks.length - 1; i >= 0; i--) {
    if (weeks[i] <= params.end) {
      iN = i;
      break;
    }
  }
  if (i0 < 0 || iN < 0 || iN - i0 < 3) throw new Error("Choose a longer date range (at least four weeks).");
  if (params.picks < 1 || params.picks > 50) throw new Error("Number of stocks must be between 1 and 50.");
  if (params.capital <= 0) throw new Error("Capital must be positive.");
  if (stockPrice(panel, PARK, i0) == null) {
    throw new Error(`No LiquidBees price on ${weeks[i0]}. Pick a later start date.`);
  }

  const emas = computeEmas(panel);
  const port: Portfolio = { cash: params.capital, shares: {}, lastPrice: {} };
  const trades: Trade[] = [];
  const equity: number[] = [];

  // Week i0: everything goes into LiquidBees until the first month-end rebalance.
  trades.push(...rebalance(panel, port, { [PARK]: 1 }, i0, weeks[i0], params.costs));
  equity.push(markValue(panel, port, i0));
  let pending = planAt(panel, port, emas, i0, params.picks, isMonthEnd(weeks, i0));

  for (let i = i0 + 1; i <= iN; i++) {
    trades.push(...execute(panel, port, pending, i, weeks[i], params.picks, params.costs));
    equity.push(markValue(panel, port, i));
    if (i < iN) pending = planAt(panel, port, emas, i, params.picks, isMonthEnd(weeks, i));
  }

  const endValue = equity[equity.length - 1];
  const holdings: Holding[] = [];
  for (const [sym, n] of Object.entries(port.shares)) {
    if (n <= 0) continue;
    const price = stockPrice(panel, sym, iN) ?? port.lastPrice[sym] ?? 0;
    const value = n * price;
    holdings.push({
      symbol: sym,
      shares: n,
      price,
      value,
      weight: endValue > 0 ? value / endValue : 0,
      score: sym === PARK ? null : panel.stocks[sym]?.score[iN] ?? null,
    });
  }
  holdings.sort((a, b) => b.value - a.value);

  const nextAction = planAt(panel, port, emas, iN, params.picks, isMonthEnd(weeks, iN));
  const nextBuys: { symbol: string; role: "replacement" | "fill" }[] =
    nextAction.kind === "hold"
      ? []
      : [
          ...nextAction.replacements.map((symbol) => ({ symbol, role: "replacement" as const })),
          ...nextAction.fills.map((symbol) => ({ symbol, role: "fill" as const })),
        ];
  const benchmarks: Record<string, number[]> = {};
  const benchMetrics: Record<string, Metrics> = {};
  for (const [name, closes] of Object.entries(panel.benchmarks)) {
    const path = benchmarkPath(closes, i0, iN, params.capital, name);
    benchmarks[name] = path;
    benchMetrics[name] = computeMetrics(path);
  }

  return {
    weeks: weeks.slice(i0, iN + 1),
    equity,
    benchmarks,
    metrics: { strategy: computeMetrics(equity), benchmarks: benchMetrics },
    trades,
    totalCost: trades.reduce((s, t) => s + t.cost, 0),
    holdings,
    cash: port.cash,
    endValue,
    nextAction,
    nextPicks: nextBuys.map(({ symbol, role }) => ({
      symbol,
      score: panel.stocks[symbol]?.score[iN] ?? 0,
      role,
    })),
  };
}
