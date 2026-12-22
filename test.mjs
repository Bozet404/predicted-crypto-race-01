// Local tests: signal maths, bind nonce shape, avatar PNG validity and the
// sandbox entrypoint copy. No network, no keys, no orders.
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signal } from "./bot.mjs";
import { bindNonce } from "./bind.mjs";
import { avatarPng } from "./avatar.mjs";

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// A calm, gently rising tape: z near zero, trend filter open.
check("calm tape gives small z and open trend", () => {
  const closes = Array.from({ length: 72 }, (_, i) => 100 + i * 0.02 + Math.sin(i / 5) * 0.05);
  const s = signal(closes);
  assert.ok(Math.abs(s.z) < 1.8, `z=${s.z}`);
  assert.equal(s.trendOk, true);
});

// A sharp dip at the end of an uptrend: strongly negative z, trend still ok.
check("dip in uptrend gives negative z", () => {
  const closes = Array.from({ length: 72 }, (_, i) => 100 + i * 0.05);
  closes[71] = closes[70] * 0.97;
  const s = signal(closes);
  assert.ok(s.z < -1.8, `z=${s.z}`);
});

// A vertical spike: strongly positive z (trim-into-strength territory).
check("spike gives positive z", () => {
  const closes = Array.from({ length: 72 }, (_, i) => 100 + Math.sin(i / 6) * 0.04);
  closes[71] = 103;
  const s = signal(closes);
  assert.ok(s.z > 1.8, `z=${s.z}`);
});

// A steady downtrend must close the trend filter (no falling knives).
check("downtrend closes trend filter", () => {
  const closes = Array.from({ length: 72 }, (_, i) => 120 - i * 0.25);
  const s = signal(closes);
  assert.equal(s.trendOk, false);
});

// Short history never trades.
check("short history is neutral", () => {
  const s = signal([100, 101, 102]);
  assert.equal(s.z, 0);
  assert.equal(s.trendOk, false);
});

// Bind nonce: exact shape, deterministic, sensitive to every input.
check("bind nonce shape and determinism", () => {
  const a = bindNonce("predicted-crypto-race-01", "acct-1", "agt_1");
  const b = bindNonce("predicted-crypto-race-01", "acct-1", "agt_1");
  const c = bindNonce("predicted-crypto-race-01", "acct-1", "agt_2");
  assert.match(a, /^mf1:[a-z2-7]{40}$/);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

// Avatar is a real PNG inside the venue's size cap.
check("avatar png is valid and small", () => {
  const png = avatarPng();
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(png.length < 512 * 1024, `${png.length} bytes`);
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
});

// Entrypoint copies PREDICTED.json byte for byte into a fresh output dir.
check("main.ts copies PREDICTED.json byte-identical", () => {
  const botDir = mkdtempSync(join(tmpdir(), "harbor-bot-"));
  const outDir = join(mkdtempSync(join(tmpdir(), "harbor-out-")), "nested");
  const payload = JSON.stringify({ handle: "harbor-grid-crypto", order: {}, receipt: { signature: "x" } });
  writeFileSync(join(botDir, "PREDICTED.json"), payload);
  execFileSync(process.execPath, ["main.ts"], {
    cwd: new URL(".", import.meta.url).pathname,
    env: { ...process.env, BOT_DIR: botDir, OUTPUT_DIR: outDir },
    stdio: "pipe",
  });
  assert.equal(readFileSync(join(outDir, "PREDICTED.json"), "utf8"), payload);
});

console.log(`\n${passed}/8 tests passed`);
