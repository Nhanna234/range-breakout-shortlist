// Transaction costs for NSE equity delivery trades, modelled on Zerodha's published charges.
// Rates are fractions of turnover unless stated. Check them against Zerodha's charges page
// before relying on the cost numbers: brokerage and statutory rates change from time to time.

export const COST_RATES = {
  /** Brokerage on delivery is zero at Zerodha. */
  brokerage: 0,
  /** Securities Transaction Tax, charged on both buy and sell. */
  stt: 0.001,
  /** Stamp duty, charged on buys only. */
  stampDutyBuy: 0.00015,
  /** NSE transaction charge. */
  exchange: 0.0000297,
  /** SEBI turnover fee: Rs 10 per crore = 0.0000010. */
  sebi: 0.000001,
  /** GST on brokerage, exchange charges and SEBI fee. */
  gst: 0.18,
  /** Depository (DP) charge per scrip sold, in rupees, before GST. */
  dpChargePerSell: 15.34,
} as const;

/** Cost in rupees of buying `turnover` rupees of a stock or ETF. */
export function buyCost(turnover: number): number {
  if (turnover <= 0) return 0;
  const exchangeAndSebi = turnover * (COST_RATES.exchange + COST_RATES.sebi);
  return (
    turnover * (COST_RATES.stt + COST_RATES.stampDutyBuy) +
    exchangeAndSebi * (1 + COST_RATES.gst) +
    turnover * COST_RATES.brokerage * (1 + COST_RATES.gst)
  );
}

/** Cost in rupees of selling `turnover` rupees of one stock or ETF (DP charge included). */
export function sellCost(turnover: number): number {
  if (turnover <= 0) return 0;
  const exchangeAndSebi = turnover * (COST_RATES.exchange + COST_RATES.sebi);
  return (
    turnover * COST_RATES.stt +
    exchangeAndSebi * (1 + COST_RATES.gst) +
    COST_RATES.dpChargePerSell * (1 + COST_RATES.gst)
  );
}
