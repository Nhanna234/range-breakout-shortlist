// Downloads official NSE constituent lists from niftyindices.com and writes data/universes.json.
// Run locally (needs internet access to niftyindices.com):   npm run fetch-universes
//
// Behaviour:
// - Each index tries its candidate file names in order, with retries.
// - A download that parses to fewer than MIN_SYMBOLS symbols is treated as a failure
//   (guards against an HTML error page or an empty file being saved as a list).
// - A failed index keeps its existing list. The script exits with code 1 if any index failed,
//   so a scheduled run shows up as red instead of silently stale.

import { writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "data", "universes.json");
const BASE = "https://www.niftyindices.com/IndexConstituent/";
const REFERER = "https://www.niftyindices.com/";
const MIN_SYMBOLS = 10;
const ATTEMPTS = 3;

// Candidate file names per index, tried in order. NSE has used more than one pattern
// over the years; the first one that returns a valid list wins.
const SOURCES: Record<string, string[]> = {
  "Nifty 50": ["ind_nifty50list.csv"],
  "Nifty 100": ["ind_nifty100list.csv"],
  "Nifty 200": ["ind_nifty200list.csv"],
  "Nifty 500": ["ind_nifty500list.csv"],
  "Nifty LargeMidcap 250": ["ind_niftylargemidcap250list.csv"],
  "Nifty Midcap 150": ["ind_niftymidcap150list.csv"],
  "Nifty Smallcap 100": ["ind_niftysmallcap100list.csv"],
  "Nifty Smallcap 250": ["ind_niftysmallcap250list.csv"],
  "Nifty Microcap 250": ["ind_niftymicrocap250_list.csv", "ind_niftymicrocap250list.csv"],
  "Nifty Total Market": ["ind_niftytotalmarket_list.csv", "ind_niftytotalmarketlist.csv"],
  "Nifty 1000": ["ind_nifty1000list.csv", "ind_nifty1000_list.csv"],
};

// Splits one CSV line into fields, respecting double-quoted fields (which may contain commas).
export function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      fields.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

// NSE trading symbols: letters, digits, '&' and '-'. Anything else (e.g. a sector name) is rejected.
const SYMBOL_RE = /^[A-Z0-9][A-Z0-9&-]*$/;

// Parses an NSE constituent CSV and returns its unique Symbol values.
// Handles a UTF-8 byte-order mark, CRLF line endings, and quoted fields.
export function parseSymbols(csv: string): string[] {
  const text = csv.replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) throw new Error("empty file");
  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const col = header.indexOf("symbol");
  if (col < 0) throw new Error(`no Symbol column (headers: ${header.join(" | ")})`);
  const out = new Set<string>();
  for (const line of lines.slice(1)) {
    const sym = splitCsvLine(line)[col]?.toUpperCase();
    if (sym && SYMBOL_RE.test(sym)) out.add(sym);
  }
  return [...out];
}

async function download(file: string): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const res = await fetch(BASE + file, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
          Accept: "text/csv,application/csv,*/*",
          Referer: REFERER,
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      lastError = e;
      if (attempt < ATTEMPTS) await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  throw lastError;
}

async function fetchIndex(index: string, files: string[]): Promise<string[]> {
  const errors: string[] = [];
  for (const file of files) {
    try {
      const symbols = parseSymbols(await download(file));
      if (symbols.length < MIN_SYMBOLS) throw new Error(`only ${symbols.length} symbols`);
      return symbols;
    } catch (e) {
      errors.push(`${file}: ${(e as Error).message}`);
    }
  }
  throw new Error(errors.join("; "));
}

async function main() {
  const current = JSON.parse(readFileSync(OUT, "utf8")) as Record<string, unknown>;
  const result: Record<string, unknown> = { ...current };
  const failed: string[] = [];

  for (const [index, files] of Object.entries(SOURCES)) {
    const before = Array.isArray(current[index]) ? (current[index] as unknown[]).length : 0;
    try {
      const symbols = await fetchIndex(index, files);
      result[index] = symbols;
      console.log(`${index}: ${symbols.length} symbols`);
    } catch (e) {
      failed.push(index);
      console.warn(`${index}: FAILED (${(e as Error).message}); keeping existing list (${before})`);
    }
  }

  result._note = `Refreshed ${new Date().toISOString().slice(0, 10)} from niftyindices.com constituent CSVs.`
    + (failed.length ? ` Failed this run: ${failed.join(", ")}.` : "");
  writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
  console.log(`Wrote ${OUT}`);
  if (failed.length) process.exitCode = 1;
}

// Run only when executed directly, so the parser can be imported by tests.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
