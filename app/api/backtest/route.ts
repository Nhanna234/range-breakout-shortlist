import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { isIndexName } from "@/lib/universes";
import { slugOf } from "@/lib/shortlist";

export const runtime = "nodejs";

/**
 * GET ?index=Nifty 50 -> the weekly backtest panel for that index (data/backtests/<slug>.json).
 * The simulation itself runs in the browser, so start/end date, capital and costs can change
 * without a new request.
 */
export async function GET(req: NextRequest) {
  const index = req.nextUrl.searchParams.get("index") ?? "Nifty 50";
  if (!isIndexName(index)) {
    return NextResponse.json({ error: `Unknown index: ${index}` }, { status: 400 });
  }
  try {
    const file = path.join(process.cwd(), "data", "backtests", `${slugOf(index)}.json`);
    const panel = JSON.parse(await fs.readFile(file, "utf8"));
    return NextResponse.json(panel);
  } catch {
    return NextResponse.json(
      { error: `No backtest data for ${index} yet. Run the "Backtest data" workflow or "npm run build-backtest".` },
      { status: 404 },
    );
  }
}
