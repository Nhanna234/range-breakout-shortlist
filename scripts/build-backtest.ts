// Builds the weekly backtest panel for every index: data/backtests/<slug>.json.
// Downloads full weekly and monthly history from Yahoo Finance for every unique symbol, plus
// LiquidBees and the benchmarks. Slow (roughly 2 requests per stock): run it on demand or from
// the "Backtest data" GitHub Action, not on every page load.
//   npm run build-backtest
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchMonthly, fetchWeeklyFull, nseToYahoo } from "../lib/yahoo";
import { buildPanel, symbolSeries, type SymbolSeries } from "../lib/panel";
import { mapLimit } from "../lib/shortlist";
import { slugOf } from "../lib/shortlist";
import type { WeekBar } from "../lib/weekly";
import type { MonthBar } from "../lib/engine";

/** Throws if the monthly history has gaps: the shortlist needs one bar per month. */
function assertMonthly(bars: MonthBar[]): void {
  const idx = bars.map((b) => {
    const [y, m] = b.month.split("-").map(Number);
    return y * 12 + m;
  });
  const gaps = idx.slice(1).map((v, i) => v - idx[i]).sort((a, b) => a - b);
  const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 1;
  if (median !== 1) {
    const sample = bars.slice(0, 6).map((b) => b.month).join(",");
    throw new Error(`monthly history is not monthly (median gap ${median}; ${bars.length} bars; first: ${sample})`);
  }
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const universes = JSON.parse(readFileSync(join(root, "data", "universes.json"), "utf8")) as Record<string, unknown>;
const outDir = join(root, "data", "backtests");
mkdirSync(outDir, { recursive: true });

const BENCHMARKS: Record<string, string> = {
  "Nifty 50": "^NSEI",
  "Nifty 500": "^CRSLDX",
};
const PARK_SYMBOL = "LIQUIDBEES.NS";

const indices = Object.entries(universes)
  .filter(([k, v]) => !k.startsWith("_") && Array.isArray(v) && v.length > 0)
  .map(([k, v]) => [k, v as string[]] as const);

async function main() {
  const unique = [...new Set(indices.flatMap(([, s]) => s))];
  console.log(`Fetching full history for ${unique.length} unique symbols across ${indices.length} indices`);
  const started = Date.now();

  const results = await mapLimit(unique, 8, async (symbol): Promise<[string, SymbolSeries | null, string | null]> => {
    try {
      const [weekly, monthly] = await Promise.all([
        fetchWeeklyFull(nseToYahoo(symbol)),
        // Same monthly series as the live Monthly tab, so the backtest and the shortlist agree.
        fetchMonthly(symbol),
      ]);
      assertMonthly(monthly);
      return [symbol, symbolSeries(weekly, monthly), null];
    } catch (e) {
      return [symbol, null, (e as Error).message];
    }
  });

  const series = new Map<string, SymbolSeries>();
  let failed = 0;
  const reasons = new Map<string, number>();
  for (const [symbol, s, err] of results) {
    if (err) {
      failed++;
      const key = err.replace(/\b[A-Z0-9&-]+\.NS\b/g, "<sym>").slice(0, 120);
      reasons.set(key, (reasons.get(key) ?? 0) + 1);
    }
    if (s) series.set(symbol, s);
  }
  for (const [reason, n] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  ${n} x ${reason}`);
  console.log(`Done in ${Math.round((Date.now() - started) / 1000)}s: ${series.size} with eligible weeks, ${failed} failed to load`);
  if (failed > unique.length / 2) {
    throw new Error(`${failed} of ${unique.length} symbols failed; not overwriting backtest data`);
  }

  const liquidbees: WeekBar[] = await fetchWeeklyFull(PARK_SYMBOL);
  const benchmarks: Record<string, WeekBar[]> = {};
  for (const [name, ySym] of Object.entries(BENCHMARKS)) {
    benchmarks[name] = await fetchWeeklyFull(ySym);
  }

  const generatedAt = new Date().toISOString();
  for (const [index, symbols] of indices) {
    const panel = buildPanel(index, symbols, series, liquidbees, benchmarks, generatedAt);
    writeFileSync(join(outDir, `${slugOf(index)}.json`), JSON.stringify(panel) + "\n");
    console.log(`${index}: ${Object.keys(panel.stocks).length} stocks, ${panel.weeks.length} weeks`);
  }
  writeFileSync(
    join(outDir, "index.json"),
    JSON.stringify({ generatedAt, indices: indices.map(([k]) => k) }, null, 1) + "\n",
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
