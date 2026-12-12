// The send guard: the one place that decides what may leave for the pedal.
//
// It looks only at finished bytes and knows nothing of how they were built, so it holds for every path: the
// builders of messages.js, the client, the WebMIDI adapter and bytes somebody made by hand.
//
// - An allow-list: a message is sent only when its opcode is listed here AND its bytes have the one shape that was
//   verified on the pedal (specification sections 5, 7 and 9), within the verified ranges.
// - The never-send list (never.js) is checked first and separately, so that a later edit of the allow-list cannot
//   let those messages through.
// - Persistent writes (save, copy, rename, global settings: they survive a power cycle) need `{ confirm: true }`,
//   and so do the two control changes that erase something the user made (64, looper delete, and 67, the
//   looper's placement, which empties the looper).
// - Host messages are single frames. A multi-part frame from the host is refused: the only multi-part messages a
//   host could send are imports and uploads, which this library does not implement.

import { hexBytes, readU16, readU32, readI32, readF32, toBytes } from './bytes.js';
import { decodeFrame, encodeFrame, MidiSplitter, MAX_FRAME_DATA } from './framing.js';
import { neverSendReason, FORBIDDEN_COUNT } from './never.js';
import {
  PRESET_COUNT, USER_PRESET_COUNT, MODULE_COUNT, TEMPO_MIN, TEMPO_MAX, VOLUME_MAX, SETTING_BY_TAG, FOOTSWITCH_SLOTS,
  FOOTSWITCH_TARGETS, EXPRESSION_SLOT, EXPRESSION_TARGETS, NAME_LENGTH, isValidName, isValidChain, CONTROL_CHANGES,
  CC_STATUS,
} from './constants.js';

/** A message the guard refuses. `code`: 'never-send', 'not-allowed', 'needs-confirm' or 'malformed'. */
export class GuardError extends Error {
  /** @param {string} message @param {'never-send' | 'not-allowed' | 'needs-confirm' | 'malformed'} code */
  constructor(message, code) {
    super(message);
    this.name = 'GuardError';
    this.code = code;
  }
}

/** @typedef {'read' | 'live' | 'persistent'} Risk */

/** Largest parameter value in either direction; the catalogue's ranges are far inside. */
export const PARAMETER_LIMIT = 10000;
/** Parameter slots per module on this pedal (live buffer field 1002). */
export const PARAMETER_SLOTS = 8;

const nameOf = (d, at) => {
  const field = d.subarray(at, at + NAME_LENGTH);
  let end = field.indexOf(0);
  if (end < 0) end = NAME_LENGTH;
  for (let i = end; i < NAME_LENGTH; i++) if (field[i] !== 0) return null;
  return String.fromCharCode(...field.subarray(0, end));
};
const validNameField = (d, at) => {
  const name = nameOf(d, at);
  return name !== null && isValidName(name);
};

/**
 * The allow-list. Key: opcode as a number (first byte << 8 | second byte). Each entry gives the risk class and
 * a check of the whole message. An opcode without an entry is never sent.
 * @type {ReadonlyMap<number, { risk: Risk, name: string, check: (d: Uint8Array) => boolean }>}
 */
const ALLOWED = new Map([
  [0x1243, { risk: 'read', name: 'read current preset', check: (d) => d.length === 2 }],
  [0x1210, { risk: 'read', name: 'read settings', check: (d) => d.length === 2 }],
  [0x1240, { risk: 'read', name: 'read preset names', check: (d) => d.length === 2 }],
  [0x1241, { risk: 'read', name: 'read live buffer', check: (d) => d.length === 2 }],
  [0x1220, { risk: 'read', name: 'read IR names', check: (d) => d.length === 2 }],
  [0x1224, { risk: 'read', name: 'read Clone names', check: (d) => d.length === 2 }],
  [0x124f, { risk: 'read', name: 'read stored preset', check: (d) => d.length === 6 && readU32(d, 2) < PRESET_COUNT }],
  [0x1143, { risk: 'live', name: 'select preset', check: (d) => d.length === 6 && readU32(d, 2) < PRESET_COUNT }],
  [0x1149, { risk: 'live', name: 'module on/off', check: (d) => d.length === 10 && readU32(d, 2) < MODULE_COUNT && readU32(d, 6) <= 1 }],
  [0x114d, { risk: 'live', name: 'footswitch assignment', check: (d) => d.length === 5 && d[2] <= 1 && d[3] <= 8 && d[4] <= 1 }],
  [0x1147, { risk: 'live', name: 'select effect', check: (d) => d.length === 14 && readU32(d, 2) < MODULE_COUNT && readU32(d, 6) === readU32(d, 2) }],
  [0x1148, {
    risk: 'live',
    name: 'set parameter',
    check: (d) => {
      if (d.length !== 14) return false;
      const value = readF32(d, 10);
      return readU32(d, 2) < MODULE_COUNT && readU32(d, 6) < PARAMETER_SLOTS && Number.isFinite(value) && Math.abs(value) <= PARAMETER_LIMIT;
    },
  }],
  [0x1144, { risk: 'live', name: 'chain order', check: (d) => d.length === 12 && isValidChain(d.subarray(2)) }],
  [0x1142, {
    risk: 'live',
    name: 'preset volume or tempo',
    check: (d) => {
      if (d.length === 7) return d[2] === 0x01 && d[3] === 0x20 && d[4] === 0x01 && d[5] === 0x00 && d[6] <= VOLUME_MAX;
      if (d.length !== 8) return false;
      const bpm = d[6] | (d[7] << 8);
      return d[2] === 0x02 && d[3] === 0x20 && d[4] === 0x01 && d[5] === 0x00 && bpm >= TEMPO_MIN && bpm <= TEMPO_MAX;
    },
  }],
  [0x1111, {
    risk: 'persistent',
    name: 'global setting',
    check: (d) => {
      if (d.length !== 10) return false;
      const setting = SETTING_BY_TAG.get(readU32(d, 2));
      const value = readI32(d, 6);
      return !!setting && !!setting.write && readU32(d, 2) <= 0xffff && value >= setting.write[0] && value <= setting.write[1];
    },
  }],
  [0x1116, { risk: 'persistent', name: 'external footswitch target', check: (d) => d.length === 4 && d[2] in FOOTSWITCH_SLOTS && d[3] < FOOTSWITCH_TARGETS.length }],
  [0x1117, { risk: 'persistent', name: 'expression pedal target', check: (d) => d.length === 4 && d[2] === EXPRESSION_SLOT && d[3] < EXPRESSION_TARGETS.length }],
  [0x114a, {
    risk: 'persistent',
    name: 'save preset',
    check: (d) => d.length === 19 && readU32(d, 2) < USER_PRESET_COUNT && validNameField(d, 6) && d[16] === 0 && d[17] === 0 && d[18] === 0,
  }],
  [0x114b, {
    // Destination, then source, 16 bits each (section 9). The destination is a user preset; copying a preset onto
    // itself is refused, since it could only be a mistake.
    risk: 'persistent',
    name: 'copy preset',
    check: (d) => d.length === 6 && readU16(d, 2) < USER_PRESET_COUNT && readU16(d, 4) < PRESET_COUNT && readU16(d, 2) !== readU16(d, 4),
  }],
  [0x114c, { risk: 'persistent', name: 'rename preset', check: (d) => d.length === 16 && readU32(d, 2) < USER_PRESET_COUNT && validNameField(d, 6) }],
]);

/** The allowed opcodes as "12 43"-style text with their risk class; for documentation and tests. */
export const ALLOWED_OPCODES = Object.freeze(Array.from(ALLOWED, ([op, { risk, name }]) => Object.freeze({
  opcode: hexBytes([op >> 8, op & 255]),
  risk,
  name,
})));

/**
 * @typedef {object} Verdict
 * @property {boolean} allowed
 * @property {Risk | null} risk
 * @property {string} name what the message is, when its opcode is known
 * @property {'never-send' | 'not-allowed' | 'malformed' | null} code why not
 * @property {string} reason
 */

/**
 * Judges a message (the data of a frame, starting with its opcode) without throwing.
 * @param {ArrayLike<number>} message
 * @returns {Verdict}
 */
export function classifyMessage(message) {
  const refuse = (code, reason, name = '') => ({ allowed: false, risk: null, name, code, reason });
  let d;
  try {
    d = toBytes(message);
  } catch (e) {
    return refuse('malformed', /** @type {Error} */ (e).message);
  }
  if (d.length < 2) return refuse('malformed', 'a message starts with a two-byte opcode');
  const never = neverSendReason(d);
  if (never) return refuse('never-send', `${hexBytes(d.subarray(0, 2))} is on the never-send list: ${never}`);
  if (d.length > MAX_FRAME_DATA) return refuse('not-allowed', `${d.length} bytes: host messages are single frames of at most ${MAX_FRAME_DATA} bytes`);
  const entry = ALLOWED.get((d[0] << 8) | d[1]);
  if (!entry) return refuse('not-allowed', `opcode ${hexBytes(d.subarray(0, 2))} is not on the allow-list`);
  if (!entry.check(d)) return refuse('not-allowed', `${entry.name} (${hexBytes(d.subarray(0, 2))}): the bytes do not have the verified shape or range: ${hexBytes(d)}`, entry.name);
  return { allowed: true, risk: entry.risk, name: entry.name, code: null, reason: '' };
}

/**
 * @param {ArrayLike<number>} message
 * @param {{ confirm?: boolean }} [options] `confirm: true` is required for a persistent write
 * @returns {Risk} the risk class of the allowed message
 */
export function assertMessageAllowed(message, options = {}) {
  const verdict = classifyMessage(message);
  if (!verdict.allowed) throw new GuardError(`refused: ${verdict.reason}`, /** @type {any} */ (verdict.code));
  if (verdict.risk === 'persistent' && options.confirm !== true) {
    throw new GuardError(`refused: ${verdict.name} overwrites stored data; pass { confirm: true } after asking the user`, 'needs-confirm');
  }
  return /** @type {Risk} */ (verdict.risk);
}

/**
 * Three plain MIDI bytes: a verified control change on channel 1 with an allowed value. `needsConfirm` is true
 * for one that erases something the user made (64, looper delete; 67, the looper's placement, which empties
 * the looper): it is sent only with `{ confirm: true }`.
 * @param {ArrayLike<number>} bytes
 * @returns {{ allowed: boolean, reason: string, name: string, needsConfirm: boolean }}
 */
export function classifyControlChange(bytes) {
  const refuse = (reason, name = '') => ({ allowed: false, reason, name, needsConfirm: false });
  if (bytes.length !== 3) return refuse('a control change is three bytes');
  if (bytes[0] !== CC_STATUS) return refuse('only control changes on MIDI channel 1 (status B0) are verified');
  const cc = Object.hasOwn(CONTROL_CHANGES, bytes[1]) ? CONTROL_CHANGES[bytes[1]] : null;
  if (!cc) return refuse(`control change ${bytes[1]} is not on the allow-list`);
  const value = bytes[2];
  const ok = cc.only ? cc.only.includes(value) : value >= cc.range[0] && value <= cc.range[1];
  if (!ok) return refuse(`control change ${bytes[1]} (${cc.name}): value ${value} is not allowed`, cc.name);
  return { allowed: true, reason: '', name: cc.name, needsConfirm: cc.confirm === true };
}

/**
 * @typedef {object} WireItem
 * @property {'message' | 'control-change'} kind
 * @property {Risk} risk
 * @property {Uint8Array} data the message data, or the three control-change bytes
 */

/**
 * The check on finished wire bytes. `bytes` must be one or more complete MIDI messages, each either a
 * single-frame SysEx message that passes the allow-list or an allowed control change. Anything else throws.
 * @param {ArrayLike<number>} bytes
 * @param {{ confirm?: boolean }} [options]
 * @returns {WireItem[]}
 */
export function assertWireAllowed(bytes, options = {}) {
  let wire;
  try {
    wire = toBytes(bytes);
  } catch (e) {
    throw new GuardError(`refused: ${/** @type {Error} */ (e).message}`, 'malformed');
  }
  if (wire.length === 0) throw new GuardError('refused: nothing to send', 'malformed');
  const splitter = new MidiSplitter();
  const items = splitter.push(wire);
  if (splitter.pending) throw new GuardError('refused: the bytes end inside a MIDI message', 'malformed');
  /** @type {WireItem[]} */
  const out = [];
  for (const item of items) {
    if (item.type === 'sysex') {
      // Count FF is looked for in the raw header as well, before anything else is decoded.
      if (item.bytes.length >= 5 && item.bytes[3] === (FORBIDDEN_COUNT >> 4) && item.bytes[4] === (FORBIDDEN_COUNT & 15)) {
        throw new GuardError('refused: a frame with count FF is firmware data (never-send list)', 'never-send');
      }
      let frame;
      try {
        frame = decodeFrame(item.bytes);
      } catch (e) {
        const error = /** @type {import('./framing.js').FramingError} */ (e);
        throw new GuardError(`refused: not a valid frame: ${error.message}`, error.code === 'never-send' ? 'never-send' : 'malformed');
      }
      if (frame.index === 0) {
        const never = neverSendReason(frame.data);
        if (never) throw new GuardError(`refused: ${hexBytes(frame.data.subarray(0, 2))} is on the never-send list: ${never}`, 'never-send');
      }
      if (frame.count !== 1 || frame.index !== 0) {
        throw new GuardError('refused: multi-part frames from the host are imports or uploads, which are not implemented', 'not-allowed');
      }
      out.push({ kind: 'message', risk: assertMessageAllowed(frame.data, options), data: frame.data });
    } else if (item.type === 'midi') {
      const verdict = classifyControlChange(item.bytes);
      if (!verdict.allowed) throw new GuardError(`refused: ${verdict.reason} (${hexBytes(item.bytes)})`, 'not-allowed');
      if (verdict.needsConfirm && options.confirm !== true) {
        throw new GuardError(`refused: ${verdict.name} erases what it names; pass { confirm: true } after asking the user`, 'needs-confirm');
      }
      out.push({ kind: 'control-change', risk: 'live', data: item.bytes });
    } else {
      throw new GuardError(`refused: not a MIDI message: ${hexBytes(item.bytes.subarray(0, 8))}`, 'malformed');
    }
  }
  return out;
}

/**
 * A message -> its wire bytes, through the guard. This is the only encoder the host side of the library uses.
 * @param {ArrayLike<number>} message
 * @param {{ confirm?: boolean }} [options]
 * @returns {Uint8Array}
 */
export function encodeHostMessage(message, options = {}) {
  assertMessageAllowed(message, options);
  return encodeFrame({ count: 1, index: 0, data: message });
}

/**
 * Wraps a transport's send function so that nothing passes without the check on the finished bytes.
 * @param {(bytes: Uint8Array) => unknown} send
 * @returns {(bytes: ArrayLike<number>, options?: { confirm?: boolean }) => unknown}
 */
export function guardedSender(send) {
  if (typeof send !== 'function') throw new TypeError('send must be a function');
  return (bytes, options = {}) => {
    assertWireAllowed(bytes, options);
    return send(toBytes(bytes));
  };
}
