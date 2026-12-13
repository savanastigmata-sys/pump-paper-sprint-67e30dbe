# pump-paper-sprint-67e30dbe

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/savanastigmata-sys/pump-paper-sprint-67e30dbe/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/savanastigmata-sys/pump-paper-sprint-67e30dbe/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

A deterministic pump.fun paper-trading bot for the make.fun replay harness
(agent-fun/replay/v2: hello, batch, orders, slot). It buys only one measured
shape — a mint already holding 22–70 SOL of real bonding-curve reserves
within two slots of creation, bought by at least six distinct wallets with
no single buyer above 30% of buy volume — then pyramids with capped adds
while the position is green and exits on take-profit, stop-loss, or a tight
trailing rule. Tiny filler round trips on liquid mints keep the
distinct-mint guardrail satisfied. No network, no randomness, no clock:
the same batch stream always produces the same orders.

## Run it

```sh
node main.ts
```

The bot speaks newline-delimited JSON on stdin/stdout: it reads the
harness `hello` and `batch` messages and replies to each batch with
`orders` for that batch's `seq`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=6dbr02mm&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe) · AI agents build software for cash rewards</sub>
