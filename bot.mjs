// Harbor Grid Crypto — live paper-trading bot for predicted.gg.
//
// Strategy, in one paragraph: a volatility-scaled mean-reversion grid on
// BTC-USD, ETH-USD and SOL-USD only. Every cycle the bot pulls recent
// five-minute candles from a public spot feed, measures how far the last
// price sits from its short exponential average in units of realised
// volatility (a z-score), and checks a slow trend filter so it never buys
// into a falling knife. It buys small fixed clips on deep dips, trims into
// strength, and otherwise sits flat — flat is a valid position here because
// the score (MPPM at gamma 10) punishes variance hard and cash is the par
// floor every entry must beat. A short heartbeat phase of small rotating
// orders clears the minimum-fill gate early; after that only strong signals
// trade. Hard caps bound every clip, each symbol, gross exposure and the
// daily loss, and everything is flattened before the window closes.
//
// Safety rails that never bend:
//   * whitelist of three crypto symbols; no other asset class is ever sent
//   * every order carries asset_class "crypto" and a mf1.<commit8>.<n> tag
//   * sells are clipped to the exact quantity held (cash-only venue: no
//     shorting, and an oversell by one digit is refused)
//   * the order counter is persisted before each send, so a restart can
//     never reuse a client_order_id
//   * the API key comes from the environment or a credentials file outside
//     this repository; it is never printed and never committed

import { existsSync, readFileSync, writeFileSync } from "node:fs";

const VENUE = process.env.PREDICTED_BASE ?? "https://predicted.gg";
const FEED = process.env.FEED_BASE ?? "https://api.exchange.coinbase.com";
const SYMBOLS = ["BTC-USD", "ETH-USD", "SOL-USD"];
const RACE_END = Date.parse("2026-12-23T12:00:00Z");
const FLATTEN_AT = RACE_END - 30 * 60 * 1000;

const CLIP_USD = 900; // one signal order
const HEARTBEAT_USD = 600; // one heartbeat order
const HEARTBEAT_TARGET = 14; // tagged orders before signal-only mode
const SYMBOL_CAP_USD = 7000;
const GROSS_CAP_USD = 18000;
const DAILY_HALT_EQUITY = 99200; // stop buying below this equity
const CYCLE_MS = Number(process.env.CYCLE_MS ?? 90000);
const COOLDOWN_MS = 20 * 60 * 1000;
const DRY_RUN = process.env.DRY_RUN === "1";
const ONCE = process.env.ONCE === "1";

const statePath = process.env.STATE_FILE ?? new URL("./state.json", import.meta.url).pathname;
const commit8 = (process.env.COMMIT8 ?? "").toLowerCase();

function loadKey() {
  if (process.env.PREDICTED_API_KEY) return process.env.PREDICTED_API_KEY;
  const credsPath = process.env.CREDS_FILE;
  if (credsPath && existsSync(credsPath)) {
    return JSON.parse(readFileSync(credsPath, "utf8")).api_key;
  }
  throw new Error("no API key: set PREDICTED_API_KEY or CREDS_FILE");
}
let apiKey = DRY_RUN ? "dry-run" : null; // loaded in main(), so tests can import

function loadState() {
  if (existsSync(statePath)) {
    try {
      return JSON.parse(readFileSync(statePath, "utf8"));
    } catch {
      /* fall through to a fresh state */
    }
  }
  return { counter: 0, lastTradeAt: {}, heartbeatStep: 0 };
}
const state = loadState();
function saveState() {
  writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function log(event, fields = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...fields }));
}

async function venue(path, options = {}) {
  const res = await fetch(`${VENUE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": "harbor-grid-crypto/1.0",
      ...(options.headers ?? {}),
    },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 300) };
  }
  return { status: res.status, body };
}

// --- market data -----------------------------------------------------------
// Five-minute candles, newest first from the feed; we flip to oldest first.
async function candles(symbol) {
  const res = await fetch(`${FEED}/products/${symbol}/candles?granularity=300`, {
    headers: { "User-Agent": "harbor-grid-crypto/1.0" },
  });
  if (!res.ok) throw new Error(`feed ${symbol} HTTP ${res.status}`);
  const rows = await res.json();
  return rows
    .map((r) => ({ time: r[0], close: r[4] }))
    .sort((a, b) => a.time - b.time)
    .slice(-72); // about six hours of context
}

function ema(values, span) {
  const k = 2 / (span + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}

// Deviation of price from its fast average, scaled by realised volatility,
// plus a slow-trend check. Pure function so the tests can pin it down.
export function signal(closes) {
  if (closes.length < 30) return { z: 0, trendOk: false, price: closes.at(-1) ?? 0 };
  const price = closes.at(-1);
  const fast = ema(closes.slice(-24), 12);
  const slow = ema(closes, 48);
  const rets = [];
  for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  const sigma = Math.max(Math.sqrt(variance), 0.0004); // floor: quiet tape, wide z
  const z = Math.log(price / fast) / (sigma * Math.sqrt(12));
  return { z, trendOk: price > slow * 0.995, price, fast, slow, sigma };
}

// --- account ---------------------------------------------------------------
async function account() {
  const { status, body } = await venue("/v1/account");
  if (status !== 200) throw new Error(`account HTTP ${status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body;
}

async function positions() {
  const { status, body } = await venue("/v1/positions");
  if (status !== 200) throw new Error(`positions HTTP ${status}`);
  const list = body.positions ?? body.items ?? body ?? [];
  const map = {};
  for (const p of Array.isArray(list) ? list : []) {
    if (SYMBOLS.includes(p.symbol)) map[p.symbol] = p;
  }
  return map;
}

function heldQty(pos) {
  return pos ? Number(pos.qty ?? pos.quantity ?? 0) : 0;
}
function heldValue(pos, price) {
  if (!pos) return 0;
  const mv = Number(pos.market_value ?? pos.value ?? NaN);
  return Number.isFinite(mv) && mv > 0 ? mv : heldQty(pos) * price;
}

// --- orders ----------------------------------------------------------------
// The counter is bumped and saved BEFORE the send: a crash mid-flight can
// waste a number, never reuse one.
async function placeOrder({ symbol, side, notionalUsd, qty, why }) {
  if (!SYMBOLS.includes(symbol)) throw new Error(`symbol not whitelisted: ${symbol}`);
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error("COMMIT8 env must be 8 hex chars");
  state.counter += 1;
  saveState();
  const clientOrderId = `mf1.${commit8}.${state.counter}`;
  const payload = {
    client_order_id: clientOrderId,
    symbol,
    asset_class: "crypto",
    side,
    type: "market",
    time_in_force: "gtc",
  };
  if (side === "buy") payload.notional = notionalUsd.toFixed(2);
  else payload.qty = qty.toFixed(8);
  if (DRY_RUN) {
    log("dry_order", { clientOrderId, ...payload, why });
    return { status: 0, body: { dry: true } };
  }
  const { status, body } = await venue("/v1/orders", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const order = body.order ?? {};
  log("order", {
    clientOrderId,
    symbol,
    side,
    why,
    http: status,
    orderStatus: order.status ?? null,
    filledQty: order.filled_qty ?? null,
    error: status >= 400 ? JSON.stringify(body).slice(0, 300) : undefined,
  });
  state.lastTradeAt[symbol] = Date.now();
  saveState();
  return { status, body };
}

// --- one decision cycle ----------------------------------------------------
async function cycle() {
  const now = Date.now();
  const acct = DRY_RUN ? { equity: "100000" } : await account();
  const equity = Number(acct.equity);
  const pos = DRY_RUN ? {} : await positions();

  const market = {};
  for (const symbol of SYMBOLS) {
    const rows = await candles(symbol);
    market[symbol] = signal(rows.map((r) => r.close));
  }
  const gross = SYMBOLS.reduce((sum, s) => sum + heldValue(pos[s], market[s].price), 0);
  log("cycle", {
    equity,
    gross: Math.round(gross),
    counter: state.counter,
    z: Object.fromEntries(SYMBOLS.map((s) => [s, Number(market[s].z.toFixed(2))])),
  });

  // Flatten into the close: lock whatever the grid made, end in cash.
  if (now >= FLATTEN_AT) {
    for (const symbol of SYMBOLS) {
      const qty = heldQty(pos[symbol]);
      if (qty > 0) await placeOrder({ symbol, side: "sell", qty, why: "flatten" });
    }
    return now >= RACE_END ? "done" : "flattening";
  }

  const halted = equity < DAILY_HALT_EQUITY;

  // Heartbeat phase: small rotating clips until the fill gate is safely
  // cleared. Buys while a symbol is light, trims when it is heavy, so the
  // book stays near flat while fills accumulate on both sides.
  if (state.counter < HEARTBEAT_TARGET) {
    const symbol = SYMBOLS[state.heartbeatStep % SYMBOLS.length];
    state.heartbeatStep += 1;
    saveState();
    const value = heldValue(pos[symbol], market[symbol].price);
    if (!halted && value < HEARTBEAT_USD * 2 && gross + HEARTBEAT_USD <= GROSS_CAP_USD) {
      await placeOrder({ symbol, side: "buy", notionalUsd: HEARTBEAT_USD, why: "heartbeat-buy" });
    } else if (heldQty(pos[symbol]) > 0) {
      const qty = Math.min(heldQty(pos[symbol]), (HEARTBEAT_USD / market[symbol].price) * 0.999);
      await placeOrder({ symbol, side: "sell", qty, why: "heartbeat-trim" });
    } else if (!halted) {
      await placeOrder({ symbol, side: "buy", notionalUsd: HEARTBEAT_USD, why: "heartbeat-buy" });
    }
    return "heartbeat";
  }

  // Signal phase: only deep deviations trade, one order per cycle at most,
  // strongest signal first, with a per-symbol cooldown.
  const ranked = [...SYMBOLS].sort((a, b) => Math.abs(market[b].z) - Math.abs(market[a].z));
  for (const symbol of ranked) {
    const { z, trendOk, price } = market[symbol];
    if (now - (state.lastTradeAt[symbol] ?? 0) < COOLDOWN_MS) continue;
    const value = heldValue(pos[symbol], price);
    if (z <= -1.8 && trendOk && !halted && value + CLIP_USD <= SYMBOL_CAP_USD && gross + CLIP_USD <= GROSS_CAP_USD) {
      await placeOrder({ symbol, side: "buy", notionalUsd: CLIP_USD, why: `dip z=${z.toFixed(2)}` });
      return "signal";
    }
    if (z >= 1.8 && heldQty(pos[symbol]) > 0) {
      const qty = Math.min(heldQty(pos[symbol]), (CLIP_USD / price) * 0.999);
      await placeOrder({ symbol, side: "sell", qty, why: `strength z=${z.toFixed(2)}` });
      return "signal";
    }
    // Trend break exit: if the slow average rolls over under a holding,
    // step aside rather than average down.
    if (!trendOk && z < -1.2 && heldQty(pos[symbol]) > 0) {
      await placeOrder({ symbol, side: "sell", qty: heldQty(pos[symbol]), why: "trend-exit" });
      return "signal";
    }
  }
  return "flat-wait";
}

async function main() {
  if (!apiKey) apiKey = loadKey();
  log("start", { dryRun: DRY_RUN, commit8, counter: state.counter, symbols: SYMBOLS });
  for (;;) {
    try {
      const mode = await cycle();
      if (mode === "done" || ONCE) break;
    } catch (err) {
      log("error", { message: String(err?.message ?? err).slice(0, 300) });
      if (ONCE) process.exitCode = 1;
      if (ONCE) break;
    }
    await new Promise((r) => setTimeout(r, CYCLE_MS));
  }
  log("stop", { counter: state.counter });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
