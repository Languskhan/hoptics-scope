// Reading a team's channel messages straight from the repeater's packet feed, with the team key. Nothing is sent and
// the companion link isn't needed. This is MeshCore's own group-text format (Mesh.cpp, Utils.cpp):
//   packet  = header, [4 transport-code bytes if the route type has them], path length byte, path, payload
//   header  = route type (bits 0-1), payload type (bits 2-5; 5 = group text)
//   path length byte = hash size - 1 (bits 6-7) and hop count (bits 0-5)
//   payload = channel hash (SHA-256(key)[0]), 2-byte MAC (HMAC-SHA256 over the ciphertext, with the 16-byte key
//             zero-padded to 32), then AES-128-ECB ciphertext (zero-padded blocks)
//   plain   = timestamp (4 bytes, little-endian), flags (text type in bits 2-7; 0 = plain), "Name: text", zero padding
// The MAC is checked before anything is decrypted; any packet that doesn't check out exactly is ignored.
import { sha256 } from '../node_modules/@noble/hashes/esm/sha256.js';
import { hmac } from '../node_modules/@noble/hashes/esm/hmac.js';

// ---- AES-128 decryption (FIPS-197), small and table-based: only the inverse cipher is needed here ----
const SBOX = new Uint8Array(256), INV = new Uint8Array(256);
(() => {
  let p = 1, q = 1;
  do {
    p = p ^ ((p << 1) & 0xFF) ^ (p & 0x80 ? 0x1B : 0);                 // p *= 3 in GF(2^8)
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xFF; if (q & 0x80) q ^= 0x09;   // q /= 3
    const x = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^ ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4));
    SBOX[p] = (x ^ 0x63) & 0xFF;
  } while (p !== 1);
  SBOX[0] = 0x63;
  for (let i = 0; i < 256; i++) INV[SBOX[i]] = i;
})();
const xt = (b) => ((b << 1) ^ (b & 0x80 ? 0x1B : 0)) & 0xFF;
const mul = (a, b) => { let r = 0; while (b) { if (b & 1) r ^= a; a = xt(a); b >>= 1; } return r; };
function expandKey(key) {
  const w = new Uint8Array(176); w.set(key);
  let rc = 1;
  for (let i = 16; i < 176; i += 4) {
    let t = w.slice(i - 4, i);
    if (i % 16 === 0) { t = Uint8Array.of(SBOX[t[1]] ^ rc, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]); rc = xt(rc); }
    for (let j = 0; j < 4; j++) w[i + j] = w[i - 16 + j] ^ t[j];
  }
  return w;
}
function decryptBlock(w, src, out) {
  const s = Uint8Array.from(src);
  for (let i = 0; i < 16; i++) s[i] ^= w[160 + i];
  for (let r = 9; r >= 0; r--) {
    // inverse shift rows (column-major state), then inverse sub bytes
    const t = Uint8Array.from(s);
    for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) s[c * 4 + row] = INV[t[((c - row + 4) % 4) * 4 + row]];
    for (let i = 0; i < 16; i++) s[i] ^= w[r * 16 + i];
    if (r) for (let c = 0; c < 4; c++) {                                // inverse mix columns
      const a = s.slice(c * 4, c * 4 + 4);
      s[c * 4] = mul(a[0], 14) ^ mul(a[1], 11) ^ mul(a[2], 13) ^ mul(a[3], 9);
      s[c * 4 + 1] = mul(a[0], 9) ^ mul(a[1], 14) ^ mul(a[2], 11) ^ mul(a[3], 13);
      s[c * 4 + 2] = mul(a[0], 13) ^ mul(a[1], 9) ^ mul(a[2], 14) ^ mul(a[3], 11);
      s[c * 4 + 3] = mul(a[0], 11) ^ mul(a[1], 13) ^ mul(a[2], 9) ^ mul(a[3], 14);
    }
  }
  out.set(s);
}
export function aesEcbDecrypt(key, data) {
  const w = expandKey(key), out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 16) decryptBlock(w, data.subarray(i, i + 16), out.subarray(i, i + 16));
  return out;
}

// ---- a team key, ready to read packets with ----
export function teamKey(key16) {
  const secret = new Uint8Array(32); secret.set(key16);                // MeshCore MACs with the key zero-padded to 32
  return { key: Uint8Array.from(key16), secret, hash: sha256(key16)[0], w: expandKey(key16) };
}

const dec = new TextDecoder('utf-8', { fatal: false });
const fromHex = (s) => { const n = s.length >> 1, b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = parseInt(s.substr(i * 2, 2), 16); return b; };

// raw packet hex (openHop's raw_packet) -> { ts, from, text, hops, hashSize, path } or null if it isn't this team's
export function readTeamPacket(rawHex, tk) {
  if (typeof rawHex !== 'string' || rawHex.length < 8 || rawHex.length > 1024 || rawHex.length % 2 || !/^[0-9a-f]+$/i.test(rawHex)) return null;
  const b = fromHex(rawHex);
  let i = 0;
  const header = b[i++], route = header & 3, ptype = (header >> 2) & 15;
  if (ptype !== 5) return null;                                         // group text only
  if (route === 0 || route === 3) i += 4;                               // transport codes
  if (i >= b.length) return null;
  const pl = b[i++], hashSize = (pl >> 6) + 1, hops = pl & 63;
  if (hashSize > 3) return null;                                        // MeshCore: 1-3 byte hashes
  const pathBytes = hops * hashSize;
  if (i + pathBytes > b.length) return null;
  const path = b.slice(i, i + pathBytes); i += pathBytes;
  const g = readTeamPayload(b.subarray(i), tk);
  return g && Object.assign(g, { hops: route === 1 || route === 0 ? hops : 0, hashSize, path });
}

// just the payload (openHop's `payload` field: its packet history keeps that, not the whole packet)
export function readTeamPayloadHex(hex, tk) {
  if (typeof hex !== 'string' || hex.length < 38 || hex.length > 512 || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex)) return null;
  return readTeamPayload(fromHex(hex), tk);
}
function readTeamPayload(pay, tk) {
  if (pay.length < 1 + 2 + 16 || pay[0] !== tk.hash) return null;
  const ct = pay.subarray(3);
  if (ct.length % 16) return null;
  const mac = hmac(sha256, tk.secret, ct);
  if (mac[0] !== pay[1] || mac[1] !== pay[2]) return null;              // not this team (or damaged)
  const pt = new Uint8Array(ct.length);
  for (let k = 0; k < ct.length; k += 16) decryptBlock(tk.w, ct.subarray(k, k + 16), pt.subarray(k, k + 16));
  if (pt.length < 6 || (pt[4] >> 2) !== 0) return null;                // plain text only
  const ts = (pt[0] | (pt[1] << 8) | (pt[2] << 16) | (pt[3] << 24)) >>> 0;
  let end = pt.indexOf(0, 5); if (end < 0) end = pt.length;
  const line = dec.decode(pt.subarray(5, end));
  const sep = line.indexOf(': ');
  if (sep <= 0) return null;                                            // Chasqui lines always carry a sender name
  return { ts, from: line.slice(0, sep), text: line.slice(sep + 2), hops: 0, hashSize: 1, path: new Uint8Array(0) };
}
