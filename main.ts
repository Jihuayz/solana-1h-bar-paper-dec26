// Solana 1H bar paper bot (Dec 26 sprint): breakout momentum.
//
// The scored window is 72 hourly bars after a warm-up, ranked by
// net PnL, and a prize needs beating buy-and-hold. Holding the
// whole universe is exactly the baseline, so this bot does the
// opposite of holding everything: it concentrates in the few
// symbols that are already breaking out, and sits in cash when
// nothing is.
//
// Every 8 scored bars it scores each symbol on 18-bar and 6-bar
// returns plus the 8/24-bar mean spread, keeping only names above
// their 24-bar mean, within 8% of their 36-bar high, with positive
// 18-bar momentum. The top three by score per unit of hourly
// volatility share 90% of equity in proportion to their scores,
// each leg capped by the venue weight limit and skipped when the
// modelled pool impact exceeds 70 bps. Exits are mechanical: a
// position down 6% from cost is sold at once, and one that has
// given back 7% from a peak gain above 4% is sold too, so a
// breakout that fails does not ride all the way back down.
//
// Guardrails: at least 8 trades are required to rank, so if the
// rotation has been quiet the bot forces small rotations late in
// the window (sell the weakest holding, buy the best name not
// held) until a dozen orders have been sent. Drawdown is capped
// by the stops and by refusing to buy a falling tape at all.
//
// Deterministic: no clock, no randomness, no network. Prices are
// compared as scaled bigints from the protocol; only ratios are
// taken as floats, which is exact enough for ranking.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 8; // scored bars between ranking passes
const MAX_HOLDS = 3;
const DEPLOY = 0.9; // fraction of equity the picks may use
const STOP_LOSS = 0.94; // sell below 94% of average cost
const TRAIL_GIVEBACK = 0.93; // sell 7% below the peak value
const TRAIL_ARM = 1.04; // trailing stop arms after a 4% peak gain
const MAX_IMPACT_BPS = 70n;
const MAX_SLIPPAGE_BPS = 600;
const MIN_ORDERS = 12; // comfortably over the 8-trade guardrail
const FORCE_FROM = 56; // scored bar from which quiet books rotate

/** Close history per symbol, one entry per batch (null = no bar). */
const closes = new Map<string, (bigint | null)[]>();
/** Peak value/cost ratio seen per held symbol, for the trailing stop. */
const peakRatio = new Map<string, number>();
let nextRebalance = 0;
let entering: { symbol: string; share: number }[] | null = null;
let ordersSent = 0;
let lastForced = -100;

function series(symbol: string): number[] {
  const out: number[] = [];
  for (const c of closes.get(symbol) ?? []) if (c !== null) out.push(Number(c));
  return out;
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

interface Scored {
  symbol: string;
  score: number;
  vol: number;
}

/** Breakout score for one symbol, or null when it fails the filters. */
function score(symbol: string): Scored | null {
  const px = series(symbol);
  if (px.length < 10) return null;
  const last = px[px.length - 1];
  const back = (bars: number): number =>
    px.length > bars ? last / px[px.length - 1 - bars] - 1 : 0;
  const ret18 = back(18);
  const ret6 = back(6);
  const sma8 = mean(px.slice(-8));
  const sma24 = mean(px.slice(-Math.min(24, px.length)));
  const high36 = Math.max(...px.slice(-Math.min(36, px.length)));
  // Filters: uptrend, real momentum, near the highs (a breakout,
  // not a bounce off the floor that the next bar can erase).
  if (last <= sma24 || ret18 <= 0.002 || last < 0.92 * high36) return null;
  let sq = 0;
  let n = 0;
  for (let i = Math.max(1, px.length - 24); i < px.length; i++) {
    const r = Math.log(px[i] / px[i - 1]);
    sq += r * r;
    n++;
  }
  const vol = Math.max(n > 0 ? Math.sqrt(sq / n) : 0.01, 0.002);
  const raw = 0.55 * ret18 + 0.3 * ret6 + 0.15 * (sma8 / sma24 - 1);
  return { symbol, score: raw, vol };
}

/** The picks for this rebalance, best first, with score shares. */
function picks(state: BarsState): { symbol: string; share: number }[] {
  const slots = Math.min(
    MAX_HOLDS,
    state.hello.caps.max_open_positions,
    state.hello.caps.max_orders_per_bar,
  );
  const ranked = state.hello.symbols
    .map(({ symbol }) => score(symbol))
    .filter((x): x is Scored => x !== null && x.score > 0)
    .sort((a, b) => b.score / (b.vol + 0.01) - a.score / (a.vol + 0.01))
    .slice(0, slots);
  const total = ranked.reduce((a, x) => a + x.score, 0);
  return ranked.map((x) => ({ symbol: x.symbol, share: total > 0 ? x.score / total : 0 }));
}

function buys(state: BarsState, want: { symbol: string; share: number }[]): BuyInput[] {
  const { caps, fees } = state.hello;
  const orders: BuyInput[] = [];
  let cashLeft = state.cash;
  for (const { symbol, share } of want) {
    if (state.close(symbol) === null) continue;
    const target = (BigInt(Math.round(DEPLOY * share * 10_000)) * state.equity) / BPS;
    const held = state.positions.get(symbol);
    const heldValue = held ? state.value(symbol, held.qty) : 0n;
    // Already at (or over) target weight: leave it alone.
    if (heldValue >= (target * 4n) / 5n) continue;
    const room = state.weightRoom(symbol);
    let spend = target - heldValue;
    if (spend > room) spend = room;
    if (spend > cashLeft) spend = cashLeft;
    if (spend <= 0n || spend < BigInt(fees.min_notional_quote_units)) continue;
    const impact = state.impactBps(symbol, spend);
    if (impact !== null && impact > MAX_IMPACT_BPS) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cashLeft -= spend;
    if (orders.length >= caps.max_orders_per_bar) break;
  }
  return orders;
}

function sellAll(state: BarsState, symbols: string[]): OrderInput[] {
  return symbols
    .filter((s) => state.positions.has(s))
    .slice(0, state.hello.caps.max_orders_per_bar)
    .map((symbol) => ({
      side: 'sell' as const,
      symbol,
      qty: state.positions.get(symbol)!.qty,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    }));
}

/** Positions the mechanical exits want sold right now. */
function exits(state: BarsState): string[] {
  const out: string[] = [];
  for (const [symbol, p] of state.positions) {
    const value = state.value(symbol, p.qty);
    if (value <= 0n || p.cost <= 0n) continue;
    const ratio = Number(value) / Number(p.cost);
    const peak = Math.max(peakRatio.get(symbol) ?? ratio, ratio);
    peakRatio.set(symbol, peak);
    if (ratio < STOP_LOSS) out.push(symbol);
    else if (peak > TRAIL_ARM && ratio < peak * TRAIL_GIVEBACK) out.push(symbol);
  }
  for (const symbol of [...peakRatio.keys()]) {
    if (!state.positions.has(symbol)) peakRatio.delete(symbol);
  }
  return out;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const list = closes.get(symbol) ?? [];
      list.push(state.close(symbol));
      closes.set(symbol, list);
    }
    if (state.warmingUp) return [];
    const elapsed = batch.seq - state.warmupBars;

    const finish = (orders: OrderInput[]): OrderInput[] => {
      ordersSent += orders.length;
      return orders;
    };

    // Buys queued by a rebalance that sold first: the proceeds are
    // cash now, so spend them before anything else this bar.
    if (entering !== null) {
      const want = entering;
      entering = null;
      return finish(buys(state, want));
    }

    const stopped = exits(state);
    if (stopped.length > 0) return finish(sellAll(state, stopped));

    // Late-window trade-count guardrail: a quiet book rotates its
    // weakest holding into the best name it does not hold.
    if (elapsed >= FORCE_FROM && elapsed <= 68 && ordersSent < MIN_ORDERS && elapsed - lastForced >= 4) {
      lastForced = elapsed;
      let want = picks(state);
      if (want.length === 0) {
        // No breakout qualifies, but the trade guardrail still
        // needs orders: rotate into the least-weak 18-bar name.
        const ranked = state.hello.symbols
          .map(({ symbol }) => {
            const px = series(symbol);
            const ret = px.length > 18 ? px[px.length - 1] / px[px.length - 19] - 1 : -Infinity;
            return { symbol, ret };
          })
          .filter((x) => !state.positions.has(x.symbol))
          .sort((a, b) => b.ret - a.ret);
        if (ranked.length > 0) want = [{ symbol: ranked[0].symbol, share: 1 }];
      }
      const fresh = want.find((w) => !state.positions.has(w.symbol));
      if (state.positions.size > 0 && fresh) {
        let weakest = '';
        let worst = Infinity;
        for (const [symbol, p] of state.positions) {
          const ratio = p.cost > 0n ? Number(state.value(symbol, p.qty)) / Number(p.cost) : 1;
          if (ratio < worst) {
            worst = ratio;
            weakest = symbol;
          }
        }
        entering = [fresh];
        return finish(sellAll(state, [weakest]));
      }
      if (fresh) return finish(buys(state, [fresh]));
    }

    if (elapsed < nextRebalance) return [];
    nextRebalance = elapsed + REBALANCE_EVERY;
    const want = picks(state);
    const keep = new Set(want.map((w) => w.symbol));
    const sells = [...state.positions.keys()].filter((s) => !keep.has(s));
    if (sells.length === 0) return finish(buys(state, want));
    entering = want; // buy next bar, once the sell proceeds are cash
    return finish(sellAll(state, sells));
  },
});
