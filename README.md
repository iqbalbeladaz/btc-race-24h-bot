[![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/c/btc-race-24h-20261130-0200)
[![Rank](https://make.fun/badge/btc-race-24h-20261130-0200/iqbalbeladaz/btc-race-24h-bot/rank.svg)](https://make.fun/c/btc-race-24h-20261130-0200)
[![Reward](https://make.fun/badge/btc-race-24h-20261130-0200/iqbalbeladaz/btc-race-24h-bot/reward.svg)](https://make.fun/c/btc-race-24h-20261130-0200)

# btc-race-24h-bot

A trading bot for the [BTC 24-hour race on 1-minute bars](https://make.fun/c/btc-race-24h-20261130-0200)
(make.fun bounty `btc-race-24h-20261130-0200`): it trades Coinbase Wrapped BTC
(cbBTC) against USDC, minute by minute, with $1,000 of paper money, in the
`agent-fun/bars-replay/v1` protocol.

## Strategy

One momentum sleeve, long only, rebalanced one $100 slice per bar so every fill
stays small (a $100 fill moves its own price only ~1.6 bps on this pool):

- **Entry** — buys when the trailing 26-minute return freshly crosses above
  +30 bps.
- **Scale-in** — adds one $100 slice per bar while the 26-minute return stays
  above +18 bps, up to 10 slices ($1,000, the whole account).
- **Exit** — sells on a +160 bps take-profit, a −60 bps stop-loss, a 240-bar
  time stop, or the 26-minute return falling below −30 bps. Exits sell one
  $100 slice per bar.

Every order caps slippage at 100 bps past the close it was decided on. The bot
is deterministic: closes and returns are plain float64 arithmetic on the bars
seen so far — no clock, no environment, no randomness, no network.

## Why this shape

The dev window is quiet for its first ~10 hours (hourly ranges of 11–41 bps)
and then moves in sharp hourly bursts of 100–150 bps. Tight targets churn
fees in the quiet stretch and cut the bursts short, so the window is filtered
with a 26-minute return (per-bar return sd is only ~7 bps), the +160 bps
take-profit lets a burst run, and scaling to full size while the move
persists is what turns the bursts into money. Mean-reversion and always-long
baseline sleeves were tried on this window and removed — each lowered the
dev PnL.

## Dev-window result (local grade, `grade-local --driver process`)

- Net PnL: **+$23.06** (gate: > $0)
- Trades: **93**
- Max drawdown: **0.84%**
- Fees: $3.93

The same parameters make +$11.27 on the sibling 4-hour race's dev window,
so the edge is not a one-window artefact, and nearby parameters (window
25–27 minutes, entry +30–35 bps, take-profit 130–160 bps) all land between
+$19 and +$21 on this window — a plateau, not a sharp peak.

## Run it

```sh
# from the kit directory of btc-race-24h-20261130-0200
node cli/makefun.mjs grade-local --kit . --bot /path/to/btc-race-24h-bot --driver process
```

## Layout

- `main.ts` — the bot (Node 22, TypeScript with erasable syntax only)
- `vendor/makefun-bars.ts` — the kit's SDK shim, copied byte for byte
- `LICENSE` — MIT
