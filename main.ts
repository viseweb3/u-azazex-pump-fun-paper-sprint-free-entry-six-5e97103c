// Momentum scalper for the pump.fun paper replay (agent-fun/replay/v2).
//
// The hello message fixes the universe and caps; each batch carries that
// slot's events, marks and fills, and we answer with orders for that slot.
// Fees (~1.25% a side plus a fixed tx fee) mean a trade must move several
// percent just to break even, so this bot only joins coins that already
// show strong, broad buy flow, sizes small against the 1%-of-reserve cap,
// and leaves quickly: take-profit, stop-loss, a trailing give-back rule
// and a time stop. The guardrail needs a round trip of at least 0.01 SOL
// on 20 distinct coins, so entry standards relax as the window ages if
// the round-trip count is behind pace. Everything is deterministic: no
// clock, no environment, no Math.random.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

interface Track {
  prices: number[]; // recent curve prices, oldest first
  buySol: number; // buy volume in the recent window (SOL)
  sellSol: number;
  buyers: Set<string>;
  lastTradeSlot: number;
  trades: number;
  peakPrice: number;
}

interface Held {
  entrySlot: number;
  entryPrice: number;
  peakPrice: number;
  sizeSol: number;
  sold: boolean;
}

const tracks = new Map<string, Track>();
const held = new Map<string, Held>();
const finished = new Set<string>(); // mints with a completed round trip
const attempted = new Set<string>();
let firstSlot = -1;
let ordersSent = 0;

function priceOf(vQuote: bigint, vToken: bigint): number {
  if (vToken === 0n) return 0;
  return Number(vQuote) / Number(vToken);
}

function trackFor(mint: string): Track {
  let t = tracks.get(mint);
  if (!t) {
    t = { prices: [], buySol: 0, sellSol: 0, buyers: new Set(), lastTradeSlot: -1, trades: 0, peakPrice: 0 };
    tracks.set(mint, t);
  }
  return t;
}

// Fold this batch's events into per-coin flow stats. Flow decays so only
// the last few minutes of trading drive decisions.
function ingest(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event !== 'TradeEvent') continue;
    const t = trackFor(e.mint);
    const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
    if (p > 0) {
      t.prices.push(p);
      if (t.prices.length > 40) t.prices.shift();
      if (p > t.peakPrice) t.peakPrice = p;
    }
    const sol = Number(BigInt(e.quote_amount)) / SOL;
    t.buySol *= 0.92;
    t.sellSol *= 0.92;
    if (e.is_buy) {
      t.buySol += sol;
      t.buyers.add(e.user);
    } else {
      t.sellSol += sol;
    }
    t.lastTradeSlot = e.slot;
    t.trades += 1;
  }
  for (const f of batch.fills) {
    if (f.status !== 'filled') {
      // A refused buy never opened a position: forget the planned entry so
      // the coin can be reconsidered while its flow is still strong.
      if (f.side === 'buy') {
        held.delete(f.mint);
        attempted.delete(f.mint);
      }
      continue;
    }
    if (f.side === 'sell') {
      finished.add(f.mint);
      held.delete(f.mint);
    }
  }
}

function momentum(t: Track): number {
  const n = t.prices.length;
  if (n < 6) return 0;
  const now = t.prices[n - 1];
  const then = t.prices[Math.max(0, n - 12)];
  return then > 0 ? now / then - 1 : 0;
}

function decide(state: BotState, batch: Batch): OrderInput[] {
  if (firstSlot < 0) firstSlot = batch.slot;
  ingest(batch);
  const orders: OrderInput[] = [];
  const elapsed = batch.slot - firstSlot;
  // Six hours is roughly 54k slots; pace the 20-coin guardrail against it.
  const paceNeeded = Math.min(24, Math.floor((elapsed / 54000) * 30));
  const behind = finished.size + held.size < paceNeeded;
  const late = elapsed > 46000;

  // ---- exits first -----------------------------------------------------
  for (const [mint, pos] of state.positions) {
    const h = held.get(mint);
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    const p = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (p <= 0) continue;
    if (h) {
      if (p > h.peakPrice) h.peakPrice = p;
      const gain = h.entryPrice > 0 ? p / h.entryPrice - 1 : 0;
      const fromPeak = h.peakPrice > 0 ? p / h.peakPrice - 1 : 0;
      const age = batch.slot - h.entrySlot;
      const t = tracks.get(mint);
      const flowFlip = t !== undefined && t.sellSol > t.buySol * 1.4 && gain > -0.02;
      const exit =
        gain >= 0.22 ||
        gain <= -0.09 ||
        (gain >= 0.07 && fromPeak <= -0.05) ||
        age > 1800 ||
        flowFlip ||
        late;
      if (!exit || h.sold) continue;
      h.sold = true;
    }
    orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 800 });
    ordersSent += 1;
    if (orders.length >= 12) return orders;
  }

  // ---- entries ---------------------------------------------------------
  if (late) return orders;
  const slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
  if (slotsFree <= 0) return orders;
  const cash = Number(state.freeCashLamports()) / SOL;
  if (cash < 0.2) return orders;

  interface Cand { mint: string; score: number; size: number }
  const cands: Cand[] = [];
  for (const curve of state.curves.values()) {
    if (curve.complete || state.positions.has(curve.mint)) continue;
    if (attempted.has(curve.mint) && !behind) continue;
    const realSol = Number(curve.real_quote_reserves) / SOL;
    if (realSol < (behind ? 1.5 : 3)) continue;
    if (batch.slot - curve.reserves_slot > 60) continue; // stale curve
    const t = tracks.get(curve.mint);
    if (!t || t.trades < 8) continue;
    if (batch.slot - t.lastTradeSlot > 45) continue; // flow went quiet
    const mom = momentum(t);
    const flow = t.buySol + t.sellSol;
    const buyShare = flow > 0 ? t.buySol / flow : 0;
    const minMom = behind ? 0.04 : 0.08;
    const minShare = behind ? 0.62 : 0.7;
    if (mom < minMom || mom > 0.9) continue; // rising, not already parabolic
    if (buyShare < minShare) continue;
    if (t.buyers.size < (behind ? 4 : 6)) continue; // broad, not one wallet
    const p = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (p <= 0 || (t.peakPrice > 0 && p < t.peakPrice * 0.82)) continue; // off the highs = dumping
    const cap = Number(state.maxBuyLamports(curve.mint)) / SOL;
    const size = Math.min(cap * 0.9, behind ? 0.12 : 0.3, cash * 0.25);
    if (size < 0.05) continue; // round trip must clear 0.01 SOL easily
    const score = mom * buyShare * Math.min(1, realSol / 20) * Math.min(1, t.buyers.size / 12);
    cands.push({ mint: curve.mint, score, size });
  }
  cands.sort((a, b) => b.score - a.score);
  for (const c of cands.slice(0, Math.min(slotsFree, 3))) {
    const curve = state.curves.get(c.mint);
    if (!curve) continue;
    attempted.add(c.mint);
    held.set(c.mint, {
      entrySlot: batch.slot,
      entryPrice: priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves),
      peakPrice: priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves),
      sizeSol: c.size,
      sold: false,
    });
    orders.push({
      side: 'buy',
      mint: c.mint,
      quote_lamports: BigInt(Math.floor(c.size * SOL)),
      max_slippage_bps: 600,
    });
    ordersSent += 1;
    if (orders.length >= 12) break;
  }
  return orders;
}

await runBot({
  onBatch(state, batch) {
    return decide(state, batch);
  },
  onDone() {
    console.error(`orders sent: ${ordersSent}, round trips: ${finished.size}`);
  },
});
