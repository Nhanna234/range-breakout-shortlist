// Tests for the backtest simulation, costs and metrics. Run with: npm test
import assert from "node:assert/strict";
import { runBacktest, computeMetrics, PARK, type Panel } from "../lib/backtest";
import { buyCost, sellCost } from "../lib/costs";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

/** N consecutive Monday keys starting 2020-01-06. */
function weeks(n: number): string[] {
  const out: string[] = [];
  const d = new Date(Date.UTC(2020, 0, 6));
  for (let i = 0; i < n; i++) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 7);
  }
  return out;
}

function panelWith(stocks: Record<string, { close: number[]; score: (number | null)[] }>, lb: number[], n: number): Panel {
  return {
    index: "test",
    generatedAt: "",
    weeks: weeks(n),
    stocks,
    liquidbees: lb,
    benchmarks: { "Nifty 50": lb.slice() },
  };
}

const N = 12;
const params = (costs: boolean, picks = 1) => ({
  start: weeks(N)[0],
  end: weeks(N)[N - 1],
  capital: 100000,
  picks,
  costs,
});

test("buy and sell costs match hand calculation", () => {
  // Buy 1 lakh: STT 100 + stamp 15 + (exchange 2.97 + SEBI 1.00) x 1.18 GST = 118.62
  const b = buyCost(100000);
  assert.ok(Math.abs(b - 118.62) < 0.01, `buy cost ${b}`);
  // Sell 1 lakh: STT 100 + (exchange + SEBI) x 1.18 + DP 15.34 x 1.18 = 121.72
  const s = sellCost(100000);
  assert.ok(Math.abs(s - 121.72) < 0.01, `sell cost ${s}`);
  assert.equal(buyCost(0), 0);
});

test("with costs off and flat prices, the portfolio keeps its value", () => {
  const flat = Array(N).fill(100);
  const res = runBacktest(panelWith({ AAA: { close: flat, score: Array(N).fill(1) } }, flat, N), params(false));
  for (const v of res.equity) assert.ok(Math.abs(v - 100000) < 1e-6, `equity ${v}`);
  assert.equal(res.totalCost, 0);
});

test("one eligible stock rising 1% a week: equity follows the stock after the first trade", () => {
  // Signal at week 0, trade at close of week 1. Start value is in LiquidBees (flat).
  const aaa = Array.from({ length: N }, (_, i) => 100 * Math.pow(1.01, i));
  const res = runBacktest(panelWith({ AAA: { close: aaa, score: Array(N).fill(1) } }, Array(N).fill(100), N), params(false));
  const expected = 100000 * (aaa[N - 1] / aaa[1]);
  // Week 0 is in LiquidBees (flat), so the first 1% move is missed: compare from week 1.
  assert.ok(Math.abs(res.endValue - expected) / expected < 0.001, `end ${res.endValue} vs ${expected}`);
});

test("costs reduce the ending value and are reported", () => {
  const aaa = Array.from({ length: N }, (_, i) => 100 * Math.pow(1.01, i));
  const panel = panelWith({ AAA: { close: aaa, score: Array(N).fill(1) } }, Array(N).fill(100), N);
  const free = runBacktest(panel, params(false));
  const paid = runBacktest(panel, params(true));
  assert.ok(paid.totalCost > 0);
  assert.ok(paid.endValue < free.endValue);
  // Costs also stop compounding on the money they took, so the gap is a little above the total cost.
  const gap = free.endValue - paid.endValue;
  assert.ok(gap > 0.9 * paid.totalCost && gap < 1.5 * paid.totalCost, `gap ${gap} vs cost ${paid.totalCost}`);
});

test("unfilled slots are parked in LiquidBees", () => {
  // Two slots, one eligible stock: half in AAA, half in LiquidBees.
  const aaa = Array(N).fill(100);
  const res = runBacktest(panelWith({ AAA: { close: aaa, score: Array(N).fill(1) } }, Array(N).fill(100), N), params(false, 2));
  const park = res.holdings.find((h) => h.symbol === PARK);
  const stock = res.holdings.find((h) => h.symbol === "AAA");
  assert.ok(park && stock, "both positions held");
  assert.ok(Math.abs(park!.weight - 0.5) < 0.01, `park weight ${park!.weight}`);
  assert.ok(Math.abs(stock!.weight - 0.5) < 0.01, `stock weight ${stock!.weight}`);
  assert.equal(res.nextParkedWeight, 0.5);
});

test("the best-scored stocks are chosen when there are more candidates than slots", () => {
  const flat = Array(N).fill(100);
  const panel = panelWith(
    {
      LOW: { close: flat, score: Array(N).fill(0.5) },
      HIGH: { close: flat, score: Array(N).fill(3) },
      MID: { close: flat, score: Array(N).fill(1.5) },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 2));
  assert.deepEqual(res.nextPicks.map((p) => p.symbol), ["HIGH", "MID"]);
});

test("a date range that is too short is rejected", () => {
  const flat = Array(N).fill(100);
  const panel = panelWith({ AAA: { close: flat, score: Array(N).fill(1) } }, flat, N);
  assert.throws(() => runBacktest(panel, { ...params(false), start: weeks(N)[5], end: weeks(N)[6] }), /longer date range/);
});

test("annual CAGR of 1% a week matches 1.01^52 - 1", () => {
  const values = Array.from({ length: 53 }, (_, i) => 100 * Math.pow(1.01, i));
  const m = computeMetrics(values);
  assert.ok(Math.abs(m.cagr - (Math.pow(1.01, 52) - 1)) < 1e-9, `cagr ${m.cagr}`);
  assert.ok(Math.abs(m.maxDrawdown) < 1e-12);
});

test("max drawdown is measured from the peak", () => {
  const m = computeMetrics([100, 120, 90, 110]);
  assert.ok(Math.abs(m.maxDrawdown - (90 / 120 - 1)) < 1e-12);
});

console.log(`\n${passed} backtest tests passed`);
