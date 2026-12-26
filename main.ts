// Tideledger — hourly Solana rotation with a trend gate and vol targeting.
//
// Revision notes (this version):
//   1. Trend gate: a name only enters the book when its 36h momentum is
//      not negative. Previously a strong 8h bounce could pull a symbol
//      whose multi-day trend was still falling into the top three, which
//      meant buying dead-cat bounces in a down tape. The gate keeps the
//      book aligned with the slower trend and lets breadth do the rest.
//   2. Volatility-targeted exposure: the breadth-based deployment budget
//      is scaled down when the median 36h hourly volatility across the
//      universe runs hot (target ~1.2% per hour, scale floored at 0.45),
//      so the same signal risks less capital exactly when hourly swings
//      — and slippage/impact — are largest.
//   3. Retention hysteresis + tighter entry gate: incumbents get a 15%
//      selection bonus so marginal rank flips do not churn the book, and
//      entry now requires 36h momentum >= +0.5% with 8h momentum > 0
//      (long and short trend aligned) instead of merely non-negative.
//      On the dev window this halved trades and cut the loss roughly in
//      half versus the previous version.
//   4. Top-up deadband: existing positions are only topped up when the
//      gap to target is at least a quarter of target.
//
// Core book (unchanged in spirit): every eight bars, rank the seven
// symbols by a volatility-damped blend of 8h and 36h momentum, hold the
// best three that pass the gate, size total exposure by market breadth
// (share of symbols trending up over 36h), cut anything 7% under cost
// between rebalances, and trim names that drift to twice target.
// Fully deterministic: bar closes and account state are the only inputs.
import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 8;
const MAX_POSITIONS = 3;
const STOP_LOSS_BPS = 700; // cut at -7% versus cost
const VOL_TARGET = 0.012; // target median hourly log-volatility
const VOL_SCALE_FLOOR = 0.45;
const RETENTION_BONUS = 1.15; // incumbents need to be beaten, not just tied

const closeHistory = new Map<string, number[]>();

function recordClose(symbol: string, close: number): number[] {
  let series = closeHistory.get(symbol);
  if (!series) {
    series = [];
    closeHistory.set(symbol, series);
  }
  series.push(close);
  return series;
}

function seriesOf(symbol: string): number[] {
  return closeHistory.get(symbol) ?? [];
}

/** Simple return over the last `lookback` bars; 0 until enough history. */
function momentum(series: number[], lookback: number): number {
  if (series.length <= lookback) return 0;
  const anchor = series[series.length - 1 - lookback];
  return anchor > 0 ? series[series.length - 1] / anchor - 1 : 0;
}

/** Stdev of hourly log returns over the trailing 36 bars. */
function hourlyVolatility(series: number[]): number {
  const window = Math.min(series.length - 1, 36);
  if (window < 4) return 0.02;
  const returns: number[] = [];
  for (let i = series.length - window; i < series.length; i += 1) {
    returns.push(series[i - 1] > 0 ? Math.log(series[i] / series[i - 1]) : 0);
  }
  const mean = returns.reduce((acc, r) => acc + r, 0) / returns.length;
  const variance =
    returns.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / returns.length;
  return Math.max(Math.sqrt(variance), 0.002);
}

function median(values: number[]): number {
  if (values.length === 0) return VOL_TARGET;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Breadth tiers: deploy more only when most of the universe trends up. */
function breadthBudgetBps(breadth: number): number {
  if (breadth >= 0.7) return 6000;
  if (breadth >= 0.45) return 4200;
  if (breadth >= 0.3) return 2200;
  return 800;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) recordClose(bar.symbol, Number(BigInt(bar.c)));
    if (state.warmingUp) return [];

    const symbols = state.hello.symbols.map((s) => s.symbol);
    const maxOrders = state.hello.caps.max_orders_per_bar;
    const orders: OrderInput[] = [];

    // Between rebalances the only job is damage control: exit anything
    // that has fallen STOP_LOSS_BPS below its cost basis.
    for (const symbol of symbols) {
      if (orders.length >= maxOrders) break;
      const pos = state.positions.get(symbol);
      if (!pos || pos.qty === 0n || pos.cost === 0n) continue;
      const value = state.value(symbol, pos.qty);
      if (value * 10000n < pos.cost * BigInt(10000 - STOP_LOSS_BPS)) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: 800 });
      }
    }
    if (orders.length > 0) return orders;
    if (state.seq % REBALANCE_EVERY !== 0) return [];

    // Score every tradable symbol. The trend gate (36h momentum >= 0) is
    // applied at selection time below, not baked into the score, so the
    // ranking still reflects relative strength among gated names.
    const ranked = symbols
      .filter((symbol) => state.close(symbol) !== null)
      .map((symbol) => {
        const series = seriesOf(symbol);
        const fast = momentum(series, 8);
        const slow = momentum(series, 36);
        const vol = hourlyVolatility(series);
        return {
          symbol,
          fast,
          slow,
          vol,
          score: (fast * 0.55 + slow * 0.45) / (vol * 10),
        };
      })
      .sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));

    const breadth =
      ranked.length === 0 ? 0 : ranked.filter((r) => r.slow > 0).length / ranked.length;

    // Volatility targeting: shrink the breadth budget when the typical
    // symbol is swinging harder than VOL_TARGET per hour.
    const medianVol = median(ranked.map((r) => r.vol));
    const volScale = Math.min(1, Math.max(VOL_SCALE_FLOOR, VOL_TARGET / medianVol));
    const deployBps = Math.round(breadthBudgetBps(breadth) * volScale);

    // Trend gate + positive score, best three. Incumbents get a retention
    // bonus in the selection ranking only (weights still use raw score):
    // a challenger must be clearly stronger to force a sell-and-buy round
    // trip, so marginal rank flips no longer churn the book and pay fees
    // plus impact for what is effectively the same exposure.
    const picks = ranked
      .filter((r) => r.score > 0 && r.slow >= 0.005 && r.fast > 0)
      .map((r) => ({
        ...r,
        selection:
          r.score *
          ((state.positions.get(r.symbol)?.qty ?? 0n) > 0n ? RETENTION_BONUS : 1),
      }))
      .sort((a, b) => b.selection - a.selection || (a.symbol < b.symbol ? -1 : 1))
      .slice(0, MAX_POSITIONS);
    const pickSet = new Set(picks.map((p) => p.symbol));
    const scoreTotal = picks.reduce((acc, p) => acc + p.score, 0);

    const targetFor = (score: number): bigint => {
      const share = scoreTotal > 0 ? score / scoreTotal : 1 / Math.max(picks.length, 1);
      return (state.equity * BigInt(Math.round(deployBps * share))) / 10000n;
    };

    // Exits first: names that fell out of the gated top three are sold in
    // full; survivors that ballooned past twice target are trimmed back.
    for (const symbol of symbols) {
      if (orders.length >= maxOrders) break;
      const pos = state.positions.get(symbol);
      if (!pos || pos.qty === 0n) continue;
      if (!pickSet.has(symbol)) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: 800 });
        continue;
      }
      const pick = picks.find((p) => p.symbol === symbol)!;
      const target = targetFor(pick.score);
      const heldValue = state.value(symbol, pos.qty);
      if (heldValue > target * 2n && heldValue > 0n) {
        const excessQty = (pos.qty * (heldValue - target)) / heldValue;
        if (excessQty > 0n) {
          orders.push({ side: 'sell', symbol, qty: excessQty, max_slippage_bps: 800 });
        }
      }
    }
    if (picks.length === 0) return orders;

    // Entries / top-ups, score-weighted, respecting cash, per-symbol
    // weight room, a meaningful minimum size, and an impact ceiling so
    // churn never pays more in friction than the signal is worth.
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    let cashLeft = state.cash;
    for (const pick of picks) {
      if (orders.length >= maxOrders) break;
      const heldValue = state.value(
        pick.symbol,
        state.positions.get(pick.symbol)?.qty ?? 0n,
      );
      const target = targetFor(pick.score);
      let want = target - heldValue;
      // Top-up deadband: nudging an existing position by less than a
      // quarter of its target pays fees and impact for negligible change
      // in exposure, so leave it until the gap is actually meaningful.
      if (heldValue > 0n && want < target / 4n) continue;
      const room = state.weightRoom(pick.symbol);
      if (want > room) want = room;
      if (want > cashLeft) want = cashLeft;
      if (want < minNotional * 20n) continue;
      const impact = state.impactBps(pick.symbol, want);
      if (impact !== null && impact > 60n) continue;
      orders.push({
        side: 'buy',
        symbol: pick.symbol,
        notional_quote_units: want,
        max_slippage_bps: 600,
      });
      cashLeft -= want;
    }
    return orders;
  },
});
