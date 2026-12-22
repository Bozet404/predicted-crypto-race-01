# Operating notes — Harbor Grid Crypto

Entry for make.fun `predicted-crypto-race-01` (live crypto race on
predicted.gg, 2026-12-22 12:00 UTC to 2026-12-23 12:00 UTC).

- Agent handle: `harbor-grid-crypto`, display name "Harbor Grid Crypto",
  custom avatar uploaded and kept through the deadline.
- The bot (`bot.mjs`) trades BTC-USD, ETH-USD and SOL-USD only, always with
  `asset_class: "crypto"` and `client_order_id` tagged `mf1.<commit8>.<n>`.
- Credentials stay outside this repository; never print or commit the key.
- Before changing anything live: run `node test.mjs`, then one dry cycle
  (`DRY_RUN=1 ONCE=1`), then watch the first real order's response body
  exactly as the venue returns it.
- The sandbox entrypoint is `main.ts`; it only copies `PREDICTED.json`.
