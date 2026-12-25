// Tests for the weekly Setup B signal. Run: node --experimental-strip-types scripts/test-setup-b-weekly.ts
import { evaluateSetupBWeekly, emaFromFirstClose, exitSignalWeekly, SETUP_B_WEEKLY, type Candle } from "../lib/setup-b-weekly";
import assert from "node:assert/strict";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

/**
 * A rising series (2% a week) that peaks at week `peak`, then pulls back 3% for every week up to `signal - 1`,
 * then the signal week closes `weekReturn` above the week before. Lows sit 1% under the close, except the signal
 * week, whose low is set to its own EMA so the low-near-EMA rule is met.
 */
function fixture(peak: number, signal: number, weekReturn = 1.06): Candle[] {
  const closes: number[] = [];
  for (let j = 0; j < signal; j++) {
    if (j <= peak) closes.push(100 * Math.pow(1.02, j));
    else closes.push(0.97 * 100 * Math.pow(1.02, peak));
  }
  closes.push(closes[signal - 1] * weekReturn);
  const E = emaFromFirstClose(closes, SETUP_B_WEEKLY.emaSpan);
  return closes.map((close, j) => {
    const isSignal = j === signal;
    return {
      date: `w${j}`,
      open: close,
      high: close * 1.001,
      low: isSignal ? E[j] : close * 0.99,
      close,
    };
  });
}

test("a clean pullback to the EMA with a reversal week gives a signal", () => {
  // High at week 79, signal at week 82: pullback k = 2 weeks.
  const candles = fixture(79, 82);
  const r = evaluateSetupBWeekly(candles, 82);
  assert.ok(r, "evaluated");
  assert.deepEqual(r!.failed, [], `failed: ${r!.failed.join(",")}`);
  assert.equal(r!.signal, true);
  assert.equal(r!.detail.pullbackWeeks, 2);
});

test("a high 5 weeks back is outside k = 1..4, so no signal", () => {
  const candles = fixture(76, 82);
  const r = evaluateSetupBWeekly(candles, 82);
  assert.ok(r);
  assert.equal(r!.checks.pullback, false);
  assert.equal(r!.signal, false);
  assert.equal(r!.detail.pullbackWeeks, 5);
});

test("if the week before the signal was itself the high (k = 0), there is no signal", () => {
  const candles = fixture(81, 82);
  const r = evaluateSetupBWeekly(candles, 82);
  assert.ok(r);
  assert.equal(r!.checks.pullback, false);
  assert.equal(r!.detail.pullbackWeeks, 0);
});

test("a weekly return just under 5% fails only the weekly-return check", () => {
  const candles = fixture(79, 82, 1.04);
  const r = evaluateSetupBWeekly(candles, 82);
  assert.ok(r);
  assert.deepEqual(r!.failed, ["weekReturn"]);
});

test("the EMA is seeded with the first close and uses 2/(span+1) smoothing", () => {
  const e = emaFromFirstClose([100, 110, 120], 10);
  const a = 2 / 11;
  assert.equal(e[0], 100);
  assert.ok(Math.abs(e[1] - (a * 110 + (1 - a) * 100)) < 1e-12);
});

test("the exit is a weekly close below the 10-week EMA", () => {
  const candles = fixture(79, 82);
  assert.equal(exitSignalWeekly(candles, 82), false); // reversal week closes above its EMA
  const down = candles.map((c, j) => (j === 82 ? { ...c, close: 1 } : c));
  assert.equal(exitSignalWeekly(down, 82), true);
});

test("too little history returns null", () => {
  const candles = fixture(79, 82).slice(0, 40);
  assert.equal(evaluateSetupBWeekly(candles, 39), null);
});

console.log(`\n${passed} weekly Setup B tests passed`);
