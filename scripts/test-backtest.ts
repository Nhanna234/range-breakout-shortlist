// Tests for the backtest simulation, costs and metrics. Run with: npm test
import assert from "node:assert/strict";
import { runBacktest, computeMetrics, computeEmas, isMonthEnd, PARK, type Panel } from "../lib/backtest";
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

type Series = { close: (number | null)[]; score: (number | null)[]; open?: (number | null)[] };

/** Panel for tests. Opens default to the closes, so prices do not move between a signal and its execution. */
function panelWith(stocks: Record<string, Series>, lb: number[], n: number): Panel {
  const full: Panel["stocks"] = {};
  for (const [sym, s] of Object.entries(stocks)) full[sym] = { close: s.close, score: s.score, open: s.open ?? s.close };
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
const params = (costs: boolean, picks = 1) => ({
  start: W[0],
  end: W[N - 1],
  capital: 100000,
  picks,
  costs,
});
const flat = Array(N).fill(100);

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
  assert.ok(Math.abs(buy.value - 100000) < 1e-6);
  const sell = res.trades.find((t) => t.symbol === "AAA" && t.side === "SELL")!;
  assert.equal(sell.week, W[7]);
  assert.ok(Math.abs(sell.value - (100000 / 120) * 40) < 1e-6, `sold ${sell.value}`);
  // 833.33 shares sold at 40 is 33,333; the rest is LiquidBees at the flat price.
  assert.ok(Math.abs(res.endValue - (100000 / 120) * 40) < 1, `end ${res.endValue}`);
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

test("between month-ends a change in the ranking does not trade until the next month-end", () => {
  // Picks = 1. A ranks first until week 3, then C jumps to the top in mid-February (week 5). No stock closes
  // below its EMA. Trades happen at 27 Jan (buy A, executed 3 Feb) and at 24 Feb (A is out of the top 1, so it is
  // swapped for C, executed 2 Mar). Nothing traded in mid-February.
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
  const toC = res.trades.filter((t) => t.symbol === "CCC" && t.side === "BUY");
  assert.equal(toC.length, 1);
  assert.equal(toC[0].week, W[8]);
});

test("at a month-end a holding outside the top N is swapped for the best unheld stock; the others are not resized", () => {
  // Picks = 2. A and B are the top two until C overtakes B in mid-February. At the 24 Feb month-end (week 7) the
  // ranking is C, A, B, so B is outside the top two and is sold at week 8. C, the best unheld stock, replaces it.
  const panel = panelWith(
    {
      AAA: { close: flat, score: Array(N).fill(3) },
      BBB: { close: flat, score: Array(N).fill(2) },
      CCC: { close: flat, score: [1, 1, 1, 1, 1, 5, 5, 5, 5, 5, 5, 5] },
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
  // AAA was bought once (at the first month-end) and never resized.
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
  assert.equal(res.holdings.find((h) => h.symbol === PARK), undefined);
  assert.ok(Math.abs(res.endValue - 50000) < 1, `end ${res.endValue}`);
});

test("with two exits and two candidates, the cash raised is split equally between the two entrants", () => {
  // Picks = 3. A, B and C are bought at 1/3 each. A and B fall to 50 and are sold at week 7, raising 33,333 in total.
  // D and E are the two free candidates, so each takes 16,667. C is not touched.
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
  assert.ok(Math.abs(d.value - 100000 / 3 / 2) < 1, `DDD ${d.value}`);
  assert.ok(Math.abs(e.value - 100000 / 3 / 2) < 1, `EEE ${e.value}`);
  assert.ok(Math.abs(res.endValue - (100000 / 3 + 100000 / 3 / 2 * 2)) < 1, `end ${res.endValue}`);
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
  // No costs. Invested 1,00,000 buys 833.33 units; they sell for 33,333.33, a loss of 66,666.67 (-66.67%).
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
  assert.ok(Math.abs(p.units - 100000 / 120) < 1e-6, `units ${p.units}`);
  assert.ok(Math.abs(p.invested - 100000) < 1e-6, `invested ${p.invested}`);
  assert.ok(Math.abs(p.proceeds - (100000 / 120) * 40) < 1e-6, `proceeds ${p.proceeds}`);
  assert.ok(Math.abs(p.pnl - ((100000 / 120) * 40 - 100000)) < 1e-6, `pnl ${p.pnl}`);
  assert.ok(Math.abs(p.returnPct - (p.pnl / p.invested)) < 1e-12);
  assert.ok(Math.abs(p.returnPct - -2 / 3) < 1e-6, `return ${p.returnPct}`);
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

console.log(`\n${passed} backtest tests passed`);
