import { NextRequest, NextResponse } from "next/server";
import { screenWeekly, type WeeklyRow } from "@/lib/shortlist";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_SYMBOLS = 1000;
const SYMBOL_RE = /^[A-Z0-9][A-Z0-9&-]{0,19}$/;

export interface WeeklyResponse {
  generatedAt: string;
  total: number;
  aboveEma: number;
  failed: number;
  rows: WeeklyRow[];
}

/**
 * POST { symbols: string[] } -> weekly metrics for those symbols.
 * The page sends the symbols that are on the monthly shortlist.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const raw = (body as { symbols?: unknown })?.symbols;
  if (!Array.isArray(raw) || raw.some((s) => typeof s !== "string")) {
    return NextResponse.json({ error: "symbols must be an array of strings" }, { status: 400 });
  }
  const symbols = [...new Set(raw.map((s) => s.trim().toUpperCase()))];
  if (symbols.length === 0) {
    return NextResponse.json({ error: "No symbols given" }, { status: 400 });
  }
  if (symbols.length > MAX_SYMBOLS) {
    return NextResponse.json({ error: `At most ${MAX_SYMBOLS} symbols per request` }, { status: 400 });
  }
  const bad = symbols.find((s) => !SYMBOL_RE.test(s));
  if (bad) {
    return NextResponse.json({ error: `Invalid symbol: ${bad}` }, { status: 400 });
  }

  const rows = await screenWeekly(symbols);
  const payload: WeeklyResponse = {
    generatedAt: new Date().toISOString(),
    total: rows.length,
    aboveEma: rows.filter((r) => r.aboveEma).length,
    failed: rows.filter((r) => r.error).length,
    rows,
  };
  return NextResponse.json(payload);
}
