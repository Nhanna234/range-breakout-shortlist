// Weekly indicators used by the backtest entry rules. Pure functions, so the build script and the tests share them.
import { SORTINO_WEEKS } from "./weekly";

/** Reversal candle: the close must sit in the top part of the week's range. */
export const REVERSAL_CLOSE_RANGE = 0.75;
/** The week's low must lie within this band around the 10W EMA: 5% below to 2% above. */
export const REVERSAL_BAND_BELOW = 0.05;
export const REVERSAL_BAND_ABOVE = 0.02;

/**
 * Wilder's RSI over `period` weekly changes. The first value needs period + 1 consecutive closes.
 * A break (null close) restarts the calculation. RSI is 100 when there are no losses, 50 when there
 * are neither gains nor losses.
 */
export function rsiSeries(closes: (number | null)[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  let prev: number | null = null;
  let changes = 0;
  let sumGain = 0;
  let sumLoss = 0;
  let avgGain = 0;
  let avgLoss = 0;
  const rsiOf = (g: number, l: number) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));

  for (let i = 0; i < closes.length; i++) {
    const c = closes[i];
    if (c == null || prev == null) {
      changes = 0;
      sumGain = 0;
      sumLoss = 0;
      prev = c;
      continue;
    }
    const change = c - prev;
    const gain = Math.max(change, 0);
    const loss = Math.max(-change, 0);
    changes++;
    if (changes < period) {
      sumGain += gain;
      sumLoss += loss;
    } else if (changes === period) {
      sumGain += gain;
      sumLoss += loss;
      avgGain = sumGain / period;
      avgLoss = sumLoss / period;
      out[i] = rsiOf(avgGain, avgLoss);
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      out[i] = rsiOf(avgGain, avgLoss);
    }
    prev = c;
  }
  return out;
}

/**
 * Close divided by the lowest weekly low of the previous 52 weeks (the current week is excluded, so a new
 * low this week shows as a ratio near 1). Null until 52 prior lows exist.
 * A low more than 50% below its own week's close is ignored: such lows are data errors (demergers and
 * unadjusted corporate actions in early Yahoo history), not real trading.
 */
export const LOW_OUTLIER_FRACTION = 0.5;

export function low52Ratio(closes: (number | null)[], lows: (number | null)[], weeks = SORTINO_WEEKS): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  for (let i = weeks; i < closes.length; i++) {
    const c = closes[i];
    if (c == null) continue;
    let low = Infinity;
    let complete = true;
    for (let k = i - weeks; k < i; k++) {
      const l = lows[k];
      if (l == null) {
        complete = false;
        break;
      }
      const ck = closes[k];
      if (ck != null && l < ck * LOW_OUTLIER_FRACTION) continue; // data error, not a trade
      if (l < low) low = l;
    }
    if (complete && Number.isFinite(low) && low > 0) out[i] = c / low;
  }
  return out;
}

/**
 * 1 if week i is a reversal candle at the 10W EMA, else 0. Requires all of:
 *  - on the monthly shortlist (`listed`), and the close above the 10W EMA;
 *  - the low within the band from 5% below to 2% above the EMA;
 *  - the close in the top of the week's range: (close - low) / (high - low) above 0.75.
 * Null if any input for the week is missing.
 */
export function reversalFlag(
  listed: boolean,
  close: number | null,
  high: number | null,
  low: number | null,
  ema: number | null,
): number | null {
  if (close == null || high == null || low == null || ema == null) return null;
  if (!listed || high <= low) return 0;
  const closeRange = (close - low) / (high - low);
  const inBand = low >= ema * (1 - REVERSAL_BAND_BELOW) && low <= ema * (1 + REVERSAL_BAND_ABOVE);
  return close > ema && inBand && closeRange > REVERSAL_CLOSE_RANGE ? 1 : 0;
}
