// Downloads official NSE constituent lists and writes data/universes.json.
// Run locally (needs internet access to niftyindices.com):   npm run fetch-universes
//
// If a download fails, the existing list for that index is kept and the error is printed.
// The URL file names below follow NSE's IndexConstituent pattern. Check each one once
// against niftyindices.com if a download fails, then fix the name here.

import { writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "data", "universes.json");
const BASE = "https://www.niftyindices.com/IndexConstituent/";

const SOURCES: Record<string, string> = {
  "Nifty 50": "ind_nifty50list.csv",
  "Nifty 100": "ind_nifty100list.csv",
  "Nifty 200": "ind_nifty200list.csv",
  "Nifty 500": "ind_nifty500list.csv",
  "Nifty LargeMidcap 250": "ind_niftylargemidcap250list.csv",
  "Nifty Midcap 150": "ind_niftymidcap150list.csv",
  "Nifty Smallcap 100": "ind_niftysmallcap100list.csv",
  "Nifty Smallcap 250": "ind_niftysmallcap250list.csv",
  "Nifty Microcap 250": "ind_niftymicrocap250_list.csv",
  "Nifty Total Market": "ind_niftytotalmarket_list.csv",
  "Nifty 1000": "ind_nifty1000list.csv",
};

function parseSymbols(csv: string): string[] {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim() !== "");
  const header = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const col = header.indexOf("symbol");
  if (col < 0) throw new Error("no Symbol column");
  const out = new Set<string>();
  for (const line of lines.slice(1)) {
    const sym = line.split(",")[col]?.trim().toUpperCase();
    if (sym) out.add(sym);
  }
  return [...out];
}

async function main() {
  const current = JSON.parse(readFileSync(OUT, "utf8")) as Record<string, unknown>;
  const result: Record<string, unknown> = { ...current };
  result._note = `Refreshed ${new Date().toISOString().slice(0, 10)} from NSE constituent CSVs.`;

  for (const [index, file] of Object.entries(SOURCES)) {
    try {
      const res = await fetch(BASE + file, {
        headers: { "User-Agent": "Mozilla/5.0", Accept: "text/csv,*/*" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const symbols = parseSymbols(await res.text());
      result[index] = symbols;
      console.log(`${index}: ${symbols.length} symbols`);
    } catch (e) {
      console.warn(`${index}: FAILED (${(e as Error).message}); keeping existing list (${Array.isArray(current[index]) ? (current[index] as unknown[]).length : 0})`);
    }
  }

  writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
  console.log(`Wrote ${OUT}`);
}

main();
