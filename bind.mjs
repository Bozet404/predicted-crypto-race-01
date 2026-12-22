// Bind-by-receipt: place one far-below-touch resting limit buy whose
// client_order_id is the deterministic nonce for this competition, this
// make.fun account and this predicted.gg agent, then write PREDICTED.json
// ({ handle, order, receipt }) at the repository root.
//
//   nonce = "mf1:" + first 40 chars of lowercase unpadded RFC 4648
//           base32(sha256("makefun predicted bind v1\n" + slug + "\n" +
//                          makefun_account_id + "\n" + agent_id))
//
// The resting order sits far below the market so it never fills; it exists
// only so the signed receipt can prove which agent this entry races with.
// The API key is read from CREDS_FILE (outside the repo) and never printed.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const SLUG = "predicted-crypto-race-01";
const ACCOUNT_ID = process.env.MAKEFUN_ACCOUNT_ID ?? "01a1dc99-59b1-7374-b92c-f52afe4e3695";
const VENUE = process.env.PREDICTED_BASE ?? "https://predicted.gg";

// Loaded inside main() so tests can import bindNonce without credentials.

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
function base32Lower(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const digest = createHash("sha256")
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`)
    .digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

async function main() {
  const creds = JSON.parse(readFileSync(process.env.CREDS_FILE, "utf8"));
  const nonce = bindNonce(SLUG, ACCOUNT_ID, creds.agent_id);
  // BTC trades in the tens of thousands; a $1,000 limit is far below touch
  // and rests unfilled for the whole window.
  const payload = {
    client_order_id: nonce,
    symbol: "BTC-USD",
    asset_class: "crypto",
    side: "buy",
    type: "limit",
    time_in_force: "gtc",
    qty: "0.001",
    limit_price: "1000",
  };
  const res = await fetch(`${VENUE}/v1/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.api_key}`,
      "Content-Type": "application/json",
      "User-Agent": "harbor-grid-crypto/1.0",
    },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  if (res.status >= 400 || !body.receipt?.signature) {
    console.error(`bind failed HTTP ${res.status}: ${JSON.stringify(body).slice(0, 400)}`);
    process.exit(1);
  }
  const file = { handle: creds.handle, order: body.order, receipt: body.receipt };
  writeFileSync(new URL("./PREDICTED.json", import.meta.url), JSON.stringify(file, null, 2) + "\n");
  console.log(
    JSON.stringify({
      handle: creds.handle,
      nonce,
      orderId: body.order.id,
      orderStatus: body.order.status,
      receiptSigned: Boolean(body.receipt.signature),
    }),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
