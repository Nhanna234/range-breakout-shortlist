// Run with: npm test
import assert from "node:assert/strict";
import { ema, findConsolidation, evaluateShortlist, DEFAULT_PARAMS, type MonthBar } from "../lib/engine";

function bars(closes: number[]): MonthBar[] {
  return closes.map((c, i) => {
    const y = 2000 + Math.floor(i / 12);
    const m = (i % 12) + 1;
    return { month: `${y}-${String(m).padStart(2, "0")}`, close: c };
  });
}

const rep = (v: number, n: number) => Array.from({ length: n }, () => v);
const ramp = (from: number, to: number, n: number) =>
  Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 1)) / n);

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log("ok -", name);
}

test("EMA seeds with first value and follows alpha = 2/(span+1)", () => {
  const e = ema([10, 20], 1); // alpha = 1 -> EMA equals the input
  assert.deepEqual(e, [10, 20]);
  const e2 = ema([10, 10, 10], 12);
  assert.deepEqual(e2, [10, 10, 10]);
  const a = 2 / 13;
  const got = ema([10, 20], 12)[1];
  assert.ok(Math.abs(got - (a * 20 + (1 - a) * 10)) < 1e-9);
});

test("findConsolidation: pivot is the highest close, base length counted correctly", () => {
  // index 0 = 46 (pivot), 1..12 = 40 (12 months below), index 13 = 50 (breakout)
  const cl = [46, ...rep(40, 12), 50];
  const c = findConsolidation(cl, 13, 12);
  assert.ok(c);
  assert.equal(c!.pivotIdx, 0);
  assert.equal(c!.pivot, 46);
  assert.equal(findConsolidation(cl, 13, 13), null, "12-month base should fail a 13-month minimum");
});

test("findConsolidation: a close above the pivot inside the base breaks the consolidation", () => {
  const cl = [46, 40, 47, ...rep(40, 12), 50];
  // pivot at 0 is broken at index 2 (47 > 46), so p=0 is invalid; p=2 (47) is the earliest valid pivot.
  // Base after p=2 is indices 3..14 = 12 months.
  const c = findConsolidation(cl, 15, 12);
  assert.equal(c?.pivotIdx, 2);
});

test("a 12-month base followed by a breakout gets on the list", () => {
  const cl = [46, ...rep(40, 12), 50, ...ramp(51, 60, 6)];
  const r = evaluateShortlist(bars(cl));
  assert.equal(r.onList, true);
  assert.equal(r.level, 46);
  assert.equal(r.levelMonth, "2000-01");
  assert.equal(r.breakoutMonth, "2001-02");
  assert.equal(r.consolidationMonths, 12);
  assert.ok(r.events.some((e) => e.event.startsWith("ADD")));
});

test("a base shorter than 12 months does not qualify", () => {
  const cl = [46, ...rep(40, 10), 50, ...ramp(51, 60, 6)];
  const r = evaluateShortlist(bars(cl));
  assert.equal(r.onList, false);
});

test("a close below the level drops the stock", () => {
  const cl = [46, ...rep(40, 12), 50, ...ramp(51, 60, 6), 44];
  const r = evaluateShortlist(bars(cl));
  assert.equal(r.onList, false);
  assert.ok(r.events.some((e) => e.event.startsWith("DROP close below level")));
});

test("a close below the 12M EMA (but above the level) exits, and re-adds if it recovers within 3 months", () => {
  // Rise to 100, then fall to 60 (above the level 46, below the EMA), then recover to 120.
  const cl = [46, ...rep(40, 12), 50, ...ramp(51, 100, 20), 60, 120];
  const r = evaluateShortlist(bars(cl));
  const names = r.events.map((e) => e.event.split(" ")[0]);
  assert.ok(names.includes("EXIT"), "should exit");
  assert.ok(names.includes("RE-ADD"), "should re-add");
  assert.equal(r.onList, true);
});

test("no re-entry after the re-entry window has passed", () => {
  const cl = [46, ...rep(40, 12), 50, ...ramp(51, 100, 20), ...rep(60, 6), 120];
  const r = evaluateShortlist(bars(cl), DEFAULT_PARAMS);
  const names = r.events.map((e) => e.event.split(" ")[0]);
  assert.ok(names.includes("EXIT"));
  assert.ok(!names.includes("RE-ADD"), "should not re-add after 3 months");
  assert.equal(r.onList, false);
});

test("too little history returns a non-listed result", () => {
  const r = evaluateShortlist(bars([10, 11, 12]));
  assert.equal(r.onList, false);
  assert.equal(r.bars, 3);
});

console.log(`\n${passed} tests passed`);
