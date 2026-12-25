import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { DEFAULT_PARAMS, type EngineParams } from "@/lib/engine";
import { buildResponse, screenSymbols, slugOf, type IndexResponse } from "@/lib/shortlist";
import { isIndexName, symbolsFor } from "@/lib/universes";

export const runtime = "nodejs";
export const maxDuration = 300;

function intParam(sp: URLSearchParams, key: string, fallback: number, min: number, max: number) {
  const raw = sp.get(key);
  if (raw == null || raw === "") return fallback;
  const v = Number(raw);
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${key} must be an integer ${min}-${max}`);
  return v;
}

/** Pre-computed snapshot written by the daily GitHub Action (scripts/build-snapshot.ts). */
async function readSnapshot(index: string): Promise<IndexResponse | null> {
  try {
    const file = path.join(process.cwd(), "data", "snapshots", `${slugOf(index)}.json`);
    return JSON.parse(await fs.readFile(file, "utf8")) as IndexResponse;
  } catch {
    return null;
  }
}

function sameParams(a: EngineParams, b: EngineParams) {
  return (Object.keys(b) as (keyof EngineParams)[]).every((k) => a[k] === b[k]);
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const index = sp.get("index") ?? "Nifty 50";
  if (!isIndexName(index)) {
    return NextResponse.json({ error: `Unknown index: ${index}` }, { status: 400 });
  }

  let params: EngineParams;
  try {
    params = {
      emaSpan: intParam(sp, "emaSpan", DEFAULT_PARAMS.emaSpan, 2, 60),
      minBaseMonths: intParam(sp, "minBase", DEFAULT_PARAMS.minBaseMonths, 3, 120),
      breakoutWindowMonths: intParam(sp, "breakoutWindow", DEFAULT_PARAMS.breakoutWindowMonths, 1, 60),
      reentryMonths: intParam(sp, "reentry", DEFAULT_PARAMS.reentryMonths, 0, 12),
    };
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }

  // Default settings: serve the daily snapshot if it exists.
  if (sameParams(params, DEFAULT_PARAMS)) {
    const snap = await readSnapshot(index);
    if (snap) return NextResponse.json({ ...snap, source: "snapshot" satisfies "snapshot" });
  }

  // Custom settings, or no snapshot yet: compute live (slow for large indices).
  const symbols = symbolsFor(index);
  if (symbols.length === 0) {
    return NextResponse.json(
      { error: `No symbols loaded for ${index}. Run "npm run fetch-universes".` },
      { status: 404 },
    );
  }
  const results = await screenSymbols(symbols, params);
  return NextResponse.json(buildResponse(index, symbols, results, params, "live"));
}
