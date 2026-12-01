// Unit tests for strategy.ts (SecondDip). Run: node --test test/strategy.test.ts
// No network, no clock, no randomness: every expectation is deterministic.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BotState,
  LAMPORTS_PER_SOL,
  type Batch,
  type Hello,
} from '../vendor/makefun-bot.ts';
import {
  DEFAULT_PARAMS,
  createStrategy,
  dipOf,
  flowStats,
  pickExit,
  tokenPrice,
  type Params,
} from '../strategy.ts';

const SOL = LAMPORTS_PER_SOL;

function makeHello(): Hello {
  return {
    type: 'hello',
    protocol: 'agent-fun/replay/v2',
    seed: '12345',
    universe: {
      program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
      quote: 'SOL',
      mayhem: 'excluded',
      exclude_cashback: true,
      sample: { hash: 'sha256', modulus: 16, residue: 15 },
    },
    capital: { lamports: '10000000000' },
    caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
    latency_slots: 2,
    fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
  };
}

const MINT = 'So11111111111111111111111111111111111111112';
// Virtual reserves: 1e15 raw tokens against 30 SOL -> price 3e-5 SOL per token.
const VT = 1_000_000_000_000_000n;
const VQ = 30_000_000_000n;

function tradeEvent(slot: number, isBuy: boolean, solLamports: bigint, vq: bigint, user = 'buyer11111111111111111111111111111111'): Record<string, unknown> {
  return {
    event: 'TradeEvent',
    mint: MINT,
    slot,
    signature: `sig${slot}`,
    block_time: null,
    chain_seq: slot,
    sol_amount: solLamports.toString(),
    token_amount: '1000000',
    is_buy: isBuy,
    user,
    timestamp: '0',
    virtual_sol_reserves: vq.toString(),
    virtual_token_reserves: VT.toString(),
    real_sol_reserves: (20_000_000_000n).toString(),
    real_token_reserves: (800_000_000_000_000n).toString(),
    fee_recipient: 'fee11111111111111111111111111111111111',
    fee_basis_points: '95',
    fee: '0',
    creator: 'creator1111111111111111111111111111111',
    creator_fee_basis_points: '30',
    creator_fee: '0',
    track_volume: true,
    total_unclaimed_tokens: '0',
    total_claimed_tokens: '0',
    current_sol_volume: '0',
    last_update_timestamp: '0',
    ix_name: 'trade',
    mayhem_mode: false,
    cashback_fee_basis_points: '0',
    cashback: '0',
    buyback_fee_basis_points: '0',
    buyback: '0',
    shareholders: [],
    quote_mint: 'So11111111111111111111111111111111111111112',
    quote_amount: solLamports.toString(),
    virtual_quote_reserves: vq.toString(),
    real_quote_reserves: (30_000_000_000n).toString(),
    holder_rewards_bps: '0',
    holder_rewards: '0',
    creator_fee_unclaimed: '0',
  };
}

function createEvent(slot: number): Record<string, unknown> {
  return {
    event: 'CreateEvent',
    slot,
    signature: 'sigcreate',
    block_time: null,
    chain_seq: 0,
    name: 'Test',
    symbol: 'TEST',
    uri: 'https://example.invalid/t.json',
    mint: MINT,
    bonding_curve: 'curve11111111111111111111111111111111',
    user: 'creator1111111111111111111111111111111',
    creator: 'creator1111111111111111111111111111111',
    timestamp: '0',
    virtual_token_reserves: VT.toString(),
    virtual_sol_reserves: VQ.toString(),
    real_token_reserves: (1_000_000_000_000_000n).toString(),
    token_total_supply: (1_000_000_000_000_000n).toString(),
    token_program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    is_mayhem_mode: false,
    is_cashback_enabled: false,
    quote_mint: 'So11111111111111111111111111111111111111112',
    virtual_quote_reserves: VQ.toString(),
    creator_fee_bps: '0',
    is_holder_reward: false,
    depth: 1,
  };
}

function batch(seq: number, slot: number, events: Record<string, unknown>[], fills: unknown[] = [], account: unknown = { cash_lamports: '10000000000', positions: [] }): Batch {
  return { type: 'batch', seq, slot, events: events as never, marks: [], fills: fills as never, account: account as never };
}

describe('tokenPrice', () => {
  it('divides virtual quote by virtual token reserves', () => {
    assert.equal(tokenPrice(30_000_000_000n, 1_000_000_000_000_000n), 0.00003);
  });
  it('is zero when there are no tokens', () => {
    assert.equal(tokenPrice(10n, 0n), 0);
  });
});

describe('dipOf', () => {
  it('is zero on a flat or rising tape', () => {
    const s = [
      { slot: 1, price: 1 },
      { slot: 2, price: 1.1 },
    ];
    assert.equal(dipOf(s, 2, 100), 0);
  });
  it('measures the drop from the rolling high inside the window', () => {
    const s = [
      { slot: 1, price: 1 },
      { slot: 2, price: 1.2 },
      { slot: 3, price: 1.08 },
    ];
    assert.ok(Math.abs(dipOf(s, 3, 100) - 0.1) < 1e-9);
  });
  it('ignores samples older than the window', () => {
    const s = [
      { slot: 1, price: 2 },
      { slot: 100, price: 1 },
      { slot: 101, price: 1 },
    ];
    assert.equal(dipOf(s, 101, 10), 0);
  });
});

describe('flowStats', () => {
  it('counts buys, distinct buyers and net SOL flow', () => {
    const t = [
      { isBuy: true, sol: 1_000_000_000n, user: 'a' },
      { isBuy: true, sol: 500_000_000n, user: 'b' },
      { isBuy: false, sol: 200_000_000n, user: 'a' },
      { isBuy: true, sol: 300_000_000n, user: 'a' },
    ];
    const f = flowStats(t);
    assert.equal(f.buys, 3);
    assert.equal(f.sells, 1);
    assert.equal(f.buyers, 2);
    assert.equal(f.netSolLamports, 1_600_000_000n);
    assert.equal(f.lastIsBuy, true);
  });
});

describe('pickExit', () => {
  const p: Params = { ...DEFAULT_PARAMS };
  it('takes profit above cost * (1 + takeProfit)', () => {
    assert.equal(pickExit({ cost: 100n, peak: 100n, entrySlot: 0, lastTradeSlot: 0 }, 116n, 10, p), 'takeProfit');
  });
  it('stops out below cost * (1 - stopLoss)', () => {
    assert.equal(pickExit({ cost: 100n, peak: 100n, entrySlot: 0, lastTradeSlot: 0 }, 92n, 10, p), 'stopLoss');
  });
  it('trails from the peak once armed', () => {
    // peak 120 arms the trail (arm +4%); value 96 is below peak * (1 - trail 0.1)
    // and still above the -5% stop-loss line, so only the trailing rule fires.
    assert.equal(pickExit({ cost: 100n, peak: 120n, entrySlot: 0, lastTradeSlot: 0 }, 96n, 10, p), 'trailing');
  });
  it('does not trail before the arm', () => {
    // peak 102 never reached the +4% arm; value 96 is above the -5% stop line.
    assert.equal(pickExit({ cost: 100n, peak: 102n, entrySlot: 0, lastTradeSlot: 0 }, 96n, 10, p), null);
  });
  it('exits on max hold', () => {
    assert.equal(pickExit({ cost: 100n, peak: 100n, entrySlot: 0, lastTradeSlot: 0 }, 100n, p.maxHoldSlots + 1, p), 'maxHold');
  });
  it('exits when the coin goes idle', () => {
    assert.equal(pickExit({ cost: 100n, peak: 100n, entrySlot: 0, lastTradeSlot: 5 }, 100n, 5 + p.idleSlots + 1, p), 'idle');
  });
  it('holds when nothing triggers', () => {
    assert.equal(pickExit({ cost: 100n, peak: 101n, entrySlot: 0, lastTradeSlot: 9 }, 101n, 10, p), null);
  });
});

describe('createStrategy integration', () => {
  it('buys a young curve that dipped with buyer flow, then sells on take-profit', () => {
    const params: Params = {
      ...DEFAULT_PARAMS,
      windowSlots: 48,
      dipMin: 0.08,
      dipMax: 0.5,
      minAgeSlots: 0,
      maxAgeSlots: 600,
      flowTrades: 8,
      minBuys: 6,
      minBuyers: 2,
      minNetFlowSol: 0.05,
      lastMustBeBuy: true,
      minRealSol: 5,
      maxRealSol: 200,
      stakeSol: 0.3,
      buySlipBps: 1000,
      takeProfit: 0.08,
      stopLoss: 0.07,
      trailArm: 0.04,
      trail: 0.1,
      maxHoldSlots: 500,
      idleSlots: 400,
      cooldownSlots: 200,
      maxEntriesPerBatch: 4,
    };
    const state = new BotState(makeHello());
    const bot = createStrategy(params);
    bot.onHello?.(state);

    // Batch 0: create at price 3e-5.
    let b = batch(0, 100, [createEvent(100)]);
    state.applyBatch(b);
    let orders = bot.onBatch(state, b) as unknown[];
    assert.equal(orders.length, 0);

    // Batches 1..3: price runs up 20% (buys), then dips 10% with buyers stepping in.
    const up = 36_000_000_000n; // price 3.6e-5
    const dip = 32_400_000_000n; // price 3.24e-5 = -10% from the 3.6e-5 high
    const users = ['u111111111111111111111111111111111', 'u222222222222222222222222222222222', 'u333333333333333333333333333333333'];
    let seq = 1;
    for (let i = 0; i < 3; i++) {
      b = batch(seq, 101 + i, [tradeEvent(101 + i, true, 200_000_000n, up, users[i % 3])]);
      state.applyBatch(b);
      orders = bot.onBatch(state, b) as unknown[];
      assert.equal(orders.length, 0, `no buy while running up (batch ${seq})`);
      seq++;
    }
    for (let i = 0; i < 3; i++) {
      b = batch(seq, 104 + i, [tradeEvent(104 + i, true, 200_000_000n, dip, users[i % 3])]);
      state.applyBatch(b);
      orders = bot.onBatch(state, b) as unknown[];
      seq++;
      if (i < 2) assert.equal(orders.length, 0, `flow not yet enough (batch ${seq - 1})`);
    }
    // Third dip buy should trigger the entry (3 buys, 3 buyers, +0.6 SOL net flow).
    assert.equal(orders.length, 1);
    assert.equal((orders[0] as { side: string }).side, 'buy');
    assert.equal((orders[0] as { mint: string }).mint, MINT);

    // Simulate the buy filling: 0.3 SOL in at 3.24e-5 -> ~9.26m tokens (ignoring fees for the test).
    const tokens = (300_000_000n * VT) / dip;
    const filled = [
      {
        client_id: 'o1',
        mint: MINT,
        side: 'buy',
        status: 'filled',
        reason: null,
        decided_slot: 106,
        slot: 108,
        quote_lamports: '300000000',
        token_amount: tokens.toString(),
        fee_lamports: '0',
        tx_fee_lamports: '105000',
        fee_fallback: false,
      },
    ];
    b = batch(seq, 108, [], filled, { cash_lamports: '9700000000', positions: [{ mint: MINT, token_amount: tokens.toString(), cost_lamports: '300000000' }] });
    state.applyBatch(b);
    orders = bot.onBatch(state, b) as unknown[];
    assert.equal(orders.length, 0, 'no exit right after the fill');
    seq++;

    // Price rallies 10% above entry: take-profit fires.
    const rally = 35_640_000_000n; // 3.564e-5 = +10% over the 3.24e-5 entry
    b = batch(seq, 110, [tradeEvent(110, true, 100_000_000n, rally, users[0])], [], { cash_lamports: '9700000000', positions: [{ mint: MINT, token_amount: tokens.toString(), cost_lamports: '300000000' }] });
    state.applyBatch(b);
    orders = bot.onBatch(state, b) as unknown[];
    assert.equal(orders.length, 1);
    assert.equal((orders[0] as { side: string }).side, 'sell');
    assert.equal((orders[0] as { mint: string }).mint, MINT);
  });

  it('is deterministic: the same batch stream gives identical orders', () => {
    const runOnce = () => {
      const state = new BotState(makeHello());
      const bot = createStrategy(DEFAULT_PARAMS);
      bot.onHello?.(state);
      const out: unknown[] = [];
      let seq = 0;
      for (const [slot, vq] of [[100, VQ], [101, 36_000_000_000n], [102, 32_400_000_000n]] as [number, bigint][]) {
        const evs = slot === 100 ? [createEvent(slot)] : [tradeEvent(slot, true, 200_000_000n, vq, 'u111111111111111111111111111111111')];
        const bb = batch(seq++, slot, evs);
        state.applyBatch(bb);
        out.push(bot.onBatch(state, bb));
      }
      return JSON.stringify(out);
    };
    assert.equal(runOnce(), runOnce());
  });

  it('never buys a curve that already collapsed past dipMax', () => {
    const params: Params = { ...DEFAULT_PARAMS, dipMax: 0.3 };
    const state = new BotState(makeHello());
    const bot = createStrategy(params);
    bot.onHello?.(state);
    let b = batch(0, 100, [createEvent(100)]);
    state.applyBatch(b);
    bot.onBatch(state, b);
    // Run up then crash 50%.
    const users = ['u111111111111111111111111111111111', 'u222222222222222222222222222222222'];
    let seq = 1;
    for (let i = 0; i < 3; i++) {
      b = batch(seq, 101 + i, [tradeEvent(101 + i, true, 200_000_000n, 36_000_000_000n, users[i % 2])]);
      state.applyBatch(b);
      bot.onBatch(state, b);
      seq++;
    }
    let orders: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      b = batch(seq, 104 + i, [tradeEvent(104 + i, true, 200_000_000n, 18_000_000_000n, users[i % 2])]);
      state.applyBatch(b);
      orders = bot.onBatch(state, b) as unknown[];
      seq++;
    }
    assert.equal(orders.length, 0);
  });
});
