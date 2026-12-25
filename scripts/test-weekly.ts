// Tests for the weekly checks (10W EMA and 52W Sortino). Run with: npm test
import assert from "node:assert/strict";
import { weeklyMetrics, sortinoRatio, SORTINO_CAP, type WeekBar } from "../lib/weekly";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

function bars(closes: number[]): WeekBar[] {
  return closes.map((close, i) => ({ week: `w${i}`, close }));
}

/** Builds closes from weekly returns, starting at 100. */
function closesFromReturns(returns: number[]): number[] {
  const out = [100];
  for (const r of returns) out.push(out[out.length - 1] * (1 + r));
  return out;
}

test("rising series: latest close is above the 10W EMA", () => {
  const closes = Array.from({ length: 30 }, (_, i) => 100 + i);
  const m = weeklyMetrics(bars(closes));
  assert.equal(m.aboveEma, true);
  assert.equal(m.latestClose, 129);
  assert.ok(m.ema10! < 129);
  assert.equal(m.weeks, 30);
});

test("falling series: latest close is below the 10W EMA", () => {
  const closes = Array.from({ length: 30 }, (_, i) => 200 - i);
  const m = weeklyMetrics(bars(closes));
  assert.equal(m.aboveEma, false);
  assert.ok(m.pctAboveEma! < 0);
});

test("latest week is reported from the last bar", () => {
  const m = weeklyMetrics([{ week: "2026-12-07", close: 10 }, { week: "2026-12-14", close: 11 }]);
  assert.equal(m.latestWeek, "2026-12-14");
});

test("no bars gives empty metrics", () => {
  const m = weeklyMetrics([]);
  assert.equal(m.weeks, 0);
  assert.equal(m.aboveEma, false);
  assert.equal(m.sortino, null);
});

test("Sortino is null with fewer than 53 closes", () => {
  assert.equal(sortinoRatio(closesFromReturns(Array(51).fill(0.01))), null);
});

test("Sortino with no down weeks is capped", () => {
  const closes = closesFromReturns(Array(52).fill(0.01));
  assert.equal(sortinoRatio(closes), SORTINO_CAP);
});

test("Sortino matches a hand calculation (alternating +2% / -1%)", () => {
  // Mean weekly return 0.5%. Downside deviation = sqrt(26 * 0.01^2 / 52).
  // Annualised: (0.005 * 52) / (dd * sqrt(52)) = 0.26 / (0.0070711 * 7.2111) ≈ 5.099
  const returns = Array.from({ length: 52 }, (_, i) => (i % 2 === 0 ? 0.02 : -0.01));
  const s = sortinoRatio(closesFromReturns(returns))!;
  assert.ok(Math.abs(s - 5.099) < 0.01, `got ${s}`);
});

test("Sortino uses only the last 52 weeks", () => {
  // A long bad history followed by 52 good weeks should look like the good weeks alone.
  const bad = Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? -0.05 : 0.01));
  const good = Array.from({ length: 52 }, (_, i) => (i % 2 === 0 ? 0.02 : -0.01));
  const s = sortinoRatio(closesFromReturns([...bad, ...good]))!;
  const alone = sortinoRatio(closesFromReturns(good))!;
  assert.ok(Math.abs(s - alone) < 1e-9);
});

console.log(`\n${passed} weekly tests passed`);
