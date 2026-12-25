// Tests for the weekly Setup B portfolio backtest, on synthetic panels. Run: npx tsx scripts/test-setup-b-weekly-backtest.ts
import assert from "node:assert/strict";
import type { Panel } from "../lib/backtest";
import { runSetupBBacktest, SETUP_B_DEFAULTS, type SetupBParams } from "../lib/setup-b-weekly-backtest";
import { emaFromFirstClose } from "../lib/setup-b-weekly";
import { templateFlags, sma } from "../lib/minervini-weekly";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

const N = 130;
const weeks: string[] = [];
for (let i = 0; i < N; i++) {
  const d = new Date(Date.UTC(2020, 0, 6) + i * 7 * 86_400_000);
  weeks.push(d.toISOString().slice(0, 10));
}

const nulls = () => new Array<number | null>(N).fill(null);

/**
 * A stock that gives the Setup B signal at week SIGNAL (=82): rises 2% a week to PEAK (=79), pulls back 3% a week,
 * and the signal week closes 6% above the week before. Lows sit 1% under the close, except the signal week's low,
 * which is set to its EMA so the low-near-EMA rule holds. Weeks after the signal rise 1% a week, unless crashAt is set.
 */
const PEAK = 79;
const SIGNAL = 82;
function stock(opts: { crashAt?: number; scale?: number } = {}) {
  const scale = opts.scale ?? 1;
  const close: number[] = [];
  for (let j = 0; j < N; j++) {
    let c: number;
    if (j <= PEAK) c = 100 * Math.pow(1.02, j);
    else if (j < SIGNAL) c = 0.97 * 100 * Math.pow(1.02, PEAK) * Math.pow(0.97, j - PEAK - 1);
    else if (j === SIGNAL) c = close[SIGNAL - 1] * 1.06;
    else c = close[j - 1] * 1.01;
    if (opts.crashAt !== undefined && j === opts.crashAt) c = close[j - 1] * 0.5;
    close.push(c * scale);
  }
  const E = emaFromFirstClose(close, 10);
  const open = close.map((c, j) => (j === 0 ? c : close[j - 1]));
  const high = close.map((c) => c * 1.001);
  const low = close.map((c, j) => (j === SIGNAL ? E[j] : c * 0.99));
  return { close, open, high, low };
}

function panelOf(stocks: Record<string, ReturnType<typeof stock>>): Panel {
  const out: Panel["stocks"] = {};
  for (const [sym, s] of Object.entries(stocks)) {
    out[sym] = {
      close: s.close,
      open: s.open,
      high: s.high,
      low: s.low,
      sortino: nulls(),
      rsi: nulls(),
      ratio: nulls(),
      eligible: nulls(),
      reversal: nulls(),
    };
  }
  return {
    index: "test",
    generatedAt: "",
    weeks,
    stocks: out,
    liquidbees: nulls(),
    benchmarks: {},
  };
}

const params = (over: Partial<SetupBParams> = {}): SetupBParams => ({
  ...SETUP_B_DEFAULTS,
  start: weeks[0],
  end: weeks[N - 1],
  capital: 1_000_000,
  ...over,
});

test("a signal at a week's close is bought at the next week's open, sized at 1/10 of equity, with 1% cost", () => {
  const r = runSetupBBacktest(panelOf({ A: stock() }), params());
  const buys = r.trades.filter((t) => t.side === "BUY");
  assert.equal(buys.length, 1, `buys: ${buys.map((b) => b.week).join(",")}`);
  const b = buys[0];
  assert.equal(b.symbol, "A");
  assert.equal(b.week, weeks[SIGNAL + 1], "executes the week after the signal");
  assert.equal(b.price, (panelOf({ A: stock() }).stocks.A.open as number[])[SIGNAL + 1], "at that week's open");
  const alloc = b.cost / 0.01; // cost = alloc * 1%
  const equityAtSignal = r.equity[SIGNAL - 0];
  assert.ok(Math.abs(alloc - equityAtSignal / 10) < 1e-6, `alloc ${alloc} vs equity/10 ${equityAtSignal / 10}`);
  assert.ok(Math.abs(b.shares - (alloc * 0.99) / b.price) < 1e-9, "units = allocation net of 1% cost, divided by the open");
});

test("a held stock that closes below its 10-week EMA is sold at the next open, net of 1% cost", () => {
  const s = stock({ crashAt: 90 });
  const r = runSetupBBacktest(panelOf({ A: s }), params());
  const sells = r.trades.filter((t) => t.side === "SELL");
  assert.equal(sells.length >= 1, true, "a sell happened");
  const first = sells[0];
  assert.equal(first.week, weeks[91], "sold the week after the crash close");
  assert.equal(first.price, s.open[91], "at that week's open");
  const closed = r.positions.find((p) => p.status === "closed")!;
  assert.ok(closed, "round trip recorded");
  assert.equal(closed.proceeds, closed.units * first.price * 0.99, "proceeds = units x open x (1 - 1%)");
  assert.equal(closed.exitReason, "Closed below 10W EMA");
});

test("with one slot, only one of two identical qualifying stocks is bought (ties go to the earlier symbol)", () => {
  const r = runSetupBBacktest(panelOf({ B: stock(), A: stock() }), params({ slots: 1 }));
  const buys = r.trades.filter((t) => t.side === "BUY");
  assert.equal(buys.length, 1);
  assert.equal(buys[0].symbol, "A");
});

test("with two slots and two qualifying stocks, both are bought", () => {
  const r = runSetupBBacktest(panelOf({ A: stock(), B: stock() }), params({ slots: 2 }));
  const buys = r.trades.filter((t) => t.side === "BUY").map((t) => t.symbol).sort();
  assert.deepEqual(buys, ["A", "B"]);
});

test("if every buy's allocation is below the minimum fraction of target, no buys happen", () => {
  const r = runSetupBBacktest(panelOf({ A: stock() }), params({ minAllocFrac: 1.5 }));
  assert.equal(r.trades.filter((t) => t.side === "BUY").length, 0);
});

test("with no trades, unused cash grows at 6% a year (weekly compounding)", () => {
  const flatCloses = new Array(N).fill(100);
  const s = { close: flatCloses, open: flatCloses, high: flatCloses, low: flatCloses };
  const r = runSetupBBacktest(panelOf({ A: s }), params());
  assert.equal(r.trades.length, 0);
  const weeksElapsed = N - 1;
  const expected = 1_000_000 * Math.pow(1.06, weeksElapsed / 52);
  assert.ok(Math.abs(r.endValue - expected) < 1e-3, `end ${r.endValue} vs ${expected}`);
});

test("a panel with no weekly highs and lows is rejected with a rebuild message", () => {
  const p = panelOf({ A: stock() });
  for (const s of Object.values(p.stocks)) {
    delete s.high;
    delete s.low;
  }
  assert.throws(() => runSetupBBacktest(p, params()), /Rebuild/);
});

test("a date range with no weeks in the data is rejected", () => {
  assert.throws(() => runSetupBBacktest(panelOf({ A: stock() }), params({ start: "2099-01-01", end: "2099-12-31" })), /no weeks/);
});

test("simple moving average: trailing mean, null until n values exist", () => {
  const m = sma([1, 2, 3, 4, 5], 3);
  assert.deepEqual(m, [null, null, 2, 3, 4]);
});

test("Minervini template: a steady uptrend passes once there is enough history", () => {
  const closes = Array.from({ length: 120 }, (_, i) => 100 * Math.pow(1.01, i));
  const flags = templateFlags(closes, closes.map((c) => c * 1.002));
  assert.equal(flags.slice(0, 43).some(Boolean), false, "no flag before the 40-week rise can be measured");
  assert.equal(flags[119], true);
});

test("Minervini template: a steady downtrend never passes", () => {
  const closes = Array.from({ length: 120 }, (_, i) => 100 * Math.pow(0.99, i));
  const flags = templateFlags(closes, closes.map((c) => c * 1.002));
  assert.equal(flags.some(Boolean), false);
});

test("Minervini template: a stock more than 25% below its 52-week high fails", () => {
  const closes = Array.from({ length: 120 }, (_, i) => (i < 90 ? 100 * Math.pow(1.01, i) : 100 * Math.pow(1.01, 89) * 0.6));
  const flags = templateFlags(closes, closes.map((c) => c * 1.002));
  assert.equal(flags[119], false, "close is 40% below the high");
});

test("with the template required, a signal is bought only in weeks the template holds", () => {
  const s = stock();
  const flags = templateFlags(s.close, s.high);
  const withT = runSetupBBacktest(panelOf({ A: s }), params({ requireTemplate: true }));
  const withoutT = runSetupBBacktest(panelOf({ A: s }), params({ requireTemplate: false }));
  assert.equal(withoutT.trades.filter((t) => t.side === "BUY").length, 1, "without the template the signal buys");
  assert.equal(withT.trades.filter((t) => t.side === "BUY").length, flags[SIGNAL] ? 1 : 0);
});

/** Repeating pattern: up weeks then down weeks. Up-week lows touch the EMA, so the signal rules repeat. */
function repeating(): Panel {
  const build = (phase: number) => {
    const period = 10;
    const close: number[] = [];
    let c = 100;
    for (let i = 0; i < N; i++) {
      const k = (i + phase) % period;
      const prev = c;
      c = k < 8 ? prev * 1.05 : prev * 0.99;
      close.push(c);
    }
    const E = emaFromFirstClose(close, 10);
    const open: number[] = [];
    const high: number[] = [];
    const low: number[] = [];
    for (let i = 0; i < N; i++) {
      const k = (i + phase) % period;
      const prev = i ? close[i - 1] : close[0];
      open.push(prev);
      high.push(Math.max(close[i], prev) * 1.002);
      low.push(k < 8 ? Math.min(E[i], close[i] * 0.999) : close[i] * 0.995);
    }
    return { close, open, high, low };
  };
  const stocks: Panel["stocks"] = {};
  for (let s = 0; s < 3; s++) {
    const b = build(s * 3);
    stocks[`S${s}`] = { ...b, sortino: nulls(), rsi: nulls(), ratio: nulls(), eligible: nulls(), reversal: nulls() };
  }
  return { index: "test", generatedAt: "", weeks, stocks, liquidbees: nulls(), benchmarks: {} };
}

test("with a cap of 1, a stock is never bought twice", () => {
  const r = runSetupBBacktest(repeating(), params({ requireTemplate: false, maxLotsPerStock: 1 }));
  const buys = r.trades.filter((t) => t.side === "BUY");
  assert.ok(buys.length > 0, "the pattern produces signals");
  assert.equal(buys.filter((t) => t.reason.startsWith("Add-on")).length, 0);
  assert.equal(new Set(buys.map((t) => t.symbol)).size, buys.length);
});

test("with a cap of 3, a held stock can be added to on a new signal, but never beyond 3 buys", () => {
  const r = runSetupBBacktest(repeating(), params({ requireTemplate: false, maxLotsPerStock: 3 }));
  const buys = r.trades.filter((t) => t.side === "BUY");
  const addOns = buys.filter((t) => t.reason.startsWith("Add-on"));
  assert.ok(addOns.length > 0, "an add-on buy happens");
  const perStock: Record<string, number> = {};
  for (const b of buys) perStock[b.symbol] = (perStock[b.symbol] ?? 0) + 1;
  assert.ok(Math.max(...Object.values(perStock)) <= 3);
  assert.equal(Math.max(...Object.values(perStock)), 3, "the cap is reached");
});

console.log(`\n${passed} weekly Setup B backtest tests passed`);
