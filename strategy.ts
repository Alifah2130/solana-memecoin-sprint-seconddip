// SecondDip: dip-catching on young pump.fun bonding curves.
//
// Idea: most fresh curves spike on launch, then retrace as early buyers take
// profit. A retrace that is being bought back by several distinct wallets is
// a better entry than chasing the spike itself. This bot watches every young
// curve, enters when the price has dipped a set share off its recent high
// while fresh buyer flow is still arriving, sizes one flat stake per coin,
// and exits whole on take-profit, stop-loss, a trailing stop once armed, a
// max hold, or when the coin goes quiet. It never pyramids and never
// re-enters a coin it just left until a cooldown passes.
//
// Everything is a pure function of the batches the harness sends: no clock,
// no environment, no randomness, iteration only over insertion-ordered maps,
// so the two graded executions produce byte-identical action logs.

import {
  LAMPORTS_PER_SOL,
  type Batch,
  type Bot,
  type BotState,
  type Fill,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;

export interface Params {
  /** Lookback in slots for the rolling high the dip is measured from. */
  windowSlots: number;
  /** Enter when the price is at least this far below the rolling high. */
  dipMin: number;
  /** ...and not further than this (a collapse, not a dip). */
  dipMax: number;
  /** Youngest age in slots since CreateEvent at which a coin may be bought. */
  minAgeSlots: number;
  /** Oldest age in slots at which a first buy may still be decided. */
  maxAgeSlots: number;
  /** Tape length in trades for the flow filter. */
  flowTrades: number;
  /** Of the last `flowTrades` trades at least this many must be buys. */
  minBuys: number;
  /** ...from at least this many distinct buying wallets. */
  minBuyers: number;
  /** Net SOL bought over the tape must be at least this (may be small). */
  minNetFlowSol: number;
  /** The most recent trade must be a buy (the dip is being bought). */
  lastMustBeBuy: boolean;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** SOL to put into one position in total. */
  stakeSol: number;
  /** Slippage allowed on buys in bps; sells always go out wide open. */
  buySlipBps: number;
  /** Sell when the position's net value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Sell when the position's net value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Once armed, sell when value falls this share below its peak. */
  trail: number;
  /** Sell after holding this many slots regardless. */
  maxHoldSlots: number;
  /** Sell when the coin has not traded for this many slots. */
  idleSlots: number;
  /** After an exit, ignore the coin for this many slots. */
  cooldownSlots: number;
  /** Most new entries decided in one batch. */
  maxEntriesPerBatch: number;
}

export const DEFAULT_PARAMS: Params = {
  windowSlots: 48,
  dipMin: 0.12,
  dipMax: 0.5,
  minAgeSlots: 0,
  maxAgeSlots: 200,
  flowTrades: 16,
  minBuys: 6,
  minBuyers: 2,
  minNetFlowSol: 0.2,
  lastMustBeBuy: true,
  minRealSol: 5,
  maxRealSol: 200,
  stakeSol: 0.3,
  buySlipBps: 1000,
  takeProfit: 0.15,
  stopLoss: 0.05,
  trailArm: 0.04,
  trail: 0.1,
  maxHoldSlots: 500,
  idleSlots: 400,
  cooldownSlots: 200,
  maxEntriesPerBatch: 4,
};

/** SOL per raw token from virtual reserves. */
export function tokenPrice(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

export interface PriceSample {
  slot: number;
  price: number;
}

/** Fraction the latest price sits below the rolling high inside the window. */
export function dipOf(samples: PriceSample[], nowSlot: number, window: number): number {
  let high = 0;
  let now = 0;
  for (const s of samples) {
    if (s.slot <= nowSlot - window) continue;
    if (s.price > high) high = s.price;
    now = s.price; // samples arrive in slot order: the last one is the latest price
  }
  if (high <= 0 || now <= 0 || now >= high) return 0;
  return (high - now) / high;
}

export interface TradeNote {
  isBuy: boolean;
  sol: bigint;
  user: string;
}

export interface FlowStats {
  buys: number;
  sells: number;
  buyers: number;
  netSolLamports: bigint;
  lastIsBuy: boolean;
}

export function flowStats(trades: TradeNote[]): FlowStats {
  let buys = 0;
  let sells = 0;
  let net = 0n;
  const buyers = new Set<string>();
  for (const t of trades) {
    if (t.isBuy) {
      buys++;
      net += t.sol;
      buyers.add(t.user);
    } else {
      sells++;
      net -= t.sol;
    }
  }
  return { buys, sells, buyers: buyers.size, netSolLamports: net, lastIsBuy: trades.length > 0 && trades[trades.length - 1]!.isBuy };
}

export interface OpenRecord {
  cost: bigint;
  peak: bigint;
  entrySlot: number;
  lastTradeSlot: number;
}

export type ExitReason = 'takeProfit' | 'stopLoss' | 'trailing' | 'maxHold' | 'idle';

const bpsOf = (frac: number): bigint => BigInt(Math.round(frac * 10_000));

/** Pure exit decision on a position's current net value (lamports). */
export function pickExit(pos: OpenRecord, netValue: bigint, slot: number, p: Params): ExitReason | null {
  const cost = pos.cost;
  if (cost <= 0n) return null;
  if (netValue * 10_000n >= cost * (10_000n + bpsOf(p.takeProfit))) return 'takeProfit';
  if (netValue * 10_000n <= cost * (10_000n - bpsOf(p.stopLoss))) return 'stopLoss';
  if (pos.peak * 10_000n >= cost * (10_000n + bpsOf(p.trailArm)) && netValue * 10_000n <= pos.peak * (10_000n - bpsOf(p.trail))) {
    return 'trailing';
  }
  if (slot - pos.entrySlot >= p.maxHoldSlots) return 'maxHold';
  if (slot - pos.lastTradeSlot >= p.idleSlots) return 'idle';
  return null;
}

interface MintNote {
  createdSlot: number;
  samples: PriceSample[];
  tape: TradeNote[];
  lastTradeSlot: number;
  cooldownUntil: number;
}

export function createStrategy(raw: Partial<Params> = {}): Bot {
  const p: Params = { ...DEFAULT_PARAMS, ...raw };
  const stake = BigInt(Math.round(p.stakeSol * 1e9));
  const minNetFlow = BigInt(Math.round(p.minNetFlowSol * 1e9));
  const minReal = BigInt(Math.round(p.minRealSol * 1e9));
  const maxReal = BigInt(Math.round(p.maxRealSol * 1e9));
  const notes = new Map<Pubkey, MintNote>();
  const open = new Map<Pubkey, OpenRecord>();

  const curveFeeBps = 125; // protocol 95 + creator 30 fallback; decision-time estimate only.

  function netValueOf(state: BotState, mint: Pubkey, tokens: bigint): bigint {
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0n;
    const price = tokenPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (price <= 0) return 0n;
    const gross = BigInt(Math.floor(Number(tokens) * price));
    if (gross <= 0n) return 0n;
    const afterFees = (gross * BigInt(10_000 - curveFeeBps)) / 10_000n;
    const net = afterFees - state.txFeeLamports();
    return net > 0n ? net : 0n;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const txFee = state.txFeeLamports();

      // 1. Fold fills: open records on buy fills, close them on sell fills.
      for (const f of batch.fills as Fill[]) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') {
          open.set(f.mint, {
            cost: BigInt(f.quote_lamports),
            peak: BigInt(f.quote_lamports),
            entrySlot: f.slot,
            lastTradeSlot: f.slot,
          });
        } else {
          open.delete(f.mint);
          const note = notes.get(f.mint);
          if (note !== undefined) note.cooldownUntil = slot + p.cooldownSlots;
        }
      }
      // Drop open records the account no longer holds (harness closes).
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint)) open.delete(mint);
      }

      // 2. Update watched curves from this batch's events.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const price = tokenPrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          notes.set(e.mint, {
            createdSlot: e.slot,
            samples: [{ slot: e.slot, price }],
            tape: [],
            lastTradeSlot: e.slot,
            cooldownUntil: -1,
          });
        } else if (e.event === 'TradeEvent') {
          const note = notes.get(e.mint);
          if (note === undefined) continue;
          const price = tokenPrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          note.samples.push({ slot: e.slot, price });
          note.tape.push({ isBuy: e.is_buy, sol: BigInt(e.sol_amount), user: e.user });
          if (note.tape.length > p.flowTrades) note.tape.splice(0, note.tape.length - p.flowTrades);
          note.lastTradeSlot = e.slot;
          const rec = open.get(e.mint);
          if (rec !== undefined) rec.lastTradeSlot = e.slot;
        }
      }
      // Prune old samples and dead watchlist entries (bounded, insertion order).
      const keepAfter = slot - p.windowSlots;
      for (const [mint, note] of notes) {
        while (note.samples.length > 0 && note.samples[0]!.slot <= keepAfter) note.samples.shift();
        if (
          !open.has(mint) &&
          note.lastTradeSlot < slot - (p.maxAgeSlots + p.windowSlots + 1000) &&
          slot >= note.cooldownUntil
        ) {
          notes.delete(mint);
        }
      }
      if (notes.size > 3000) {
        for (const [mint, note] of notes) {
          if (notes.size <= 3000) break;
          if (!open.has(mint) && note.lastTradeSlot < slot - 1000) notes.delete(mint);
        }
      }

      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;

      // 3. Exits first: whole-position sells, wide-open slippage so they land.
      for (const [mint, holding] of state.positions) {
        if (orders.length >= maxOrders) break;
        const rec = open.get(mint);
        if (rec === undefined) continue;
        const value = netValueOf(state, mint, holding.token_amount);
        if (value > rec.peak) rec.peak = value;
        const reason = pickExit(rec, value, slot, p);
        if (reason === null) continue;
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
      }

      // 4. Entries: young dipped curves with buyer flow, in first-seen order.
      let entries = 0;
      let free = state.freeCashLamports();
      for (const [mint, note] of notes) {
        if (orders.length >= maxOrders || entries >= p.maxEntriesPerBatch) break;
        if (open.has(mint) || state.positions.has(mint)) continue;
        if (slot < note.cooldownUntil) continue;
        const age = slot - note.createdSlot;
        if (age < p.minAgeSlots || age > p.maxAgeSlots) continue;
        if (note.tape.length === 0) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < minReal || curve.real_quote_reserves > maxReal) continue;
        const dip = dipOf(note.samples, slot, p.windowSlots);
        if (dip < p.dipMin || dip > p.dipMax) continue;
        const flow = flowStats(note.tape);
        if (flow.buys < p.minBuys) continue;
        if (flow.buyers < p.minBuyers) continue;
        if (flow.netSolLamports < minNetFlow) continue;
        if (p.lastMustBeBuy && !flow.lastIsBuy) continue;
        if (state.committedPositionCount() >= state.hello.caps.max_open_positions) break;
        const cap = state.maxBuyLamports(mint);
        if (cap < SOL / 100n) continue; // need at least 0.01 SOL of room
        const amount = stake < cap ? stake : cap;
        if (free < amount + txFee) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        free -= amount + txFee;
        entries++;
      }
      return orders;
    },
  };
}
