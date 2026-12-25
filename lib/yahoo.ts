// Monthly price history from Yahoo Finance's public chart endpoint (no API key).
import type { MonthBar } from "./engine";

const UA = "Mozilla/5.0 (compatible; range-shortlist/1.0)";

export function nseToYahoo(symbol: string): string {
  return `${symbol.trim().toUpperCase()}.NS`;
}

/** Month key "YYYY-MM" in Asia/Kolkata for a unix timestamp in seconds. */
function monthKeyIST(tsSeconds: number): string {
  const d = new Date(tsSeconds * 1000 + 5.5 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Fetch full monthly history. Uses adjusted closes (splits and bonuses applied)
 * when Yahoo supplies them, and falls back to raw closes otherwise.
 * The month that is still in progress is dropped, so only completed months are used.
 */
export async function fetchMonthly(
  symbol: string,
  opts: { revalidateSeconds?: number } = {},
): Promise<MonthBar[]> {
  const ySym = nseToYahoo(symbol);
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}` +
    `?interval=1mo&range=max&includeAdjustedClose=true`;
  const init = {
    headers: { "User-Agent": UA, Accept: "application/json" },
    // Next's data cache option; ignored by plain Node (the snapshot script).
    next: { revalidate: opts.revalidateSeconds ?? 60 * 60 * 12 },
  } as RequestInit;
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status} for ${ySym}`);
  const json = (await res.json()) as any;
  const result = json?.chart?.result?.[0];
  if (!result || !result.timestamp) {
    const msg = json?.chart?.error?.description ?? "no data";
    throw new Error(`Yahoo: ${msg} for ${ySym}`);
  }
  const ts: number[] = result.timestamp;
  const quote = result.indicators?.quote?.[0]?.close ?? [];
  const adj = result.indicators?.adjclose?.[0]?.adjclose ?? quote;
  const currentMonth = monthKeyIST(Math.floor(Date.now() / 1000));

  const bars: MonthBar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const c = adj[i] ?? quote[i];
    if (c == null || !Number.isFinite(c)) continue;
    const m = monthKeyIST(ts[i]);
    if (m === currentMonth) continue; // incomplete month
    bars.push({ month: m, close: c });
  }
  return bars;
}
