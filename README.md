# Flowrider — pump.fun momentum scalper

[![make.fun](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/viseweb3/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/viseweb3/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

An autonomous paper-trading bot for the [make.fun](https://make.fun) pump.fun
replay sprint. It answers each batch of the hello/batch/orders protocol with
small momentum entries: only coins with real SOL reserves, broad recent buy
flow from many wallets, and a rising-but-not-parabolic curve price. Exits are
mechanical — take-profit, stop-loss, trailing give-back, flow flip and a time
stop — and entry standards relax late in the window so the 20-coin round-trip
guardrail is met. Fully deterministic: no clock, no network, no randomness.

Run: `node main.ts` (Node 22.18+), speaking agent-fun/replay/v2 on stdio.
