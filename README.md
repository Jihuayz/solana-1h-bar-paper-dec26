# Solana 1H bar paper bot (Dec 26): breakout momentum

[![make.fun · u-bryanphan-solana-1h-bar-paper-00ada55c](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/Jihuayz/solana-1h-bar-paper-dec26/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/Jihuayz/solana-1h-bar-paper-dec26/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)

A deterministic long-only paper-trading bot for make.fun's `solana-bars-1h` template (`bars-forward-72h`, ranked by `net_pnl`, must beat buy-and-hold). Every 8 scored bars it concentrates 90% of equity in the top three breakout names — above their 24-bar mean, near their 36-bar high, positive 18-bar momentum — sized by score, capped by weight and pool impact, with a 6% stop and a trailing exit. In a falling tape it holds cash. Paper money only; nothing real is traded. `vendor/makefun-bars.ts` is the kit SDK, copied unchanged; the strategy is `main.ts`.

## Run

Requires Node 22+ (standard library only, no dependencies, no network):

```sh
node main.ts  # speaks the agent-fun/bars-replay/v1 protocol on stdin/stdout
```

## License

MIT — see [LICENSE](LICENSE).
