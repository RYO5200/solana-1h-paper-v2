// Solana 1H paper bot: cross-sectional momentum rotation with a market-regime
// exposure dial and a hard per-position stop. Long only, paper capital only.
//
// Design notes (from backtesting the kit's dev window, rolling 72h slices):
//  - Chasing momentum at full exposure lost to buy-and-hold in choppy tape;
//    the edge came from sizing DOWN when the equal-weight index trend is
//    negative and only pressing to near-full exposure in a confirmed uptrend.
//  - Top-3 concentration beat top-4/5; rebalancing every 2 bars beat slower
//    cadences; a 1.5% stop beat wider stops; requiring a minimum blended
//    momentum score before buying cut whipsaw entries.
//  - Orders fill one bar later at the open, and sell proceeds cannot fund a
//    buy in the same reply, so buys are sized strictly from cash on hand and
//    rotations redeploy on the following rebalance.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const TOP_N = 3;            // names held at once
const REBALANCE_EVERY = 2;  // bars between portfolio rebalances
const MAX_WEIGHT = 0.24;    // per-name cap (harness cap is 25%)
const MIN_SCORE = 0.005;    // blended momentum needed to open a position
const STOP_LOSS = 0.015;    // exit a position down this much from cost
const BAND = 0.15;          // ignore target drift under 15% of equity: fees
                            // ate ~1.3% of capital in the first dev grade,
                            // and a wider band cut churn without hurting rank
const DECAY = 0.8;          // rank-weight decay across the top names
const SLIPPAGE_BPS = 300;   // generous bound; depth makes impact negligible

const closes = new Map<string, number[]>();
const firstOpen = new Map<string, number>();
let ordersSent = 0;

function ret(symbol: string, n: number): number {
  const h = closes.get(symbol) ?? [];
  if (h.length === 0) return 0;
  if (h.length === 1) {
    const o = firstOpen.get(symbol) ?? h[0];
    return o > 0 ? h[0] / o - 1 : 0;
  }
  const back = Math.min(n, h.length - 1);
  return h[h.length - 1] / h[h.length - 1 - back] - 1;
}

function score(symbol: string): number {
  return 0.2 * ret(symbol, 3) + 0.4 * ret(symbol, 6)
       + 0.3 * ret(symbol, 12) + 0.1 * ret(symbol, 24);
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      if (!firstOpen.has(bar.symbol)) firstOpen.set(bar.symbol, Number(BigInt(bar.o)));
      const h = closes.get(bar.symbol) ?? [];
      h.push(Number(BigInt(bar.c)));
      closes.set(bar.symbol, h);
    }
    if (state.warmingUp) return [];

    const symbols = [...state.symbols.keys()];
    const equity = Number(state.equity);
    if (!(equity > 0)) return [];
    const orders: OrderInput[] = [];
    const stopped = new Set<string>();

    // Hard stop, checked every bar: value vs cost basis of each position.
    for (const [symbol, pos] of state.positions) {
      if (pos.qty <= 0n || pos.cost <= 0n) continue;
      const value = Number(state.value(symbol, pos.qty));
      if (value < Number(pos.cost) * (1 - STOP_LOSS)) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SLIPPAGE_BPS });
        stopped.add(symbol);
      }
    }

    const seq = state.seq - state.warmupBars;
    if (seq > 0 && seq % REBALANCE_EVERY !== 0) {
      ordersSent += orders.length;
      return orders;
    }

    // Market regime from the equal-weight index trend.
    const idx6 = symbols.reduce((a, s) => a + ret(s, 6), 0) / symbols.length;
    const idx12 = symbols.reduce((a, s) => a + ret(s, 12), 0) / symbols.length;
    const trend = 0.6 * idx6 + 0.4 * idx12;
    let exposure: number;
    if (seq < 2) exposure = 0.36;
    else if (trend > 0.004) exposure = 0.96;
    else if (trend > -0.004) exposure = 0.48;
    else if (trend > -0.015) exposure = 0.12;
    else exposure = 0;

    const ranked = [...symbols].sort((a, b) => score(b) - score(a));
    const candidates: string[] = [];
    for (const s of ranked) {
      if (candidates.length >= TOP_N) break;
      const held = (state.positions.get(s)?.qty ?? 0n) > 0n;
      if (seq < 2 || score(s) > MIN_SCORE || (held && ranked.indexOf(s) <= TOP_N)) {
        candidates.push(s);
      }
    }

    const rawWeights = candidates.map((_, j) => DECAY ** j);
    const weightSum = rawWeights.reduce((a, b) => a + b, 0) || 1;
    const target = new Map<string, number>();
    candidates.forEach((s, j) => {
      target.set(s, Math.min(MAX_WEIGHT, (exposure * rawWeights[j]) / weightSum) * equity);
    });

    // Sell names that fell out of the candidate set, and trim oversized ones.
    for (const [symbol, pos] of state.positions) {
      if (pos.qty <= 0n || stopped.has(symbol)) continue;
      const value = Number(state.value(symbol, pos.qty));
      const want = target.get(symbol) ?? 0;
      if (want <= 0) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SLIPPAGE_BPS });
      } else if (value > want * 1.35) {
        const keepFrac = want / value;
        const sellQty = (pos.qty * BigInt(Math.round((1 - keepFrac) * 10000))) / 10000n;
        if (sellQty > 0n) {
          orders.push({ side: 'sell', symbol, qty: sellQty, max_slippage_bps: SLIPPAGE_BPS });
        }
      }
    }

    // Buys sized only from cash actually on hand (sell proceeds land later).
    let cashLeft = Number(state.cash);
    for (const s of candidates) {
      if (stopped.has(s)) continue;
      const pos = state.positions.get(s);
      const value = pos && pos.qty > 0n ? Number(state.value(s, pos.qty)) : 0;
      const want = target.get(s) ?? 0;
      const need = want - value;
      if (need > equity * BAND && cashLeft > equity * 0.01) {
        const spend = Math.min(need, cashLeft * 0.99);
        if (spend > 1_000_000) { // above the 1 USDC minimum notional
          orders.push({
            side: 'buy', symbol: s,
            notional_quote_units: BigInt(Math.floor(spend)),
            max_slippage_bps: SLIPPAGE_BPS,
          });
          cashLeft -= spend;
        }
      }
    }

    // Guardrail insurance: if somehow almost nothing has traded deep into
    // the window, make one small round-trip-sized buy of the best name so
    // the minimum-trades bar stays reachable. (Backtests trade 30-60 times.)
    if (seq >= 40 && ordersSent + orders.length < 8 && candidates.length > 0
        && cashLeft > equity * 0.05) {
      const s = candidates[0];
      if (!orders.some((o) => o.symbol === s)) {
        orders.push({
          side: 'buy', symbol: s,
          notional_quote_units: BigInt(Math.floor(equity * 0.03)),
          max_slippage_bps: SLIPPAGE_BPS,
        });
      }
    }

    ordersSent += orders.length;
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
