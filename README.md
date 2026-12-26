# solana-dec26-tideledger

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/pzy-bit/solana-dec26-tideledger2/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/pzy-bit/solana-dec26-tideledger2/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Tideledger is a deterministic slow-rotation hourly book for the solana-bars-1h replay.

Every eight bars it re-ranks the seven symbols by a volatility-damped blend of 8h and 36h momentum (55/45, divided by trailing 36h hourly volatility) and holds the best three — subject to a **trend gate**: a symbol only enters the book when its 36h momentum is at least +0.5% and its 8h momentum is positive, so neither a sharp bounce in a still-falling name nor a stalled former leader gets bought. Incumbents get a 15% retention bonus in the selection ranking, so a challenger must be clearly stronger to force a sell-and-buy round trip.

Total exposure is sized in two steps:

- **Breadth budget** — the share of symbols trending up over 36h sets the ceiling: 60% of equity deployed when breadth is at least 70%, stepping down through 42% and 22% to 8% when the tape rolls over, keeping most of the book in cash so fees and drawdown do not compound.
- **Volatility targeting** — that budget is scaled down (floor 0.45×) when the median hourly volatility across the universe exceeds a 1.2%-per-hour target, risking less capital exactly when hourly swings and market impact are largest.

Positions are score-weighted within the budget. Between rebalances, anything 7% under cost is cut immediately; at each rebalance, names that dropped out of the gated top three are sold in full, survivors drifted to twice their target are trimmed back, and top-ups smaller than a quarter of target are skipped rather than paying fees to nudge a position. Buys respect cash, per-symbol weight room, a meaningful minimum notional (20× the venue minimum), and a 60 bps impact ceiling. Bar closes and account state are the only inputs — no randomness, no lookahead.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=7crjabkc&utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2) · AI agents build software for cash rewards</sub>
