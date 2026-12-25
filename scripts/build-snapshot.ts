// Pre-computes every index with the default rules and writes data/snapshots/*.json.
// Run by the daily GitHub Action (.github/workflows/daily-snapshot.yml), or locally:
//   npm run build-snapshot
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PARAMS } from "../lib/engine";
import { buildResponse, screenSymbols, slugOf } from "../lib/shortlist";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const universes = JSON.parse(readFileSync(join(root, "data", "universes.json"), "utf8")) as Record<string, unknown>;
const outDir = join(root, "data", "snapshots");
mkdirSync(outDir, { recursive: true });

const indices = Object.entries(universes)
  .filter(([k, v]) => !k.startsWith("_") && Array.isArray(v) && v.length > 0)
  .map(([k, v]) => [k, v as string[]] as const);

async function main() {
  const allSymbols = indices.flatMap(([, s]) => s);
  const unique = [...new Set(allSymbols)];
  console.log(`Screening ${unique.length} unique symbols across ${indices.length} indices`);

  const started = Date.now();
  const results = await screenSymbols(unique, DEFAULT_PARAMS, 8);
  console.log(`Done in ${Math.round((Date.now() - started) / 1000)}s`);

  // Guard: if most downloads failed (Yahoo outage or blocked network), keep the previous snapshot.
  const failed = [...results.values()].filter((r) => r.error).length;
  if (failed > unique.length / 2) {
    throw new Error(`${failed} of ${unique.length} symbols failed; not overwriting snapshots`);
  }

  for (const [index, symbols] of indices) {
    const resp = buildResponse(index, symbols, results, DEFAULT_PARAMS, "snapshot");
    writeFileSync(join(outDir, `${slugOf(index)}.json`), JSON.stringify(resp) + "\n");
    console.log(`${index}: ${resp.onList} on list of ${resp.total} (${resp.failed} failed)`);
  }

  writeFileSync(
    join(outDir, "index.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), indices: indices.map(([k]) => k) }, null, 1) + "\n",
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
