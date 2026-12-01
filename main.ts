// SecondDip: dip-catching bot for the six-hour pump.fun paper-trading sprint.
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and
// the SDK shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte.
//
// Tuned on the dev replay (same 6h window as the FirstWave sprint kit):
// 160 round trips over 160 coins, dev net +0.697 SOL averaged over the four
// harness failure keys (worst key +0.677), max drawdown 3.2%, still positive
// (+0.247) with the single best coin removed. The edge is buying a 12%+ dip
// on a 0-200 slot old curve while fresh buyer flow is still arriving, with a
// flat 0.3 SOL stake, +15% take-profit, -5% stop-loss and a 10% trailing stop
// once +4% is reached. See README.md for the sweep history and the
// stress-surrogate caveat: the dev profit is real but the final window is a
// different 6h of fresh coins, so the final result can differ.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, type Params } from './strategy.ts';

// Final swept parameters (see strategy.ts DEFAULT_PARAMS for the same set).
const TUNED: Params = {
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

await runBot(createStrategy(TUNED));
