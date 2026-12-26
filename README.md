# Solana 1H Paper v2

[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9.svg)](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-e74995a9)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/RYO5200/solana-1h-paper-v2/rank.svg)](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-e74995a9)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/RYO5200/solana-1h-paper-v2/reward.svg)](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-e74995a9)

A deterministic paper-trading bot for make.fun's `solana-bars-1h` template
(hourly bars, long only, no real funds). Entry page:
https://make.fun/c/u-bryanphan-solana-1h-bar-paper-e74995a9

## Strategy

Cross-sectional momentum rotation with a market-regime exposure dial:

- Every 2 bars, rank the 7 symbols by blended momentum
  (0.2·3h + 0.4·6h + 0.3·12h + 0.1·24h returns) and hold the top 3,
  rank-weighted with 0.8 decay, each capped at 24% of equity.
- A name must clear a minimum blended-momentum score to be opened;
  held names get one rank of hysteresis to cut churn.
- Total exposure follows the equal-weight index trend: 96% in a confirmed
  uptrend, 48% flat, 12% in a mild downtrend, 0% in a steep one. Backtests
  on the kit's dev window showed sizing down in weak tape is what beats
  buy-and-hold; full-exposure momentum chasing did not.
- A hard 1.5% stop from cost basis is checked every bar.
- Buys are sized only from cash on hand, since sell proceeds cannot fund a
  buy in the same reply and fills land one bar after the decision.

## Layout

- `main.ts` — the strategy (Node 22, erasable TypeScript).
- `vendor/makefun-bars.ts` — the kit's bars-replay protocol shim.

## License

MIT — see `LICENSE`.
