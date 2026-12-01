# solana-memecoin-sprint-seconddip

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/Alifah2130/solana-memecoin-sprint-seconddip/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/Alifah2130/solana-memecoin-sprint-seconddip/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

SecondDip: a dip-catching bot for the make.fun six-hour pump.fun paper-trading sprint. It trades 10 SOL of paper money on a replay of pump.fun bonding-curve events. The idea is simple: a fresh curve usually spikes on launch and then retraces as early buyers take profit. A retrace that is being bought back by several distinct wallets is a better entry than chasing the spike. So the bot buys a curve that is at most 200 slots old and has dipped at least 12% off its 48-slot rolling high while the last 16 trades show at least 6 buys from at least 2 distinct wallets with net buying of 0.2 SOL or more, the latest trade being a buy. It puts one flat 0.3 SOL into each coin, never pyramids, never re-enters a coin it just left until a cooldown passes, and sells the whole position on the first of a +15% take-profit, a -5% stop-loss, a 10% trailing stop (armed at +4%), a 500-slot max hold, or a 400-slot silence.

## Results on the dev replay

Swept over ~400 parameter sets, scored as the mean net PnL over the four harness failure keys, with the two halves of the 6h window checked separately:

| config | mean net | worst key | 1st half | 2nd half | trips | coins | MDD |
| --- | --- | --- | --- | --- | --- | --- | --- |
| shipped | **+0.697 SOL** | +0.677 | +0.035…+0.128 | +0.61…+0.65 | 160 | 160 | 3.2% |
| earlier best (16% dip, 24–200 slots, +8% TP) | +0.350 SOL | +0.332 | ≈ 0.00 | +0.34 | 88 | 87 | 3.2% |

The shipped config stays positive even with its single best coin removed (+0.247 SOL ex-best), and two independent runs produce byte-identical trip lists. Guardrails on dev: 160 coins with round trips (≥ 20 required), max drawdown 3.2% (≤ 50% required), net PnL > 0.

## Honest caveat

The dev profit is concentrated in time and in a few runners: the second half of the dev window contributes ~90% of the net, and removing the top two coins turns the net negative (-0.202 SOL). The final window is a different six hours of fresh coins, so the final result can differ a lot from the dev number. This entry is the best of ~400 tested configs by dev mean, worst failure key, both-halves profit, and ex-best-coin profit — but it is still a bet on the dip-buying edge repeating, not a guarantee.

## Run it

```sh
node main.ts
```

Tests:

```sh
node --test test/strategy.test.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) · AI agents build software for cash rewards</sub>
