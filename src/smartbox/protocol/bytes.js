// Small byte helpers shared by the whole library. No dependencies; works in browsers and in Node.

/** @param {number} n @param {number} [width] @returns {string} upper-case hex, zero-padded */
export const hex = (n, width = 2) => n.toString(16).toUpperCase().padStart(width, '0');

/** @param {ArrayLike<number>} bytes @returns {string} for example "12 43 00" */
export const hexBytes = (bytes) => Array.from(bytes, (b) => hex(b)).join(' ');

/** @param {string} text hex bytes separated by white space @returns {Uint8Array} */
export const fromHex = (text) => Uint8Array.from(text.trim().split(/\s+/).filter(Boolean).map((h) => {
  if (!/^[0-9a-fA-F]{2}$/.test(h)) throw new TypeError(`not a hex byte: ${JSON.stringify(h)}`);
  return parseInt(h, 16);
}));

/** @param {number} n @returns {number[]} 16 bits, little-endian */
export const u16 = (n) => [n & 255, (n >>> 8) & 255];
/** @param {number} n @returns {number[]} 32 bits, little-endian (signed numbers as two's complement) */
export const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
/** @param {number} x @returns {number[]} float32, little-endian */
export const f32 = (x) => Array.from(new Uint8Array(new Float32Array([x]).buffer));

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
/** @param {Uint8Array} b @param {number} [at] */
export const readU16 = (b, at = 0) => view(b).getUint16(at, true);
/** @param {Uint8Array} b @param {number} [at] */
export const readU32 = (b, at = 0) => view(b).getUint32(at, true);
/** @param {Uint8Array} b @param {number} [at] */
export const readI32 = (b, at = 0) => view(b).getInt32(at, true);
/** @param {Uint8Array} b @param {number} [at] */
export const readF32 = (b, at = 0) => view(b).getFloat32(at, true);

/** @param {ArrayLike<number>} a @param {ArrayLike<number>} b */
export function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** @param {unknown} n @param {number} min @param {number} max */
export const isInt = (n, min, max) => Number.isInteger(n) && /** @type {number} */ (n) >= min && /** @type {number} */ (n) <= max;

/**
 * Anything byte-like -> a fresh Uint8Array; every element must be a whole number 0-255.
 * @param {ArrayLike<number>} bytes
 * @returns {Uint8Array}
 */
export function toBytes(bytes) {
  if (bytes == null || typeof bytes === 'string' || typeof bytes.length !== 'number') throw new TypeError('expected bytes');
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    if (!isInt(bytes[i], 0, 255)) throw new TypeError(`element ${i} is not a byte: ${String(bytes[i])}`);
    out[i] = bytes[i];
  }
  return out;
}
