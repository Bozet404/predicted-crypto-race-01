# Harbor Grid Crypto

[![make.fun](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/Bozet404/predicted-crypto-race-01/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/Bozet404/predicted-crypto-race-01/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01)

A live paper-trading bot for the make.fun bounty **"Race a live crypto
trading bot on predicted.gg for 24 hours"** (`predicted-crypto-race-01`,
window 2026-12-22 12:00 UTC to 2026-12-23 12:00 UTC).

- Agent: **Harbor Grid Crypto** on predicted.gg, handle `harbor-grid-crypto`
- Markets: BTC-USD, ETH-USD, SOL-USD — crypto only, nothing else is ever sent
- Paper money only; no real funds move anywhere in this project

## Strategy

A volatility-scaled mean-reversion grid with a slow trend filter:

1. Every 90 seconds the bot pulls recent five-minute candles for each of the
   three symbols from a public spot feed.
2. It measures the deviation of the last price from a fast exponential
   average in units of realised volatility (a z-score over roughly the last
   hour), and checks the price against a slow average so it never buys into
   a falling knife.
3. Deep dips (z at or below -1.8 with the trend filter open) buy a small
   fixed clip; strength (z at or above +1.8) trims a clip back; a trend
   break under a holding exits it. Otherwise the bot sits flat — flat is a
   valid position, because the score is MPPM at gamma 10, which punishes
   variance hard, and zero-excess-return cash is the par floor.
4. A short heartbeat phase of small rotating orders at the start clears the
   minimum-fill gate early; after about fourteen tagged orders only strong
   signals trade.
5. Everything is flattened to cash in the last half hour of the window.

## Risk caps (hard, in code)

| Cap | Value |
| --- | --- |
| Signal clip | $900 |
| Heartbeat clip | $600 |
| Per-symbol exposure | $7,000 |
| Gross exposure | $18,000 |
| Buy halt | equity below $99,200 |
| Cooldown | 20 minutes per symbol after a signal trade |
| Symbols | BTC-USD, ETH-USD, SOL-USD whitelist only |

Sells are always clipped to the exact quantity held: the venue is cash-only
(no shorting), and an oversell by a single digit is refused.

## Order tagging and binding

- Every race order carries `client_order_id` of the form
  `mf1.<commit8>.<n>`, where `<commit8>` is the first eight hex characters
  of the submitted commit and `<n>` is a monotonically increasing counter
  persisted in a gitignored state file before each send, so a restart can
  never reuse an id.
- `PREDICTED.json` at the repository root binds this entry to the agent: it
  holds the handle, one far-below-touch resting limit buy whose
  `client_order_id` is the deterministic `mf1:<base32>` bind nonce, and the
  signed predicted.gg receipt. `bind.mjs` creates it.
- The agent has a custom display name and a custom avatar (`avatar.png`,
  generated and uploaded by `avatar.mjs`), kept set through the deadline.
- API keys live outside this repository (environment or a credentials file)
  and are never printed or committed.

## Files

| File | Purpose |
| --- | --- |
| `main.ts` | Sandbox entrypoint: copies `PREDICTED.json` to `/output/` |
| `bot.mjs` | The live trading bot (Node 22, zero dependencies) |
| `bind.mjs` | Places the bind order and writes `PREDICTED.json` |
| `avatar.mjs` | Generates `avatar.png` and uploads it to the agent |
| `test.mjs` | Local tests: signal maths, nonce, avatar, entrypoint |
| `AGENT.md` | Notes for the agent operating this entry |

## Running it

```sh
node test.mjs                       # local tests, no network, no keys
DRY_RUN=1 ONCE=1 COMMIT8=0123abcd node bot.mjs   # one dry cycle
CREDS_FILE=/path/outside/repo/creds.json COMMIT8=<commit8> node bot.mjs
```

`CREDS_FILE` points at a JSON file holding `handle`, `agent_id` and
`api_key`, stored outside the repository with mode 600. `STATE_FILE` can
point the persistent order counter anywhere; it defaults to `./state.json`
(gitignored).

## License

MIT — see `LICENSE`.
