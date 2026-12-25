# Consolidation breakout shortlist (monthly)

A Next.js app for Vercel. It screens NSE index members for stocks that:

1. spent at least 12 monthly closes below a level (the highest monthly close of that base),
2. broke above that level within the last 12 months,
3. have not closed back below the level since,
4. and close above their 12-month EMA.

A stock stays on the list until a monthly close below its 12-month EMA. A close below the level drops it at once. If a stock exits and closes back above the 12-month EMA within 3 months, it re-joins. Otherwise it has to meet the full rules again.

## Rules in the code

| Rule | Default | Where to change |
|---|---|---|
| EMA span | 12 months | `DEFAULT_PARAMS.emaSpan` (lib/engine.ts) |
| Minimum consolidation below the level | 12 months | `minBase` query parameter, or `DEFAULT_PARAMS` |
| Breakout window | 12 months | `breakoutWindow` query parameter |
| Re-entry window | 3 months | `reentry` query parameter |
| Level | highest monthly close in the base | `findConsolidation` |
| Price series | Yahoo adjusted closes (splits and bonuses applied), completed months only | lib/yahoo.ts |

The page exposes the query parameters as inputs, so you can change the windows without editing code.

## Index universes

`data/universes.json` holds NSE symbols per index. Nifty 50 and Nifty 100 are filled in. The rest are empty until you run:

```bash
npm run fetch-universes
```

That downloads the official NSE constituent CSVs from niftyindices.com. It needs internet access on your machine. If a download fails, the script keeps the existing list and tells you which index failed. Check the file name against niftyindices.com and fix it in `scripts/fetch-universes.ts`.

Index names in the dropdown: Nifty 50, Nifty 100, Nifty 200, Nifty 500, Nifty LargeMidcap 250, Nifty Midcap 150, Nifty Smallcap 100, Nifty Smallcap 250, Nifty Microcap 250, Nifty Total Market, Nifty 1000. Nifty 500 and Nifty 1000 overlap with the other indices, so the same stock can appear under several names.

## Data source

Prices come from Yahoo Finance's public chart endpoint (`{SYMBOL}.NS`, monthly, full history). It needs no API key. Yahoo does not publish this endpoint as an official API, so it can change or rate-limit without notice. Responses are cached for 12 hours through Next's fetch cache during live calculations. The daily snapshot is the main source for the default settings.

## Run locally

```bash
npm install
npm test          # engine tests (no network needed)
npm run dev       # http://localhost:3000
```

Node 22 or later is required.

## Daily snapshot

A GitHub Action (`.github/workflows/daily-snapshot.yml`) runs at 18:00 IST on weekdays. It screens every index with the default rules and commits the results to `data/snapshots/*.json`. Vercel rebuilds from each commit, and the app serves those files. The default settings therefore load instantly, with no live calls to Yahoo.

- Changing the windows on the page (base, breakout, re-entry) triggers a live calculation, which is slower.
- If more than half the downloads fail, the job stops and keeps the previous snapshot.
- Run it manually from the Actions tab (`workflow_dispatch`), or locally with `npm run build-snapshot`.
- The job needs the default `GITHUB_TOKEN` to be allowed to write. In the repository, go to Settings > Actions > General > Workflow permissions and choose "Read and write permissions".

## Deploy

1. Create a GitHub repository and push this folder to it.
2. In Vercel, click Add New > Project, import the repository, and deploy. Vercel detects Next.js.
3. Each daily snapshot commit triggers a new deployment automatically.

Live calculations (custom windows, or an index with no snapshot yet) can take longer than a Hobby plan's function limit, so the snapshot is what keeps the page fast.

## API

`GET /api/shortlist?index=Nifty%20100&minBase=12&breakoutWindow=12&reentry=3`

Returns one row per symbol with:

- `onList`: whether the stock qualifies now
- `level`, `levelMonth`: the level and the month it was set
- `breakoutMonth`: the first close above the level in the current pattern
- `consolidationMonths`: the length of the base
- `latestClose`, `ema`, `pctAboveEma`
- `events`: the ADD, EXIT, RE-ADD and DROP history over the loaded data

## Known limits

- Yahoo history starts at each stock's listing. A base that began before the data starts is cut short, which can set the level too low. TD Power's 2014–2022 base is one example.
- The current month is excluded because it is incomplete. A breakout in the current month will show up next month.
- Yahoo adjusted closes are used. If Yahoo's adjustment is wrong for a stock, the level can be wrong too.
- The app holds no state between requests. Each request recalculates the list from history.

## Weekly tab

The second tab takes the stocks on the monthly list (for the selected index and settings) and keeps those whose last completed weekly close is above their 10-week EMA. Weekly data comes from Yahoo Finance (5 years, weekly bars). The week still in progress is dropped, so the signal lags by up to a week.

Ranking is by the annualised Sortino ratio over the last 52 weekly returns, with a risk-free rate of 6.5% a year (converted to a weekly rate) as the target return. Downside deviation counts every week in the window, using only the weeks that fall below that target. A stock with no down weeks is shown as 99 (the cap), so the value stays finite in JSON.

Weekly data is fetched live for the monthly list when the tab opens. It is not in the daily snapshot yet.

Every column in both tables can be sorted by clicking its heading. Empty values always sort last.

## Backtest tab

Backtest of the monthly shortlist with a weekly reversal entry, a 10W EMA exit, and a month-end Sortino check. Weights are never rebalanced:

- Entry signal (weekly, at the close): the stock is on the monthly consolidation-breakout shortlist (using only completed months before that week), its close is above its 10-week EMA, its weekly low is between 5% below and 2% above the 10-week EMA, and its close is in the top 25% of the week's range (more than 0.75 of the way from low to high). This is a reversal candle at the EMA.
- Filters: a reversal candle is bought only if the 52-week Sortino (6.5% risk-free) is strictly above the minimum Sortino (default 2, set in Settings) and the weekly RSI(14) is strictly above the minimum RSI (default 50, set in Settings). Sortino is a filter, not a rank.
- Ranking: the candidates that pass every filter are sorted by close divided by the lowest weekly low of the previous 52 weeks (the current week is excluded), highest first. The top N (default 10) are the stocks the portfolio can hold. Lows more than 50% below their own week's close are ignored as data errors (demergers and unadjusted corporate actions in early history).
- Holdable list: the stocks that may be held are on the monthly shortlist, above the 10-week EMA, with a Sortino above the minimum and an RSI above the minimum. A reversal candle is not needed to keep a holding. The list is ranked the same way (close over the 52-week low).
- Weekly exit: a held stock whose weekly close is below its 10-week EMA is sold. The top-ranked candidate not already held replaces it.
- Month-end check: at the last weekly close of each calendar month, a held stock outside the top N of the holdable list is sold. This includes a holding whose Sortino has fallen to the minimum or below. Empty slots are then filled from the top-ranked entry candidates not held.
- Shares: every buy rounds down to whole shares. The rupees left over stay in cash, and the next parking step puts them into LiquidBees.
- Cash distribution: all cash raised in a step (sale proceeds, plus any cash already in LiquidBees) is split equally among the new entrants. There is no per-stock cap, so one candidate can take all the cash. With no candidate, the cash stays in LiquidBees.
- Holdings are not resized, so a winner keeps its larger weight until it is sold.
- Timing: the signal is taken at the weekly close of week t. The trade is made at the opening price of week t+1, the first trading day after the signal. Opens are split-adjusted in the same way as closes. Panels built before opens were stored fall back to the weekly close.
- Costs (on by default), from `lib/costs.ts`: STT 0.1% on buys and sells, stamp duty 0.015% on buys, NSE and SEBI charges, 18% GST on those, Rs 15.34 DP per stock sold. Zero brokerage on delivery. Check the rates against Zerodha's charges page.
- Slippage (default 0.5% per trade, set in Settings; 0 turns it off): a buy fills that much above the week's opening price and a sell that much below it. The position log and trades show the slipped price. Open positions are marked at their close less the slippage a sale would pay. This is an assumption, not a measured cost.
- Benchmarks: Nifty 50 (`^NSEI`) and Nifty 500 (`^CRSLDX`) price indices, bought and held from the start date.
- Position log: one row per round trip, with entry week and price, units, invested cash (including buy costs), exit week and price, days held (calendar days between the Monday of the entry and exit weeks), proceeds net of sell costs, P&L in rupees, return %, and the entry and exit reasons. A position still held at the end date is marked at its end-date close, less the sell costs it would incur, and shown as "Open at end". The Trades sub-tab lists every individual buy and sell with its price, units and reason.

The simulation runs in the browser from a weekly panel per index (`data/backtests/*.json`), so start/end date, capital, stock count and costs can change without rebuilding. Build the panels with `npm run build-backtest` (about 18 requests per stock: 5-year windows for weekly and monthly history, so slow) or the "Backtest data" workflow, which runs weekly and on demand. The 10W EMA for the exit rule is computed in the browser from each stock's weekly closes, so a rule change like this one does not need a rebuild.

Known limits: survivorship bias (today's index constituents are used for past periods, which flatters results); fractional shares; Yahoo history can be incomplete for old or delisted stocks; the first years are spent building the monthly base before any trade.
