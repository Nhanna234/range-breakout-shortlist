// Sortino-ranked backtest with a weekly 10W EMA exit and a monthly rank check.
// Pure functions: the same code runs in the browser (for date/cost changes) and in tests.
//
// Rules:
//  - Eligible at week t: on the monthly shortlist (as of the prior completed month) and weekly close above
//    its 10W EMA. Ranked by 52W Sortino, highest first. A stock with no Sortino that week has no rank.
//  - Signal: taken at the weekly close of week t, using only information up to that close.
//  - Weekly exit: a held stock whose weekly close is below its 10W EMA is sold.
//  - Month-end check: at the last weekly bar of each calendar month, a held stock outside the top N by Sortino
//    (or with no rank) is also sold. No other holding is resized: weights are not reset.
//  - Fill: at a month-end, if fewer than N stocks are held, the empty slots are filled from the top unheld
//    candidates.
//  - Replacement: each sale is paired with the highest-ranked eligible stock that is not already held.
//  - Distribution: all cash raised in that step (the sale proceeds, plus any cash already in LiquidBees) is
//    split equally among the new entrants. With no candidate, the cash stays in LiquidBees.
//  - Execution: a trade signalled at the close of week t is executed at the opening price of week t+1 (the
//    first trading day after the signal). Equity is marked at weekly closes.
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
  /**
   * close: weekly close. open: opening price of the week's first trading day (split-adjusted).
   * sortino: 52-week Sortino. rsi: Wilder RSI(14). ratio: close / lowest weekly low of the previous 52 weeks.
   * eligible: 1 if on the monthly shortlist and above the 10W EMA. reversal: 1 if the week is a reversal candle (lib/signals.ts).
   * If open is missing, trades fall back to the weekly close.
   */
  stocks: Record<
    string,
    {
      /** Weekly high and low, split-adjusted. Added for the Setup B weekly backtest; absent in panels built before that. */
      high?: (number | null)[];
      low?: (number | null)[];
      close: (number | null)[];
      open?: (number | null)[];
      sortino: (number | null)[];
      rsi: (number | null)[];
      ratio: (number | null)[];
      eligible: (number | null)[];
      reversal: (number | null)[];
    }
  >;
  liquidbees: (number | null)[];
  liquidbeesOpen?: (number | null)[];
  benchmarks: Record<string, (number | null)[]>;
}

export interface BacktestParams {
  start: string;
  end: string;
  capital: number;
  picks: number;
  costs: boolean;
  /** A stock needs a 52-week Sortino strictly above this to be bought or kept at a month-end. */
  minSortino: number;
  /** A stock needs a weekly RSI(14) strictly above this to be bought. */
  minRsi: number;
  /** Slippage per trade as a fraction of the open: buys fill this much above it, sells this much below. 0.005 = 0.5%. */
  slippage: number;
  /**
   * At each month-end, trim any holding above one slot (portfolio value / picks) back to the slot, and cap each
   * month-end entrant at one slot. Cash left over is parked in LiquidBees until the next trade.
   */
  trimToSlot: boolean;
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
  /** Monday of the week the trade was executed (at that week's opening price). */
  week: string;
  symbol: string;
  side: "BUY" | "SELL";
  /** Execution price per unit (the opening price). */
  price: number;
  /** Units bought or sold. */
  shares: number;
  /** Value of the units at `price`, before costs. */
  value: number;
  cost: number;
  /** Why the trade happened, e.g. "Replaces ABC" or "Closed below 10W EMA". */
  reason: string;
}

/** One round trip: a stock bought and later sold (or still held at the end date, marked at its close). */
export interface Position {
  symbol: string;
  status: "closed" | "open";
  entryWeek: string;
  entryPrice: number;
  units: number;
  /** Cash paid for the units, including the buy costs. */
  invested: number;
  entryReason: string;
  exitWeek: string;
  exitPrice: number;
  exitReason: string;
  /** Calendar days from the Monday of the entry week to the Monday of the exit week. */
  daysHeld: number;
  /** Cash received, net of sell costs. For an open position, the sell costs it would incur are deducted as well. */
  proceeds: number;
  /** proceeds - invested, in rupees, after all costs. */
  pnl: number;
  /** pnl / invested. */
  returnPct: number;
}

export interface Holding {
  symbol: string;
  shares: number;
  price: number;
  value: number;
  weight: number;
  sortino: number | null;
}

/** A stock that passes every entry rule at a week's close, ranked for buying. */
export interface Candidate {
  symbol: string;
  sortino: number;
  rsi: number;
  ratio: number;
}

/**
 * What the strategy does at the next trade (decided at the close of the end week, executed at the next open).
 * `replacements` pair with the sold `exits`; `fills` take empty slots (month-ends only). All entrants share the
 * cash raised equally.
 */
export type Action =
  | {
      kind: "trade";
      exits: string[];
      exitReasons: Record<string, string>;
      replacements: string[];
      fills: string[];
      /** Month-end trims: shares to sell from holdings above one slot. Only present when there are any. */
      trims?: { symbol: string; shares: number }[];
      /** Month-end cap on what each entrant may take, in rupees. Only present at a month-end with trimming on. */
      entrantCap?: number;
    }
  | { kind: "hold" };

export interface BacktestResult {
  weeks: string[];
  equity: number[];
  benchmarks: Record<string, number[]>;
  metrics: { strategy: Metrics; benchmarks: Record<string, Metrics> };
  trades: Trade[];
  /** Round trips: closed ones in the order they were sold, then any still held at the end date. */
  positions: Position[];
  totalCost: number;
  /** Portfolio at the end date, after that week's trades. */
  holdings: Holding[];
  cash: number;
  endValue: number;
  /** The next trade the rules call for: decided at the close of the end date, executed at the next open. */
  nextAction: Action;
  /** Stocks the next trade would buy, with their indicators at the end date and their role. */
  nextPicks: (Candidate & { role: "replacement" | "fill" })[];
}

interface Portfolio {
  cash: number;
  shares: Record<string, number>;
  lastPrice: Record<string, number>;
}

/** Close of week i, used for valuation and for the exit test. */
function stockPrice(panel: Panel, sym: string, i: number): number | null {
  if (sym === PARK) return panel.liquidbees[i] ?? null;
  return panel.stocks[sym]?.close[i] ?? null;
}

/** Price a trade executes at: the opening price of week i. Falls back to the close if the open is missing. */
function tradePrice(panel: Panel, sym: string, i: number): number | null {
  if (sym === PARK) return panel.liquidbeesOpen?.[i] ?? panel.liquidbees[i] ?? null;
  const s = panel.stocks[sym];
  if (!s) return null;
  return s.open?.[i] ?? s.close[i] ?? null;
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

/**
 * Stocks that pass every entry rule at week i's close, best first. The ranking is close over the 52-week low
 * (higher is better). Rules: a reversal candle at the 10W EMA (see lib/signals.ts), a 52-week Sortino strictly
 * above `minSortino`, and a weekly RSI(14) strictly above `minRsi`.
 */
export function candidatesAt(panel: Panel, i: number, f: { minSortino: number; minRsi: number }): Candidate[] {
  const out: Candidate[] = [];
  for (const [symbol, s] of Object.entries(panel.stocks)) {
    if (s.reversal[i] !== 1) continue;
    const sortino = s.sortino[i];
    const rsi = s.rsi[i];
    const ratio = s.ratio[i];
    if (sortino == null || sortino <= f.minSortino) continue;
    if (rsi == null || rsi <= f.minRsi) continue;
    if (ratio == null) continue;
    out.push({ symbol, sortino, rsi, ratio });
  }
  out.sort((a, b) => b.ratio - a.ratio || a.symbol.localeCompare(b.symbol));
  return out;
}

/**
 * Holdable stocks at week i's close, best first by close over the 52-week low: on the monthly shortlist, above the
 * 10W EMA (no reversal candle needed, since a holding rarely shows one), with a Sortino above `minSortino` and an
 * RSI above `minRsi`. A month-end sells any holding outside the top `picks` of this list.
 */
export function holdableAt(panel: Panel, i: number, f: { minSortino: number; minRsi: number }): Candidate[] {
  const out: Candidate[] = [];
  for (const [symbol, s] of Object.entries(panel.stocks)) {
    if (s.eligible[i] !== 1) continue;
    const sortino = s.sortino[i];
    const rsi = s.rsi[i];
    const ratio = s.ratio[i];
    if (sortino == null || sortino <= f.minSortino) continue;
    if (rsi == null || rsi <= f.minRsi) continue;
    if (ratio == null) continue;
    out.push({ symbol, sortino, rsi, ratio });
  }
  out.sort((a, b) => b.ratio - a.ratio || a.symbol.localeCompare(b.symbol));
  return out;
}

/**
 * The action decided at the close of week i, given the holdings the portfolio has at that close.
 * Exits: a held stock closing below its 10W EMA (any week), or at a month-end a held stock outside the top `picks`
 * of the holdable list (see holdableAt). Candidates: stocks with a reversal candle that pass the filters, best
 * first, not already held. A month-end also fills empty slots up to `picks`. Other weeks buy only as replacements.
 */
export function planAt(
  panel: Panel,
  port: Portfolio,
  emas: Record<string, (number | null)[]>,
  i: number,
  picks: number,
  monthEnd: boolean,
  f: { minSortino: number; minRsi: number },
  trimToSlot = false,
): Action {
  const ranked = candidatesAt(panel, i, f);
  const topHoldable = new Set(holdableAt(panel, i, f).slice(0, picks).map((c) => c.symbol));
  const held = Object.keys(port.shares)
    .filter((s) => s !== PARK && port.shares[s] > 0)
    .sort();

  const exits: string[] = [];
  const exitReasons: Record<string, string> = {};
  for (const sym of held) {
    const close = panel.stocks[sym]?.close[i];
    const e = emas[sym]?.[i];
    const belowEma = close != null && e != null && close < e;
    const outOfTop = monthEnd && !topHoldable.has(sym);
    if (!belowEma && !outOfTop) continue;
    exits.push(sym);
    const emaText = "Closed below 10W EMA";
    const rankText = `Outside top ${picks} by close / 52W low at month-end`;
    exitReasons[sym] = belowEma && outOfTop ? `${emaText}; ${rankText}` : belowEma ? emaText : rankText;
  }

  // Month-ends also refill empty slots. Mid-month, a slot only reopens through an exit.
  const kept = held.length - exits.length;
  const slots = monthEnd ? Math.max(0, picks - kept) : exits.length;
  const heldSet = new Set(held);
  const candidates = ranked
    .filter((c) => !heldSet.has(c.symbol))
    .slice(0, slots)
    .map((c) => c.symbol);
  // Month-end trim: size every kept holding to one slot at the signal close. The slot is the portfolio value
  // (holdings and LiquidBees at their closes, including the cash that the exits will raise) divided by `picks`.
  let trims: { symbol: string; shares: number }[] = [];
  let entrantCap: number | undefined;
  if (monthEnd && trimToSlot) {
    const exitSet = new Set(exits);
    // LiquidBees is priced from the panel's LiquidBees series, not from the stock table.
    const priceAt = (sym: string) => (sym === PARK ? panel.liquidbees[i] ?? null : panel.stocks[sym]?.close[i] ?? null);
    let value = port.cash;
    for (const [sym, n] of Object.entries(port.shares)) {
      if (n <= 0) continue;
      const c = priceAt(sym);
      if (c != null) value += n * c;
    }
    const slot = value / picks;
    entrantCap = slot;
    for (const sym of held) {
      if (sym === PARK || exitSet.has(sym)) continue;
      const c = priceAt(sym);
      if (c == null || c <= 0) continue;
      const target = Math.floor(slot / c + 1e-9);
      const excess = port.shares[sym] - target;
      if (excess > 0) trims.push({ symbol: sym, shares: excess });
    }
  }

  if (exits.length === 0 && candidates.length === 0 && trims.length === 0) return { kind: "hold" };
  return {
    kind: "trade",
    exits,
    exitReasons,
    replacements: candidates.slice(0, exits.length),
    fills: candidates.slice(exits.length),
    ...(trims.length > 0 ? { trims } : {}),
    ...(entrantCap !== undefined ? { entrantCap } : {}),
  };
}

/** Sell `shares` of one holding (not all of it) at week i's opening price, less slippage. Proceeds go to cash. */
function sellSome(
  panel: Panel,
  port: Portfolio,
  sym: string,
  shares: number,
  i: number,
  week: string,
  costsOn: boolean,
  slip: number,
  trades: Trade[],
  reason: string,
): void {
  const held = port.shares[sym] ?? 0;
  const open = tradePrice(panel, sym, i);
  const n = Math.min(shares, held);
  if (n <= 0 || open == null) return;
  const p = open * (1 - slip);
  const value = n * p;
  const cost = costsOn ? sellCost(value) : 0;
  port.shares[sym] = held - n;
  port.cash += value - cost;
  trades.push({ week, symbol: sym, side: "SELL", price: p, shares: n, value, cost, reason });
}

/** Sell every share of the given stocks at week i's opening price. Proceeds go to cash. */
function sellInFull(
  panel: Panel,
  port: Portfolio,
  syms: string[],
  i: number,
  week: string,
  costsOn: boolean,
  slip: number,
  trades: Trade[],
  reasonOf: (sym: string) => string,
): void {
  for (const sym of syms) {
    const held = port.shares[sym] ?? 0;
    const open = tradePrice(panel, sym, i);
    if (held <= 0 || open == null) continue;
    const p = open * (1 - slip);
    const value = held * p;
    const cost = costsOn ? sellCost(value) : 0;
    port.shares[sym] = 0;
    port.cash += value - cost;
    trades.push({ week, symbol: sym, side: "SELL", price: p, shares: held, value, cost, reason: reasonOf(sym) });
  }
}

/** Buy one stock with `budget` of cash, costs included, at week i's opening price. Unused cash stays. */
function buyOne(
  panel: Panel,
  port: Portfolio,
  sym: string,
  budget: number,
  i: number,
  week: string,
  costsOn: boolean,
  slip: number,
  trades: Trade[],
  reason: string,
): void {
  const open = tradePrice(panel, sym, i);
  if (open == null || budget <= 1) return;
  const p = open * (1 + slip);
  const shares = wholeSharesFor(budget, p, costsOn);
  if (shares < 1) return;
  const v = shares * p;
  const cost = costsOn ? buyCost(v) : 0;
  port.shares[sym] = (port.shares[sym] ?? 0) + shares;
  port.cash -= v + cost;
  trades.push({ week, symbol: sym, side: "BUY", price: p, shares, value: v, cost, reason });
}

/**
 * Whole units that `budget` pays for at `price`, costs included, rounded down. Costs are linear in value, so the
 * cost of a buy is a fixed multiple of its value. Whatever the rounding leaves stays in cash.
 */
function wholeSharesFor(budget: number, price: number, costsOn: boolean): number {
  const ratio = costsOn ? 1 + buyCost(1) : 1;
  return Math.floor(budget / (price * ratio) + 1e-9);
}

/** Any cash left over goes into LiquidBees (at its opening price). */
function parkCash(panel: Panel, port: Portfolio, i: number, week: string, costsOn: boolean, slip: number, trades: Trade[], reason: string): void {
  const open = tradePrice(panel, PARK, i);
  const parkPrice = open == null ? null : open * (1 + slip);
  if (parkPrice != null && port.cash > 1) {
    const shares = wholeSharesFor(port.cash, parkPrice, costsOn);
    if (shares < 1) return;
    const v = shares * parkPrice;
    const cost = costsOn ? buyCost(v) : 0;
    port.shares[PARK] = (port.shares[PARK] ?? 0) + shares;
    port.cash -= v + cost;
    trades.push({ week, symbol: PARK, side: "BUY", price: parkPrice, shares, value: v, cost, reason });
  }
}

/**
 * Carry out an exit-and-replace trade at week i, at the opening prices of week i.
 * 1. Sell the exits in full: this raises cash.
 * 2. If there are entrants, sell LiquidBees too (cash raised earlier), then split all the cash equally among the
 *    entrants. Entrants are the replacements plus any fills, and only stocks with a price this week count.
 * 3. Park any cash left over. No other holding is touched.
 */
function executeTrade(
  panel: Panel,
  port: Portfolio,
  action: Extract<Action, { kind: "trade" }>,
  i: number,
  week: string,
  costsOn: boolean,
  slip: number,
): Trade[] {
  const trades: Trade[] = [];
  for (const t of action.trims ?? []) {
    sellSome(panel, port, t.symbol, t.shares, i, week, costsOn, slip, trades, "Trimmed to one slot at month-end");
  }
  sellInFull(panel, port, action.exits, i, week, costsOn, slip, trades, (sym) => action.exitReasons[sym] ?? "Sold");

  // Pair each replacement with the exit it replaces (by position) before dropping any stock without a price.
  const entrants = [
    ...action.replacements.map((symbol, k) => ({ symbol, reason: `Replaces ${action.exits[k]}` })),
    ...action.fills.map((symbol) => ({ symbol, reason: "Fills an empty slot" })),
  ].filter((e) => tradePrice(panel, e.symbol, i) != null);
  if (entrants.length > 0) {
    sellInFull(panel, port, [PARK], i, week, costsOn, slip, trades, () => "Parked cash redeployed into new entrants");
    const equal = port.cash / entrants.length;
    const each = action.entrantCap === undefined ? equal : Math.min(equal, action.entrantCap);
    for (const e of entrants) buyOne(panel, port, e.symbol, each, i, week, costsOn, slip, trades, e.reason);
  }

  parkCash(panel, port, i, week, costsOn, slip, trades, "Unused cash parked in LiquidBees");
  return trades;
}

/** Carry out a planned action at week i (opening prices of week i). */
function execute(panel: Panel, port: Portfolio, action: Action, i: number, week: string, costsOn: boolean, slip: number): Trade[] {
  if (action.kind === "hold") return [];
  return executeTrade(panel, port, action, i, week, costsOn, slip);
}

/**
 * Pair each stock's buy with its later sale, in trade order. A stock is never partly sold, so each sale closes
 * the open round trip in full. Stocks still held at the end are closed at their end-date close, with the sell
 * costs they would incur deducted, so open and closed rows are comparable.
 */
function buildPositions(
  panel: Panel,
  trades: Trade[],
  holdings: Holding[],
  endWeek: string,
  costsOn: boolean,
  slip: number,
): Position[] {
  type Open = { entry: Trade; units: number; invested: number };
  const open = new Map<string, Open>();
  const closed: Position[] = [];

  const toPosition = (o: Open, exit: { week: string; price: number; reason: string }, proceeds: number, status: "closed" | "open"): Position => {
    const pnl = proceeds - o.invested;
    return {
      symbol: o.entry.symbol,
      status,
      entryWeek: o.entry.week,
      entryPrice: o.entry.price,
      units: o.units,
      invested: o.invested,
      entryReason: o.entry.reason,
      exitWeek: exit.week,
      exitPrice: exit.price,
      exitReason: exit.reason,
      daysHeld: Math.round((Date.parse(exit.week) - Date.parse(o.entry.week)) / 86400000),
      proceeds,
      pnl,
      returnPct: o.invested > 0 ? pnl / o.invested : 0,
    };
  };

  for (const t of trades) {
    if (t.symbol === PARK) continue;
    if (t.side === "BUY") {
      const o = open.get(t.symbol);
      if (o) {
        o.units += t.shares;
        o.invested += t.value + t.cost;
      } else {
        open.set(t.symbol, { entry: t, units: t.shares, invested: t.value + t.cost });
      }
    } else {
      const o = open.get(t.symbol);
      if (!o) continue;
      if (t.shares < o.units) {
        // A trim: close only the shares sold, with their share of the cost. The rest stays open.
        const part = (o.invested * t.shares) / o.units;
        const piece: Open = { entry: o.entry, units: t.shares, invested: part };
        closed.push(toPosition(piece, { week: t.week, price: t.price, reason: t.reason }, t.value - t.cost, "closed"));
        o.units -= t.shares;
        o.invested -= part;
        continue;
      }
      open.delete(t.symbol);
      closed.push(
        toPosition(o, { week: t.week, price: t.price, reason: t.reason }, t.value - t.cost, "closed"),
      );
    }
  }

  const stillOpen: Position[] = [];
  for (const [sym, o] of open) {
    const h = holdings.find((x) => x.symbol === sym);
    // Marked at its close, less the slippage a sale would pay.
    const price = (h?.price ?? o.entry.price) * (1 - slip);
    const value = o.units * price;
    const notionalSell = costsOn ? sellCost(value) : 0;
    stillOpen.push(toPosition(o, { week: endWeek, price, reason: "Still held at the end date (marked at its close)" }, value - notionalSell, "open"));
  }
  return [...closed, ...stillOpen];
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
  if (Object.values(panel.stocks).some((s) => !("reversal" in s) || !("eligible" in s))) {
    throw new Error("The backtest data was built before the entry rules changed. Run the Backtest data workflow.");
  }
  if (tradePrice(panel, PARK, i0) == null) {
    throw new Error(`No LiquidBees price on ${weeks[i0]}. Pick a later start date.`);
  }

  const filters = { minSortino: params.minSortino, minRsi: params.minRsi };
  const emas = computeEmas(panel);
  const port: Portfolio = { cash: params.capital, shares: {}, lastPrice: {} };
  const trades: Trade[] = [];
  const equity: number[] = [];

  // Week i0: the capital goes into LiquidBees at the opening price, until the first month-end fill.
  parkCash(panel, port, i0, weeks[i0], params.costs, params.slippage, trades, "Starting capital parked in LiquidBees");
  equity.push(markValue(panel, port, i0));
  let pending = planAt(panel, port, emas, i0, params.picks, isMonthEnd(weeks, i0), filters, params.trimToSlot);

  for (let i = i0 + 1; i <= iN; i++) {
    trades.push(...execute(panel, port, pending, i, weeks[i], params.costs, params.slippage));
    equity.push(markValue(panel, port, i));
    if (i < iN) pending = planAt(panel, port, emas, i, params.picks, isMonthEnd(weeks, i), filters, params.trimToSlot);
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
      sortino: sym === PARK ? null : panel.stocks[sym]?.sortino[iN] ?? null,
    });
  }
  holdings.sort((a, b) => b.value - a.value);

  const nextAction = planAt(panel, port, emas, iN, params.picks, isMonthEnd(weeks, iN), filters, params.trimToSlot);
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
    positions: buildPositions(panel, trades, holdings, weeks[iN], params.costs, params.slippage),
    totalCost: trades.reduce((s, t) => s + t.cost, 0),
    holdings,
    cash: port.cash,
    endValue,
    nextAction,
    nextPicks: nextBuys.map(({ symbol, role }) => ({
      symbol,
      sortino: panel.stocks[symbol]?.sortino[iN] ?? 0,
      rsi: panel.stocks[symbol]?.rsi[iN] ?? 0,
      ratio: panel.stocks[symbol]?.ratio[iN] ?? 0,
      role,
    })),
  };
}
