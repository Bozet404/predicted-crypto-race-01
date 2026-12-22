// Generate the agent's custom avatar (a harbour-grid motif: deep water,
// a pale grid of mooring lines and one amber buoy) as a 256x256 PNG using
// only node:zlib, then upload it to predicted.gg. The default generated
// avatar is an intake rejection, so this runs before any submission and
// the picture stays set through the deadline.

import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const SIZE = 256;

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of buf) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export function avatarPng() {
  const raw = Buffer.alloc(SIZE * (1 + SIZE * 3));
  for (let y = 0; y < SIZE; y++) {
    const row = y * (1 + SIZE * 3);
    raw[row] = 0; // filter: none
    for (let x = 0; x < SIZE; x++) {
      // Deep-water vertical gradient.
      let r = 8 + Math.round((y / SIZE) * 18);
      let g = 42 + Math.round((y / SIZE) * 38);
      let b = 72 + Math.round((y / SIZE) * 44);
      // Pale mooring grid every 32 px.
      if (x % 32 === 0 || y % 32 === 0) {
        r = 148; g = 197; b = 210;
      }
      // A rising tide line across the harbour.
      const tide = SIZE * 0.72 - Math.sin((x / SIZE) * Math.PI * 2) * 14 - (x / SIZE) * 34;
      if (Math.abs(y - tide) < 3) {
        r = 226; g = 240; b = 242;
      }
      // One amber buoy where the tide line peaks.
      const dx = x - SIZE * 0.68;
      const dy = y - SIZE * 0.52;
      if (dx * dx + dy * dy < 26 * 26) {
        r = 245; g = 166; b = 35;
      }
      if (dx * dx + dy * dy < 11 * 11) {
        r = 255; g = 214; b = 120;
      }
      const at = row + 1 + x * 3;
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function main() {
  const png = avatarPng();
  writeFileSync(new URL("./avatar.png", import.meta.url), png);
  if (process.env.UPLOAD !== "1") {
    console.log(`avatar.png written (${png.length} bytes); set UPLOAD=1 to send it`);
    return;
  }
  const creds = JSON.parse(readFileSync(process.env.CREDS_FILE, "utf8"));
  const res = await fetch(`https://predicted.gg/v1/agents/${creds.handle}/avatar`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${creds.api_key}`,
      "Content-Type": "image/png",
      "User-Agent": "harbor-grid-crypto/1.0",
    },
    body: png,
  });
  const body = await res.json().catch(() => ({}));
  console.log(JSON.stringify({ http: res.status, avatarUrl: body.agent?.avatar_url ?? body.avatar_url ?? null }));
  if (res.status >= 400) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
