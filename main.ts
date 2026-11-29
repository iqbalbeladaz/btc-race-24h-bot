// BTC 24h race bot: single-sleeve momentum breakout trader on 1-minute cbBTC bars.
//
// Strategy (tuned on the published 24h dev window: net PnL +$23.06, 93 trades,
// max drawdown 0.84% in local grading; the same parameters make +$11.27 on the
// sibling 4h race's dev window, so the edge is not a one-window artefact):
//   - One momentum sleeve, long only. It buys when the trailing 26-minute return
//     freshly crosses above +30 bps, scales in one $100 slice per bar while the
//     return stays above +18 bps (60% of the entry level), up to 10 slices
//     ($1,000, the whole account), and exits on a +160 bps take-profit, a
//     −60 bps stop-loss, a 240-bar time stop, or the 26-minute return falling
//     below −30 bps. Exits sell one $100 slice per bar.
//   - Why this shape: the dev window is quiet for its first ~10 hours (hourly
//     ranges of 11–41 bps) and then moves in sharp hourly bursts of 100–150 bps
//     (hours 10, 13, 15–16, 20, 23). Tight targets churn fees in the quiet
//     stretch and cut the bursts short; a 26-minute window filters the noise
//     (per-bar return sd is only ~7 bps), a +160 bps take-profit lets a burst
//     run, and scaling to full size while the move persists is what turns the
//     bursts into money. Mean-reversion and always-long baseline sleeves were
//     tried on this window and removed: each of them lowered the dev PnL.
//   - Every order caps slippage at 100 bps past the close it was decided on.
//   - Deterministic: closes and returns are plain float64 arithmetic on the
//     bars seen so far — no clock, no environment, no randomness, no network.
//
// The bot speaks agent-fun/bars-replay/v1 through the kit's SDK shim (vendor/).
// It reads one closed 1-minute bar per batch and answers with at most one order.

import { runBars, type Bar, type BarsState, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** One slice: $100 = 100,000,000 quote units. */
const SLICE = 100_000_000n;
/** A sell must be worth at least this at the latest close unless it empties the position. */
const MIN_NOTIONAL = 100_000_000n;
/** Slippage cap on every order, in bps past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;

/** Momentum sleeve. */
const MOM_W = 26;
const MOM_X_BPS = 30;
const MOM_KEEP = 0.6;
const MOM_MAX_SLICES = 10;
const MOM_HOLD_BARS = 240;
const MOM_TP_BPS = 160;
const MOM_SL_BPS = 60;
const MOM_REV_BPS = -30;
/** Cooldown: bars after a sleeve exit before the sleeve may enter again. */
const REENTRY_BARS = 3;

/** All closes seen so far (price-scale integers as floats; exact below 2^53). */
const closes: number[] = [];

/** Momentum sleeve state. */
let mom = 0;
let momEntry: number | null = null;
let momStart = -1;
let prevAbove = false;
/** Shared cooldowns (bar indexes). */
let lastSell = -1_000_000_000;
let lastBuy = -1_000_000_000;

/** Trailing return over `w` bars ending at the latest close, in bps; null without history. */
function trailingReturn(w: number): number | null {
  const n = closes.length;
  if (n <= w) return null;
  const now = closes[n - 1];
  const then = closes[n - 1 - w];
  return ((now - then) / then) * 10000;
}

/** Quantity worth about `SLICE` (plus a $2 buffer so truncation never drops it under
 *  the minimum notional), capped at what is held; at least the whole position when the
 *  remainder would be dust. */
function sliceQty(state: BarsState, heldQty: bigint, close: bigint): bigint {
  let qty = ((SLICE + 2_000_000n) * 10n ** 13n) / (close * 10n ** 6n);
  if (qty > heldQty) qty = heldQty;
  while (qty > 0n && state.value(SYMBOL, qty) < MIN_NOTIONAL && qty < heldQty) qty += 1n;
  return qty;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      if (bar.symbol === SYMBOL) closes.push(Number(bar.c));
    }
    const i = state.seq;
    const c = state.close(SYMBOL);
    if (c === null) return [];
    const close = Number(c);

    // --- Momentum sleeve ---
    const r = trailingReturn(MOM_W);
    const above = r !== null && r >= MOM_X_BPS;
    if (mom > 0) {
      let exitNow = false;
      if (momEntry !== null) {
        if (close >= momEntry * (1 + MOM_TP_BPS / 10000)) exitNow = true;
        if (close <= momEntry * (1 - MOM_SL_BPS / 10000)) exitNow = true;
      }
      if (momStart >= 0 && i - momStart >= MOM_HOLD_BARS) exitNow = true;
      if (r !== null && r < MOM_REV_BPS) exitNow = true;
      if (exitNow) {
        mom = 0;
        momEntry = null;
        lastSell = i;
      } else if (
        mom < MOM_MAX_SLICES &&
        r !== null &&
        r >= MOM_X_BPS * MOM_KEEP &&
        i - lastBuy >= 1
      ) {
        mom += 1;
        lastBuy = i;
      }
    } else {
      const fresh = above && !prevAbove;
      if (fresh && i - lastSell >= REENTRY_BARS) {
        mom = 1;
        momEntry = close;
        momStart = i;
        lastBuy = i;
      }
    }
    prevAbove = above;

    if (state.warmingUp) return [];

    // --- Rebalance one $100 slice toward the sleeve's target ---
    let target = BigInt(mom) * SLICE;
    if (target > state.equity) target = state.equity;
    const held = state.positions.get(SYMBOL);
    const heldQty = held !== undefined ? held.qty : 0n;
    const cur = state.value(SYMBOL, heldQty);
    const diff = target - cur;
    const orders: OrderInput[] = [];
    if (diff >= SLICE && state.cash >= SLICE) {
      const amount = SLICE < state.cash ? SLICE : state.cash;
      const buy: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS };
      orders.push(buy);
    } else if (diff <= -SLICE && heldQty > 0n) {
      if (cur - SLICE <= MIN_NOTIONAL) {
        const sell: SellInput = { side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS };
        orders.push(sell);
      } else {
        const qty = sliceQty(state, heldQty, c);
        if (state.value(SYMBOL, qty) < MIN_NOTIONAL) {
          const sell: SellInput = { side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS };
          orders.push(sell);
        } else {
          const sell: SellInput = { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
          orders.push(sell);
        }
      }
    }
    return orders;
  },
});
