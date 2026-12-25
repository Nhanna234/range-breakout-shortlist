// Tests for the backtest simulation, costs and metrics. Run with: npm test
import assert from "node:assert/strict";
import { runBacktest, computeMetrics, computeEmas, isMonthEnd, PARK, type Panel } from "../lib/backtest";
import { low52Ratio, reversalFlag, rsiSeries } from "../lib/signals";
import { buyCost, sellCost } from "../lib/costs";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

/** N consecutive Monday keys starting 2020-01-06. Weeks 0-3 are January, 4-7 February, 8-11 March. */
function weeks(n: number): string[] {
  const out: string[] = [];
  const d = new Date(Date.UTC(2020, 0, 6));
  for (let i = 0; i < n; i++) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 7);
  }
  return out;
}

/**
 * score: the test's stand-in for the entry signal. A non-null score makes the week a reversal candle, and the score
 * is also the Sortino and the ratio, so a higher score ranks higher. RSI is 60 in every week.
 */
type Series = { close: (number | null)[]; score: (number | null)[]; open?: (number | null)[] };

/** Panel for tests. Opens default to the closes, so prices do not move between a signal and its execution. */
function panelWith(stocks: Record<string, Series>, lb: number[], n: number): Panel {
  const full: Panel["stocks"] = {};
  for (const [sym, s] of Object.entries(stocks)) {
    full[sym] = {
      close: s.close,
      open: s.open ?? s.close,
      sortino: s.score,
      rsi: s.score.map((v) => (v == null ? null : 60)),
      ratio: s.score,
      eligible: s.score.map((v) => (v == null ? 0 : 1)),
      reversal: s.score.map((v) => (v == null ? 0 : 1)),
    };
  }
  return {
    index: "test",
    generatedAt: "",
    weeks: weeks(n),
    stocks: full,
    liquidbees: lb,
    liquidbeesOpen: lb,
    benchmarks: { "Nifty 50": lb.slice() },
  };
}

const N = 12;
const W = weeks(N);
// Thresholds at zero, so the old tests keep their meaning. The threshold tests below set them explicitly.
const params = (costs: boolean, picks = 1) => ({
  start: W[0],
  end: W[N - 1],
  capital: 100000,
  picks,
  costs,
  minSortino: 0,
  minRsi: 0,
  slippage: 0,
  trimToSlot: false,
});
const flat = Array(N).fill(100);

test("slippage: buys fill 0.5% above the open, the trade and position log carry that price, and the end value falls", () => {
  const panel = panelWith({ AAA: { close: flat, score: Array(N).fill(1) } }, flat, N);
  const res = runBacktest(panel, { ...params(false), slippage: 0.005 });
  const buy = res.trades.find((t) => t.symbol === "AAA" && t.side === "BUY");
  assert.ok(buy, "AAA was bought");
  assert.ok(Math.abs(buy!.price - 100.5) < 1e-9, `buy price ${buy!.price}`);
  const pos = res.positions.find((p) => p.symbol === "AAA");
  assert.ok(pos && Math.abs(pos.entryPrice - 100.5) < 1e-9, "position log shows the slipped entry price");
  const free = runBacktest(panel, { ...params(false), slippage: 0 });
  assert.ok(res.endValue < free.endValue, "slippage lowers the end value");
});

test("month-end trim: a holding far above one slot is cut back to the slot, and the trimmed piece is in the position log", () => {
  // Two stocks, picks = 2. A rises 15% a week, B is flat. Each month-end, A is trimmed to half the portfolio value.
  const A = Array.from({ length: N }, (_, i) => 100 * Math.pow(1.15, i));
  const panel = panelWith(
    { A: { close: A, score: Array(N).fill(1) }, B: { close: flat, score: Array(N).fill(1) } },
    flat,
    N,
  );
  const off = runBacktest(panel, { ...params(false, 2), trimToSlot: false });
  assert.equal(off.trades.filter((t) => t.reason === "Trimmed to one slot at month-end").length, 0);

  const on = runBacktest(panel, { ...params(false, 2), trimToSlot: true });
  const trims = on.trades.filter((t) => t.reason === "Trimmed to one slot at month-end");
  assert.ok(trims.length > 0, "a trim happened at a month-end");
  assert.ok(trims.every((t) => t.symbol === "A" && t.side === "SELL"), "only the oversized holding is trimmed");
  const trimmed = on.positions.filter((p) => p.exitReason === "Trimmed to one slot at month-end");
  assert.ok(trimmed.length === trims.length, "each trim appears as a closed row in the position log");
  // A trim sells some of the holding, never all of it, so A is still held after the trim.
  assert.ok(on.holdings.some((h) => h.symbol === "A" && h.shares > 0), "A is still held after the trim");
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

test("month-end detection: the last weekly bar of a month", () => {
  assert.equal(isMonthEnd(W, 3), true); // 27 Jan; next Monday is 3 Feb
  assert.equal(isMonthEnd(W, 2), false); // 20 Jan; next Monday is 27 Jan
  assert.equal(isMonthEnd(W, 7), true); // 24 Feb; next Monday is 2 Mar
});

test("the 10W EMA of a stock uses only its own weekly closes, seeded with the first close", () => {
  const panel = panelWith({ AAA: { close: [100, null, 110, ...Array(N - 3).fill(110)], score: Array(N).fill(1) } }, flat, N);
  const e = computeEmas(panel).AAA;
  assert.equal(e[0], 100);
  assert.equal(e[1], null);
  const alpha = 2 / 11;
  assert.ok(Math.abs(e[2]! - (100 + alpha * 10)) < 1e-9, `ema ${e[2]}`);
});

test("with costs off and flat prices, the portfolio keeps its value", () => {
  const res = runBacktest(panelWith({ AAA: { close: flat, score: Array(N).fill(1) } }, flat, N), params(false));
  for (const v of res.equity) assert.ok(Math.abs(v - 100000) < 1e-6, `equity ${v}`);
  assert.equal(res.totalCost, 0);
});

test("one eligible stock rising 1% a week: equity follows the stock from the first month-end buy", () => {
  // Month-end at week 3 (27 Jan): the stock is bought at the close of week 4. Before that: LiquidBees (flat).
  const aaa = Array.from({ length: N }, (_, i) => 100 * Math.pow(1.01, i));
  const res = runBacktest(panelWith({ AAA: { close: aaa, score: Array(N).fill(1) } }, flat, N), params(false));
  const expected = 100000 * (aaa[N - 1] / aaa[4]);
  assert.ok(Math.abs(res.endValue - expected) / expected < 0.001, `end ${res.endValue} vs ${expected}`);
});

test("costs reduce the ending value and are reported", () => {
  const aaa = Array.from({ length: N }, (_, i) => 100 * Math.pow(1.01, i));
  const panel = panelWith({ AAA: { close: aaa, score: Array(N).fill(1) } }, flat, N);
  const free = runBacktest(panel, params(false));
  const paid = runBacktest(panel, params(true));
  assert.ok(paid.totalCost > 0);
  assert.ok(paid.endValue < free.endValue);
  // Costs also stop compounding on the money they took, so the gap is a little above the total cost.
  const gap = free.endValue - paid.endValue;
  assert.ok(gap > 0.9 * paid.totalCost && gap < 1.5 * paid.totalCost, `gap ${gap} vs cost ${paid.totalCost}`);
});

test("with two slots and one candidate, the candidate takes all the cash raised", () => {
  // Two slots, one eligible stock: the equal split is over the one entrant, so AAA gets all of it.
  const res = runBacktest(panelWith({ AAA: { close: flat, score: Array(N).fill(1) } }, flat, N), params(false, 2));
  const stock = res.holdings.find((h) => h.symbol === "AAA");
  assert.ok(stock, "AAA held");
  assert.ok(Math.abs(stock!.weight - 1) < 1e-9, `AAA weight ${stock!.weight}`);
  assert.equal(res.holdings.find((h) => h.symbol === PARK), undefined);
  assert.deepEqual(res.nextAction, { kind: "hold" }); // 23 Mar is not a month-end and nothing is below its EMA
});

test("with no candidate at all, the capital stays in LiquidBees", () => {
  const res = runBacktest(panelWith({ AAA: { close: flat, score: Array(N).fill(null) } }, flat, N), params(false, 2));
  const park = res.holdings.find((h) => h.symbol === PARK);
  assert.ok(park && Math.abs(park.weight - 1) < 1e-9, `park weight ${park?.weight}`);
  assert.equal(res.holdings.find((h) => h.symbol === "AAA"), undefined);
});

test("a trade signalled at a week's close executes at the next week's open", () => {
  // Month-end at 27 Jan: AAA is signalled. It is bought at the open of 3 Feb (week 4), when it opens at 120,
  // not at its close of 100. Then at 17 Feb (week 6) it closes at 50, below its EMA, so it is sold at the open of
  // week 7 (40). Nothing replaces it, so the proceeds stay in LiquidBees.
  const close = [100, 100, 100, 100, 100, 100, 50, 50, 50, 50, 50, 50];
  const open = [100, 100, 100, 100, 120, 120, 120, 40, 40, 40, 40, 40];
  const panel = panelWith(
    { AAA: { close, open, score: [3, 3, 3, 3, 3, 3, null, null, null, null, null, null] } },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 1));
  const buy = res.trades.find((t) => t.symbol === "AAA" && t.side === "BUY")!;
  assert.equal(buy.week, W[4]);
  // Whole shares: 1,00,000 buys 833 shares at 120 (99,960); the 40 left over stays in cash.
  assert.equal(buy.shares, 833);
  assert.ok(Math.abs(buy.value - 833 * 120) < 1e-6, `bought ${buy.value}`);
  const sell = res.trades.find((t) => t.symbol === "AAA" && t.side === "SELL")!;
  assert.equal(sell.week, W[7]);
  assert.ok(Math.abs(sell.value - 833 * 40) < 1e-6, `sold ${sell.value}`);
  // Sale proceeds 33,320 plus the 40 in cash; LiquidBees buys 333 units at 100 (33,300) and 60 stays in cash.
  assert.ok(Math.abs(res.endValue - 33360) < 1e-6, `end ${res.endValue}`);
});

test("at a month-end the best-scored stocks fill the empty slots, and the rest of the capital stays in LiquidBees", () => {
  const panel = panelWith(
    {
      LOW: { close: flat, score: Array(N).fill(0.5) },
      HIGH: { close: flat, score: Array(N).fill(3) },
      MID: { close: flat, score: Array(N).fill(1.5) },
    },
    flat,
    N,
  );
  // End on 27 Jan, a month-end with nothing held: the next action fills both slots with HIGH and MID.
  const early = runBacktest(panel, { ...params(false, 2), end: W[3] });
  assert.deepEqual(early.nextAction, { kind: "trade", exits: [], exitReasons: {}, replacements: [], fills: ["HIGH", "MID"] });
  assert.deepEqual(early.nextPicks.map((p) => [p.symbol, p.role]), [["HIGH", "fill"], ["MID", "fill"]]);
  // By 24 Feb both slots are filled, and nothing is outside the top two, so there is no trade.
  const res = runBacktest(panel, { ...params(false, 2), end: W[7] });
  assert.deepEqual(res.holdings.map((h) => h.symbol).filter((s) => s !== PARK).sort(), ["HIGH", "MID"]);
  assert.deepEqual(res.nextAction, { kind: "hold" });
});

test("a change in the ranking does not trade mid-month, only at the next month-end", () => {
  // Picks = 1. A (score 3) is bought at the 27 Jan month-end (executed 3 Feb). C overtakes A in mid-February
  // (week 5). Nothing is sold mid-month, because A still passes the filters. At the 24 Feb month-end A is outside
  // the top 1, so it is sold and C replaces it (executed 2 Mar, week 8).
  const panel = panelWith(
    {
      AAA: { close: flat, score: Array(N).fill(3) },
      BBB: { close: flat, score: Array(N).fill(2) },
      CCC: { close: flat, score: [1, 1, 1, 1, 1, 5, 5, 5, 5, 5, 5, 5] },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 1));
  const weeksTraded = [...new Set(res.trades.map((t) => t.week))].sort();
  assert.deepEqual(weeksTraded, [W[0], W[4], W[8]]);
  assert.equal(res.trades.filter((t) => t.symbol === "CCC" && t.side === "BUY").length, 1);
  assert.equal(res.trades.find((t) => t.symbol === "CCC" && t.side === "BUY")!.week, W[8]);
});

test("at a month-end a holding whose Sortino falls to the threshold drops out of the holdable list and is sold", () => {
  // Picks = 2. A and B are bought at the 27 Jan month-end (executed 3 Feb). B's Sortino drops to 0 in week 7 (the
  // 24 Feb month-end), which is not above the threshold of 0, so B is sold at week 8. The best candidate not held
  // is C (score 1), and it takes B's 50,000 at week 8.
  const panel = panelWith(
    {
      AAA: { close: flat, score: Array(N).fill(3) },
      BBB: { close: flat, score: [2, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0, 0] },
      CCC: { close: flat, score: Array(N).fill(1) },
      DDD: { close: flat, score: Array(N).fill(0.5) },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 2));
  const w8 = res.trades.filter((t) => t.week === W[8] && t.symbol !== PARK);
  assert.deepEqual(w8.filter((t) => t.side === "SELL").map((t) => t.symbol), ["BBB"]);
  assert.deepEqual(w8.filter((t) => t.side === "BUY").map((t) => t.symbol), ["CCC"]);
  assert.ok(Math.abs(w8.find((t) => t.side === "BUY")!.value - 50000) < 1);
  assert.match(res.positions.find((p) => p.symbol === "BBB")!.exitReason, /Outside top 2 by close \/ 52W low at month-end/);
  // AAA passes the filter throughout, so it is bought once and never sold.
  assert.equal(res.trades.filter((t) => t.symbol === "AAA" && t.side === "BUY").length, 1);
  assert.equal(res.trades.filter((t) => t.symbol === "AAA" && t.side === "SELL").length, 0);
});

test("a month-end with the same top N does not trade, even when a winner's weight drifts", () => {
  // Picks = 2: A and B are the top two throughout. A doubles in week 5, so it drifts to two-thirds of the portfolio.
  const panel = panelWith(
    {
      AAA: { close: [100, 100, 100, 100, 100, 200, 200, 200, 200, 200, 200, 200], score: Array(N).fill(3) },
      BBB: { close: flat, score: Array(N).fill(2) },
      CCC: { close: flat, score: Array(N).fill(1) },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 2));
  assert.deepEqual([...new Set(res.trades.map((t) => t.week))].sort(), [W[0], W[4]]);
  const a = res.holdings.find((h) => h.symbol === "AAA")!;
  assert.ok(a.weight > 0.6, `AAA weight ${a.weight}`);
  assert.deepEqual(res.nextAction, { kind: "hold" });
});

test("a stock that closes below its 10W EMA is sold and replaced by the strongest eligible stock not held", () => {
  // Picks = 2. A is bought at the 27 Jan month-end with B. A falls to 50 in week 6 (17 Feb), below its EMA.
  // Week 6 is not a month-end, so A is replaced at once: the highest-ranked stock not held is C (not D, not B).
  const aaa = [100, 100, 100, 100, 100, 100, 50, 50, 50, 50, 50, 50];
  const aScore: (number | null)[] = [3, 3, 3, 3, 3, 3, null, null, null, null, null, null]; // ineligible once below EMA
  const panel = panelWith(
    {
      AAA: { close: aaa, score: aScore },
      BBB: { close: flat, score: Array(N).fill(2) },
      CCC: { close: flat, score: Array(N).fill(1) },
      DDD: { close: flat, score: Array(N).fill(0.5) },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 2));
  const replaceWeek = res.trades.filter((t) => t.week === W[7]);
  const sold = replaceWeek.filter((t) => t.side === "SELL");
  const bought = replaceWeek.filter((t) => t.side === "BUY" && t.symbol !== PARK);
  assert.deepEqual(sold.map((t) => t.symbol), ["AAA"]);
  assert.ok(Math.abs(sold[0].value - 25000) < 1, `sold ${sold[0].value}`);
  assert.deepEqual(bought.map((t) => t.symbol), ["CCC"]);
  assert.ok(Math.abs(bought[0].value - 25000) < 1, `bought ${bought[0].value}`);
  // BBB was not touched by the replacement.
  assert.equal(res.trades.filter((t) => t.symbol === "BBB" && t.week === W[7]).length, 0);
});

test("an exit with no eligible replacement parks the proceeds in LiquidBees", () => {
  // Picks = 1, only AAA is ever eligible. It is bought at the 27 Jan month-end and falls to 50 in week 6.
  const aaa = [100, 100, 100, 100, 100, 100, 50, 50, 50, 50, 50, 50];
  const panel = panelWith(
    { AAA: { close: aaa, score: [3, 3, 3, 3, 3, 3, null, null, null, null, null, null] } },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 1));
  assert.equal(res.holdings.find((h) => h.symbol === "AAA"), undefined, "AAA is sold");
  const park = res.holdings.find((h) => h.symbol === PARK);
  assert.ok(park && Math.abs(park.weight - 1) < 1e-9, `park weight ${park?.weight}`);
  assert.ok(Math.abs(res.endValue - 50000) < 1, `end ${res.endValue}`);
});

test("with more exits than candidates, the one entrant takes all the cash raised", () => {
  // Picks = 3. A, B and C are bought at the 27 Jan month-end, each 1/3. In week 6 all three fall below their EMA
  // and are sold at week 7, when they close at 50. Only D is free to buy, so D takes all the proceeds (half the
  // capital), and nothing is left in LiquidBees.
  const drop = [100, 100, 100, 100, 100, 100, 50, 50, 50, 50, 50, 50];
  const gone: (number | null)[] = [3, 3, 3, 3, 3, 3, null, null, null, null, null, null];
  const panel = panelWith(
    {
      AAA: { close: drop, score: gone },
      BBB: { close: drop, score: gone.map((s) => (s == null ? null : 2)) },
      CCC: { close: drop, score: gone.map((s) => (s == null ? null : 1.5)) },
      DDD: { close: flat, score: Array(N).fill(1) },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 3));
  const w7 = res.trades.filter((t) => t.week === W[7] && t.symbol !== PARK);
  assert.deepEqual(w7.filter((t) => t.side === "SELL").map((t) => t.symbol).sort(), ["AAA", "BBB", "CCC"]);
  const buys = w7.filter((t) => t.side === "BUY");
  assert.deepEqual(buys.map((t) => t.symbol), ["DDD"]);
  assert.ok(Math.abs(buys[0].value - 50000) < 1, `bought ${buys[0].value}`);
  // Whole shares: D buys 500 at 100 (50,000) and keeps the 50 left over. Nothing is held in LiquidBees.
  assert.equal(buys[0].shares, 500);
  assert.equal(res.holdings.find((h) => h.symbol === PARK), undefined);
  assert.ok(Math.abs(res.endValue - 50050) < 1e-6, `end ${res.endValue}`);
});

test("with two exits and two candidates, the cash raised is split equally between the two entrants", () => {
  // Picks = 3. A, B and C are bought at 1/3 each: 333 shares of 100 each, with 100 left in LiquidBees (1 unit).
  // A and B fall to 50 and are sold at week 7 for 16,650 each. With the LiquidBees unit, 33,400 is raised.
  // D and E are the two free candidates, so each takes 16,700 (167 shares). C is not touched.
  const drop = [100, 100, 100, 100, 100, 100, 50, 50, 50, 50, 50, 50];
  const gone: (number | null)[] = [3, 3, 3, 3, 3, 3, null, null, null, null, null, null];
  const panel = panelWith(
    {
      AAA: { close: drop, score: gone },
      BBB: { close: drop, score: gone.map((s) => (s == null ? null : 2)) },
      CCC: { close: flat, score: Array(N).fill(1.5) },
      DDD: { close: flat, score: Array(N).fill(1) },
      EEE: { close: flat, score: Array(N).fill(0.9) },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 3));
  const d = res.holdings.find((h) => h.symbol === "DDD")!;
  const e = res.holdings.find((h) => h.symbol === "EEE")!;
  assert.equal(d.shares, 167);
  assert.equal(e.shares, 167);
  assert.ok(Math.abs(d.value - 16700) < 1e-6, `DDD ${d.value}`);
  assert.ok(Math.abs(e.value - 16700) < 1e-6, `EEE ${e.value}`);
  // C 33,300 + D 16,700 + E 16,700 = 66,700. The 1,00,000 less the 33,300 loss on A and B.
  assert.ok(Math.abs(res.endValue - 66700) < 1e-6, `end ${res.endValue}`);
});

test("a date range that is too short is rejected", () => {
  const panel = panelWith({ AAA: { close: flat, score: Array(N).fill(1) } }, flat, N);
  assert.throws(() => runBacktest(panel, { ...params(false), start: W[5], end: W[6] }), /longer date range/);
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

test("the position log: entry and exit prices, days held, units, rupee P&L, return % and reasons", () => {
  // Same as the next-open test: bought at the open of 3 Feb (120, week 4), sold at the open of 24 Feb (40, week 7).
  // No costs. 1,00,000 buys 833 whole shares at 120 (99,960 invested); they sell for 33,320, a loss of 66,640 (-66.67%).
  const close = [100, 100, 100, 100, 100, 100, 50, 50, 50, 50, 50, 50];
  const open = [100, 100, 100, 100, 120, 120, 120, 40, 40, 40, 40, 40];
  const panel = panelWith(
    { AAA: { close, open, score: [3, 3, 3, 3, 3, 3, null, null, null, null, null, null] } },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 1));
  assert.equal(res.positions.length, 1);
  const p = res.positions[0];
  assert.equal(p.symbol, "AAA");
  assert.equal(p.status, "closed");
  assert.equal(p.entryWeek, W[4]);
  assert.equal(p.entryPrice, 120);
  assert.equal(p.exitWeek, W[7]);
  assert.equal(p.exitPrice, 40);
  assert.equal(p.daysHeld, 21);
  assert.equal(p.units, 833);
  assert.ok(Math.abs(p.invested - 99960) < 1e-6, `invested ${p.invested}`);
  assert.ok(Math.abs(p.proceeds - 33320) < 1e-6, `proceeds ${p.proceeds}`);
  assert.ok(Math.abs(p.pnl - -66640) < 1e-6, `pnl ${p.pnl}`);
  assert.ok(Math.abs(p.returnPct - (p.pnl / p.invested)) < 1e-12);
  assert.ok(Math.abs(p.returnPct - -66640 / 99960) < 1e-9, `return ${p.returnPct}`);
  assert.equal(p.entryReason, "Fills an empty slot");
  assert.equal(p.exitReason, "Closed below 10W EMA");
});

test("the position log charges buy and sell costs: P&L is proceeds net of sell costs minus cash paid including buy costs", () => {
  const close = [100, 100, 100, 100, 100, 100, 50, 50, 50, 50, 50, 50];
  const open = [100, 100, 100, 100, 120, 120, 120, 40, 40, 40, 40, 40];
  const panel = panelWith(
    { AAA: { close, open, score: [3, 3, 3, 3, 3, 3, null, null, null, null, null, null] } },
    flat,
    N,
  );
  const res = runBacktest(panel, params(true, 1));
  const buy = res.trades.find((t) => t.symbol === "AAA" && t.side === "BUY")!;
  const sell = res.trades.find((t) => t.symbol === "AAA" && t.side === "SELL")!;
  const p = res.positions[0];
  assert.ok(Math.abs(p.invested - (buy.value + buy.cost)) < 1e-6, `invested ${p.invested}`);
  assert.ok(Math.abs(p.proceeds - (sell.value - sell.cost)) < 1e-6, `proceeds ${p.proceeds}`);
  assert.ok(Math.abs(p.pnl - (sell.value - sell.cost - buy.value - buy.cost)) < 1e-6, `pnl ${p.pnl}`);
  assert.ok(p.pnl < 0 && p.pnl > -66666.67, `costs should only add to the loss: ${p.pnl}`);
});

test("the position log names the replacement and the EMA exit, and marks open positions at the end date", () => {
  // Same as the EMA-replacement test (picks = 2): AAA is sold at the open of 24 Feb (week 7) and CCC replaces it.
  // BBB is still held at the end and must appear as open, marked at its close.
  const aaa = [100, 100, 100, 100, 100, 100, 50, 50, 50, 50, 50, 50];
  const aScore: (number | null)[] = [3, 3, 3, 3, 3, 3, null, null, null, null, null, null];
  const panel = panelWith(
    {
      AAA: { close: aaa, score: aScore },
      BBB: { close: flat, score: Array(N).fill(2) },
      CCC: { close: flat, score: Array(N).fill(1) },
      DDD: { close: flat, score: Array(N).fill(0.5) },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, params(false, 2));
  const aPos = res.positions.find((p) => p.symbol === "AAA")!;
  assert.equal(aPos.status, "closed");
  assert.equal(aPos.exitReason, "Closed below 10W EMA");
  assert.equal(aPos.daysHeld, 21);

  const cPos = res.positions.find((p) => p.symbol === "CCC")!;
  assert.equal(cPos.status, "open");
  assert.equal(cPos.entryWeek, W[7]);
  assert.equal(cPos.entryReason, "Replaces AAA");
  assert.equal(cPos.exitWeek, W[N - 1]);
  assert.equal(cPos.daysHeld, 28);
  assert.match(cPos.exitReason, /end date/);

  const bPos = res.positions.find((p) => p.symbol === "BBB")!;
  assert.equal(bPos.status, "open");
  assert.equal(bPos.entryReason, "Fills an empty slot");

  // Open positions are marked at the end-date close, less the sell costs they would incur (costs are off here).
  assert.equal(res.positions.length, 3);
  const cHold = res.holdings.find((h) => h.symbol === "CCC")!;
  assert.ok(Math.abs(cPos.proceeds - cHold.value) < 1e-6, `CCC proceeds ${cPos.proceeds} vs holding ${cHold.value}`);
});

/** A panel with every entry field given directly, for tests of the threshold and ranking rules. */
function rawPanel(
  stocks: Record<string, { close: number[]; sortino: number | null[]; rsi: number | null[]; ratio: number | null[]; eligible?: number[]; reversal: number[] }>,
  lb: number[],
  n: number,
): Panel {
  const full: Panel["stocks"] = {};
  // A reversal week is also a holdable week unless a test says otherwise.
  for (const [sym, s] of Object.entries(stocks)) full[sym] = { eligible: s.reversal, ...s, open: s.close };
  return { index: "test", generatedAt: "", weeks: weeks(n), stocks: full, liquidbees: lb, liquidbeesOpen: lb, benchmarks: { "Nifty 50": lb.slice() } };
}

test("RSI(14): all rises give 100, all falls give 0, equal gains and losses give 50", () => {
  const up = Array.from({ length: 20 }, (_, i) => 100 + i);
  assert.equal(rsiSeries(up)[14], 100);
  assert.equal(rsiSeries(up.slice().reverse())[14], 0);
  // Seven +1 and seven -1 changes: average gain 0.5, average loss 0.5, RSI 50 at the 14th change.
  const zigzag = [100];
  for (let k = 0; k < 14; k++) zigzag.push(zigzag[k] + (k % 2 === 0 ? 1 : -1));
  assert.equal(rsiSeries(zigzag)[14], 50);
  // Before 14 changes there is no RSI.
  assert.equal(rsiSeries(up)[13], null);
});

test("close over the 52-week low: the lowest of the previous 52 weekly lows, not counting this week", () => {
  const closes = Array(60).fill(15);
  const lows = Array(60).fill(10);
  lows[55] = 8; // inside the window for weeks 56-59 only
  const r = low52Ratio(closes, lows);
  assert.equal(r[51], null); // only 51 prior weeks
  assert.ok(Math.abs(r[52]! - 1.5) < 1e-12); // previous 52 lows are all 10
  assert.ok(Math.abs(r[56]! - 15 / 8) < 1e-12); // week 55's low of 8 is now in the window
  assert.ok(Math.abs(r[59]! - 15 / 8) < 1e-12);
});

test("a 52-week low more than 50% below its own week's close is ignored as a data error", () => {
  // Week 3 has a bogus low of 2 against a close of 20 (a demerger or unadjusted split). It must not set the 52-week low.
  const closes: (number | null)[] = Array(60).fill(20);
  const lows: (number | null)[] = Array(60).fill(18);
  lows[3] = 2;
  const r = low52Ratio(closes, lows);
  assert.ok(Math.abs(r[52]! - 20 / 18) < 1e-12, `ratio ${r[52]}`);
  // A genuine 40% drop (low 12 against a close of 20) is kept: only lows more than 50% below count as errors.
  lows[3] = 12;
  assert.ok(Math.abs(low52Ratio(closes, lows)[52]! - 20 / 12) < 1e-12);
});

test("reversal candle: low in the band (-5% to +2% of the 10W EMA), close above the EMA, close in the top 25% of the range", () => {
  // EMA 100. Band: low from 95 to 102.
  assert.equal(reversalFlag(true, 109, 110, 99, 100), 1); // low 99 in band; (109-99)/(110-99)=0.91
  assert.equal(reversalFlag(true, 109, 110, 103, 100), 0); // low 3% above the EMA
  assert.equal(reversalFlag(true, 109, 110, 94, 100), 0); // low 6% below the EMA
  assert.equal(reversalFlag(true, 105, 110, 99, 100), 0); // close range (105-99)/(110-99)=0.55
  assert.equal(reversalFlag(true, 99, 110, 98, 100), 0); // close below the EMA
  assert.equal(reversalFlag(false, 109, 110, 99, 100), 0); // not on the monthly shortlist
  assert.equal(reversalFlag(true, 109, 110, 99, null), null); // no EMA yet
});

test("the Sortino filter is strict: a Sortino equal to the threshold does not qualify", () => {
  const panel = rawPanel(
    {
      AAA: { close: flat, sortino: Array(N).fill(2), rsi: Array(N).fill(60), ratio: Array(N).fill(1.5), reversal: Array(N).fill(1) },
      BBB: { close: flat, sortino: Array(N).fill(2.01), rsi: Array(N).fill(60), ratio: Array(N).fill(1.2), reversal: Array(N).fill(1) },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, { ...params(false, 1), minSortino: 2, minRsi: 50 });
  assert.deepEqual(res.positions.map((p) => p.symbol), ["BBB"]);
});

test("the RSI filter is strict: a stock with RSI at or below the threshold is not bought", () => {
  const panel = rawPanel(
    {
      AAA: { close: flat, sortino: Array(N).fill(3), rsi: Array(N).fill(50), ratio: Array(N).fill(1.5), reversal: Array(N).fill(1) },
      BBB: { close: flat, sortino: Array(N).fill(3), rsi: Array(N).fill(50.5), ratio: Array(N).fill(1.2), reversal: Array(N).fill(1) },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, { ...params(false, 1), minSortino: 2, minRsi: 50 });
  assert.deepEqual(res.positions.map((p) => p.symbol), ["BBB"]);
});

test("candidates are ranked by close over the 52-week low, not by Sortino", () => {
  // AAA has the higher Sortino but the lower ratio, so BBB is bought first.
  const panel = rawPanel(
    {
      AAA: { close: flat, sortino: Array(N).fill(9), rsi: Array(N).fill(60), ratio: Array(N).fill(1.2), reversal: Array(N).fill(1) },
      BBB: { close: flat, sortino: Array(N).fill(3), rsi: Array(N).fill(60), ratio: Array(N).fill(1.8), reversal: Array(N).fill(1) },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, { ...params(false, 1), minSortino: 2, minRsi: 50 });
  assert.deepEqual(res.positions.map((p) => p.symbol), ["BBB"]);
  assert.equal(res.nextAction.kind, "hold");
});

test("a Sortino at or below the threshold at a month-end is an exit, even when the stock is above its EMA", () => {
  // AAA is bought at the first month-end (sortino 3). Its Sortino drops to 1 at the 24 Feb month-end (week 7),
  // below the threshold of 2, so it is sold at week 8 and nothing replaces it.
  const panel = rawPanel(
    {
      AAA: {
        close: flat,
        sortino: [3, 3, 3, 3, 3, 3, 3, 1, 1, 1, 1, 1],
        rsi: Array(N).fill(60),
        ratio: Array(N).fill(1.5),
        reversal: Array(N).fill(1),
      },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, { ...params(false, 1), minSortino: 2, minRsi: 50 });
  const aaa = res.positions.find((p) => p.symbol === "AAA")!;
  assert.equal(aaa.exitWeek, W[8]);
  // Sortino 1 is not above the threshold of 2, so AAA is not holdable and falls outside the top 1.
  assert.match(aaa.exitReason, /Outside top 1 by close \/ 52W low at month-end/);
});

test("a holding without a reversal candle at a month-end is kept while it stays in the top N of the holdable list", () => {
  // AAA shows a reversal candle only in week 3 (the 27 Jan month-end), so it is bought then. It has no reversal
  // candle at the 24 Feb month-end, but it is still the top holdable stock, so it is not sold.
  const panel = rawPanel(
    {
      AAA: {
        close: flat,
        sortino: Array(N).fill(3),
        rsi: Array(N).fill(60),
        ratio: Array(N).fill(1.5),
        eligible: Array(N).fill(1),
        reversal: [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
      },
    },
    flat,
    N,
  );
  const res = runBacktest(panel, { ...params(false, 1), minSortino: 2, minRsi: 50 });
  assert.deepEqual(res.positions.map((p) => [p.symbol, p.status]), [["AAA", "open"]]);
});

test("a panel built before the entry rules changed is rejected with a clear message", () => {
  const old = panelWith({ AAA: { close: flat, score: Array(N).fill(1) } }, flat, N) as unknown as Panel;
  for (const s of Object.values(old.stocks)) delete (s as Record<string, unknown>).reversal;
  assert.throws(() => runBacktest(old, { ...params(false), minSortino: 2, minRsi: 50 }), /built before the entry rules changed/);
});

console.log(`\n${passed} backtest tests passed`);
