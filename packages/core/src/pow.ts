/**
 * Proof-of-work sign-up challenge (no third-party CAPTCHA needed, works in browsers, Node and the
 * mobile app's Hermes engine because SHA-256 is implemented here in plain JS).
 *
 * The server issues a signed challenge `v1.<expSec>.<bits>.<salt>.<mac>` (HMAC made server-side,
 * see services/api/src/lib/challenge.ts). The client finds a nonce so that
 * SHA-256("<challenge>:<nonce>") starts with `bits` zero bits — ~65k hashes at 16 bits, well under
 * a second on a phone, but expensive for a bot making thousands of accounts. Difficulty rises with
 * risk. The server verifies the MAC, expiry and the hash, and accepts each challenge once.
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
  0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8(s: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
      const n = s.charCodeAt(i + 1);
      if (n >= 0xdc00 && n < 0xe000) {
        c = 0x10000 + ((c - 0xd800) << 10) + (n - 0xdc00);
        i++;
      }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

/** SHA-256 of a UTF-8 string → 32 bytes. */
export function sha256(input: string | Uint8Array): Uint8Array {
  const msg = typeof input === "string" ? utf8(input) : input;
  const len = msg.length;
  const total = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[len] = 0x80;
  const bits = len * 8;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, Math.floor(bits / 0x100000000));
  view.setUint32(total - 4, bits >>> 0);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = W[i - 15]!;
      const b = W[i - 2]!;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) >>> 0;
    }
    let a = H[0]!, b = H[1]!, c = H[2]!, d = H[3]!, e = H[4]!, f = H[5]!, g = H[6]!, h = H[7]!;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i]! + W[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0]! + a) >>> 0; H[1] = (H[1]! + b) >>> 0; H[2] = (H[2]! + c) >>> 0; H[3] = (H[3]! + d) >>> 0;
    H[4] = (H[4]! + e) >>> 0; H[5] = (H[5]! + f) >>> 0; H[6] = (H[6]! + g) >>> 0; H[7] = (H[7]! + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, H[i]!);
  return out;
}

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** Number of leading zero bits of a hash. */
export function leadingZeroBits(hash: Uint8Array): number {
  let n = 0;
  for (const byte of hash) {
    if (byte === 0) {
      n += 8;
      continue;
    }
    return n + Math.clz32(byte) - 24;
  }
  return n;
}

export interface PowChallenge {
  /** Opaque signed token; send it back unchanged. */
  token: string;
  /** Leading zero bits required. */
  bits: number;
  expiresAt: string;
}

/** Parses `v1.<expSec>.<bits>.<salt>.<mac>` (shape only; the server checks the MAC). */
export function parsePowToken(token: string): { exp: number; bits: number; salt: string; mac: string; payload: string } | null {
  if (typeof token !== "string" || token.length > 300) return null;
  const m = /^v1\.(\d{9,11})\.(\d{1,2})\.([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{16,128})$/.exec(token);
  if (!m) return null;
  return { exp: Number(m[1]), bits: Number(m[2]), salt: m[3]!, mac: m[4]!, payload: `v1.${m[1]}.${m[2]}.${m[3]}` };
}

/** True when `nonce` solves `token` at the token's difficulty. */
export function checkPowSolution(token: string, nonce: string): boolean {
  const p = parsePowToken(token);
  if (!p || typeof nonce !== "string" || !/^[0-9a-z]{1,16}$/.test(nonce)) return false;
  return leadingZeroBits(sha256(`${token}:${nonce}`)) >= p.bits;
}

/**
 * Solves a challenge (client side). Yields to the event loop every `chunk` hashes so the UI stays
 * responsive; gives up after `maxMs` (the server then just asks again).
 */
export async function solvePow(token: string, opts: { chunk?: number; maxMs?: number; signal?: { aborted: boolean } } = {}): Promise<string | null> {
  const p = parsePowToken(token);
  if (!p) return null;
  const chunk = opts.chunk ?? 2000;
  const deadline = Date.now() + (opts.maxMs ?? 60_000);
  for (let n = 0; ; ) {
    for (const end = n + chunk; n < end; n++) {
      const nonce = n.toString(36);
      if (leadingZeroBits(sha256(`${token}:${nonce}`)) >= p.bits) return nonce;
    }
    if (opts.signal?.aborted || Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 0));
  }
}

/** What a 428 CHALLENGE_REQUIRED sign-up response asks for. */
export interface SignupChecks {
  challenge: PowChallenge;
  /** Present only for high-risk sign-ups when the platform has Turnstile configured. */
  captcha?: { provider: "turnstile"; siteKey: string };
}

/** The proofs a client sends back. */
export interface SignupProofs {
  challenge?: { token: string; nonce: string };
  captchaToken?: string;
}

/**
 * Client helper: runs `send()`, and when the server answers 428 CHALLENGE_REQUIRED, solves the
 * proof-of-work (and shows the CAPTCHA when asked, via `captcha`), then sends again (up to 3
 * times). `checksOf` reads the request from the thrown error (each client has its own error class).
 */
export async function withPowChallenge<T>(
  send: (proofs: SignupProofs) => Promise<T>,
  checksOf: (err: unknown) => SignupChecks | null,
  onSolving?: () => void,
  captcha?: (siteKey: string) => Promise<string | null>,
): Promise<T> {
  let proofs: SignupProofs = {};
  for (let attempt = 0; ; attempt++) {
    try {
      return await send(proofs);
    } catch (err) {
      const c = checksOf(err);
      if (!c || attempt >= 3) throw err;
      onSolving?.();
      let captchaToken: string | undefined;
      if (c.captcha && captcha) {
        captchaToken = (await captcha(c.captcha.siteKey)) ?? undefined;
        if (!captchaToken) throw err; // the person closed the check
      }
      const nonce = await solvePow(c.challenge.token, { maxMs: 90_000 });
      if (!nonce) throw err;
      proofs = { challenge: { token: c.challenge.token, nonce }, ...(captchaToken ? { captchaToken } : {}) };
    }
  }
}

/** Reads `details` from a `{ code: "CHALLENGE_REQUIRED", details }` API error. */
export function powChallengeFromError(err: unknown): SignupChecks | null {
  const e = err as { code?: string; details?: { challenge?: PowChallenge; captcha?: SignupChecks["captcha"] } } | null;
  const c = e?.code === "CHALLENGE_REQUIRED" ? e.details?.challenge : undefined;
  if (!c || typeof c.token !== "string" || typeof c.bits !== "number") return null;
  const cap = e!.details!.captcha;
  return { challenge: c, ...(cap && cap.provider === "turnstile" && typeof cap.siteKey === "string" ? { captcha: cap } : {}) };
}
