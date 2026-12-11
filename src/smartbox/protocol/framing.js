// Framing (specification section 3):
//
//   on the wire = F0 + half-bytes(frame) + F7
//   frame       = [crc8, count, index, length] + data[length]      length <= 19
//
// Every frame byte travels as two bytes, the high half first. crc8 is CRC-8 with polynomial 0x07, initial value 0,
// over count, index, length and the data. A message longer than 19 bytes is cut into pieces of 19 bytes;
// count is the number of frames and index counts from 0.
//
// The encoder refuses frames with count FF (streamed firmware data) and first frames that start with an opcode
// of the never-send list. That holds for every caller, the simulated pedal included.

import { hex, hexBytes, toBytes } from './bytes.js';
import { FORBIDDEN_COUNT, neverSendReason } from './never.js';

/** Most data bytes in one frame. */
export const MAX_FRAME_DATA = 19;
/** Most frames in one message: count FF is reserved for firmware data and never used. */
export const MAX_FRAMES = FORBIDDEN_COUNT - 1;

/** A frame or transfer that does not fit the framing rules. `code` says which rule. */
export class FramingError extends Error {
  /** @param {string} message @param {string} code */
  constructor(message, code) {
    super(message);
    this.name = 'FramingError';
    /** @type {string} */
    this.code = code;
  }
}

/**
 * CRC-8, polynomial 0x07, initial value 0, no final XOR (CRC-8/SMBus).
 * @param {ArrayLike<number>} bytes
 * @returns {number}
 */
export function crc8(bytes) {
  let c = 0;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  }
  return c;
}

/**
 * @typedef {object} Frame
 * @property {number} count number of frames of the message this frame belongs to
 * @property {number} index position of this frame, from 0
 * @property {Uint8Array} data at most 19 bytes
 */

/**
 * One frame -> the bytes on the wire.
 * @param {{ count: number, index: number, data: ArrayLike<number> }} frame
 * @returns {Uint8Array}
 */
export function encodeFrame({ count, index, data }) {
  const bytes = toBytes(data);
  if (count === FORBIDDEN_COUNT) throw new FramingError('refused: a frame with count FF is firmware data', 'never-send');
  if (!Number.isInteger(count) || count < 1 || count > MAX_FRAMES) throw new FramingError(`count ${count} is not 1 to ${MAX_FRAMES}`, 'count');
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new FramingError(`index ${index} is outside a message of ${count} frames`, 'index');
  if (bytes.length > MAX_FRAME_DATA) throw new FramingError(`${bytes.length} data bytes in one frame, at most ${MAX_FRAME_DATA}`, 'length');
  if (bytes.length === 0) throw new FramingError('a frame carries at least one data byte', 'length');
  if (index === 0) {
    const why = neverSendReason(bytes);
    if (why) throw new FramingError(`refused: ${hexBytes(bytes.subarray(0, 2))} is on the never-send list (${why})`, 'never-send');
  }
  const frame = new Uint8Array(4 + bytes.length);
  frame[1] = count;
  frame[2] = index;
  frame[3] = bytes.length;
  frame.set(bytes, 4);
  frame[0] = crc8(frame.subarray(1));
  const wire = new Uint8Array(2 + 2 * frame.length);
  wire[0] = 0xf0;
  for (let i = 0; i < frame.length; i++) {
    wire[1 + 2 * i] = frame[i] >> 4;
    wire[2 + 2 * i] = frame[i] & 15;
  }
  wire[wire.length - 1] = 0xf7;
  return wire;
}

/**
 * A message (the joined data, starting with its opcode) -> one wire message per frame.
 * @param {ArrayLike<number>} message
 * @returns {Uint8Array[]}
 */
export function encodeMessage(message) {
  const data = toBytes(message);
  if (data.length < 2) throw new FramingError('a message starts with a two-byte opcode', 'length');
  const count = Math.ceil(data.length / MAX_FRAME_DATA);
  if (count > MAX_FRAMES) throw new FramingError(`message of ${data.length} bytes needs ${count} frames, at most ${MAX_FRAMES}`, 'count');
  return Array.from({ length: count }, (_, index) => encodeFrame({
    count,
    index,
    data: data.subarray(index * MAX_FRAME_DATA, (index + 1) * MAX_FRAME_DATA),
  }));
}

/**
 * One complete wire message (F0 … F7) -> its frame. Throws a FramingError for anything that does not fit.
 * @param {ArrayLike<number>} wire
 * @returns {Frame}
 */
export function decodeFrame(wire) {
  const n = wire.length;
  if (n === 0 || wire[0] !== 0xf0) throw new FramingError('message does not start with F0', 'start');
  if (wire[n - 1] !== 0xf7) throw new FramingError('message does not end with F7', 'end');
  const halves = n - 2;
  for (let i = 1; i < n - 1; i++) {
    if (!(wire[i] >= 0 && wire[i] <= 15)) throw new FramingError(`byte ${i} (${hex(wire[i] & 255)}) is not a half-byte`, 'half-byte');
  }
  if (halves % 2) throw new FramingError('message has an odd number of half-bytes', 'odd');
  const frame = new Uint8Array(halves / 2);
  for (let i = 0; i < frame.length; i++) frame[i] = (wire[1 + 2 * i] << 4) | wire[2 + 2 * i];
  if (frame.length < 4) throw new FramingError('frame is shorter than its header', 'header');
  const expected = crc8(frame.subarray(1));
  if (expected !== frame[0]) throw new FramingError(`CRC is ${hex(frame[0])}, expected ${hex(expected)}`, 'crc');
  const [, count, index, length] = frame;
  if (length !== frame.length - 4) throw new FramingError(`length byte says ${length}, frame carries ${frame.length - 4}`, 'length');
  if (length > MAX_FRAME_DATA) throw new FramingError(`${length} data bytes in one frame, at most ${MAX_FRAME_DATA}`, 'length');
  if (length === 0) throw new FramingError('frame carries no data', 'length');
  if (count === FORBIDDEN_COUNT) throw new FramingError('frame has count FF: firmware data, not part of the editor protocol', 'never-send');
  if (count === 0) throw new FramingError('frame has count 0', 'count');
  if (index >= count) throw new FramingError(`index ${index} is outside a message of ${count} frames`, 'index');
  return { count, index, data: frame.slice(4) };
}

/**
 * @typedef {object} AssemblerResult
 * @property {Uint8Array | null} message a complete message, when this frame finished one
 * @property {FramingError | null} error set when this frame showed that a transfer is broken
 * @property {boolean} ended true when the frame was the last one of its transfer (index = count - 1), complete or not
 */

/**
 * Joins frames into messages (specification section 3: reject a transfer with a changing count, or a missing,
 * repeated or out-of-range index). A broken transfer is dropped as a whole and reported; a frame with index 0
 * always starts a new transfer.
 */
export class Assembler {
  constructor() {
    /** @type {{ count: number, parts: Uint8Array[] } | null} */
    this.open = null;
    /** True after an error, until a frame with index 0 arrives: the rest of the broken transfer is skipped. */
    this.skipping = false;
  }

  /** Forget an unfinished transfer. */
  reset() {
    this.open = null;
    this.skipping = false;
  }

  /** @returns {{ received: number, count: number } | null} progress of the unfinished transfer */
  get progress() {
    return this.open ? { received: this.open.parts.length, count: this.open.count } : null;
  }

  /**
   * @param {Frame} frame
   * @returns {AssemblerResult}
   */
  push(frame) {
    const ended = frame.index === frame.count - 1;
    /** @type {FramingError | null} */
    let error = null;
    if (frame.index === 0) {
      if (this.open) {
        error = new FramingError(`unfinished message: ${this.open.parts.length} of ${this.open.count} parts, then a new message began`, 'unfinished');
      }
      this.open = { count: frame.count, parts: [] };
      this.skipping = false;
    } else if (!this.open) {
      // Report the start of a broken transfer once, then skip its remaining frames quietly.
      if (!this.skipping) error = new FramingError(`part ${frame.index} arrived without part 0`, 'missing-start');
      this.skipping = !ended;
      return { message: null, error, ended };
    } else if (frame.count !== this.open.count) {
      error = new FramingError(`count changed from ${this.open.count} to ${frame.count}`, 'count-changed');
    } else if (frame.index !== this.open.parts.length) {
      error = new FramingError(`part ${frame.index} arrived, expected part ${this.open.parts.length}`, frame.index < this.open.parts.length ? 'repeated' : 'missing');
    }
    if (error && frame.index !== 0) {
      this.open = null;
      this.skipping = !ended;
      return { message: null, error, ended };
    }
    const open = /** @type {{ count: number, parts: Uint8Array[] }} */ (this.open);
    open.parts.push(frame.data);
    if (open.parts.length < open.count) return { message: null, error, ended };
    this.open = null;
    const message = new Uint8Array(open.parts.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const part of open.parts) {
      message.set(part, at);
      at += part.length;
    }
    return { message, error, ended };
  }
}

/**
 * Frames in arrival order -> complete messages. Throws at the first broken or unfinished transfer.
 * @param {Frame[]} frames
 * @returns {Uint8Array[]}
 */
export function assemble(frames) {
  const assembler = new Assembler();
  const messages = [];
  for (const frame of frames) {
    const { message, error } = assembler.push(frame);
    if (error) throw error;
    if (message) messages.push(message);
  }
  const rest = assembler.progress;
  if (rest) throw new FramingError(`unfinished message: ${rest.received} of ${rest.count} parts`, 'unfinished');
  return messages;
}

/**
 * @typedef {object} MidiItem
 * @property {'sysex' | 'midi' | 'invalid'} type a complete System Exclusive message, another MIDI message, or
 *   bytes that are no MIDI message
 * @property {Uint8Array} bytes
 */

const midiDataLength = (status) => {
  if (status >= 0xf8) return 0; // real-time
  if (status >= 0xf0) return status === 0xf1 || status === 0xf3 ? 1 : status === 0xf2 ? 2 : 0;
  return (status & 0xe0) === 0xc0 ? 1 : 2; // program change and channel pressure carry one byte
};

/**
 * Cuts a stream of MIDI bytes into messages. WebMIDI delivers whole messages; other transports may deliver a
 * System Exclusive message in pieces or several messages at once, so the splitter keeps state between calls.
 * Running status is not accepted: data bytes without a status byte are reported as `invalid`.
 */
export class MidiSplitter {
  constructor() {
    /** @type {number[] | null} */
    this.pending = null;
    this.needed = 0;
    this.sysex = false;
  }

  reset() {
    this.pending = null;
    this.needed = 0;
    this.sysex = false;
  }

  /**
   * @param {ArrayLike<number>} bytes
   * @returns {MidiItem[]}
   */
  push(bytes) {
    /** @type {MidiItem[]} */
    const out = [];
    const invalid = [];
    const flushInvalid = () => {
      if (invalid.length) out.push({ type: 'invalid', bytes: Uint8Array.from(invalid.splice(0)) });
    };
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (!Number.isInteger(b) || b < 0 || b > 255) throw new TypeError(`element ${i} is not a byte: ${String(b)}`);
      if (b >= 0xf8) { // real-time bytes may appear anywhere, even inside another message
        flushInvalid();
        out.push({ type: 'midi', bytes: Uint8Array.of(b) });
      } else if (this.sysex) {
        const pending = /** @type {number[]} */ (this.pending);
        if (b === 0xf7) {
          pending.push(b);
          out.push({ type: 'sysex', bytes: Uint8Array.from(pending) });
          this.reset();
        } else if (b >= 0x80) { // a status byte cuts the System Exclusive message short
          out.push({ type: 'invalid', bytes: Uint8Array.from(pending) });
          this.reset();
          i--;
        } else {
          pending.push(b);
        }
      } else if (this.pending) {
        if (b >= 0x80) {
          out.push({ type: 'invalid', bytes: Uint8Array.from(this.pending) });
          this.reset();
          i--;
        } else {
          this.pending.push(b);
          if (--this.needed === 0) {
            out.push({ type: 'midi', bytes: Uint8Array.from(this.pending) });
            this.reset();
          }
        }
      } else if (b === 0xf0) {
        flushInvalid();
        this.pending = [b];
        this.sysex = true;
      } else if (b >= 0x80 && b !== 0xf7) {
        flushInvalid();
        const needed = midiDataLength(b);
        if (needed === 0) {
          out.push({ type: 'midi', bytes: Uint8Array.of(b) });
        } else {
          this.pending = [b];
          this.needed = needed;
        }
      } else {
        invalid.push(b);
      }
    }
    flushInvalid();
    return out;
  }
}

/**
 * The same frame with the two-byte Bluetooth LE MIDI header `80 80` in front.
 *
 * UNTESTED ON HARDWARE: the header is from a public source only (specification section 2, label SM); nothing
 * has been sent to this pedal over Bluetooth. Needs the explicit opt-in.
 * @param {Uint8Array} wire
 * @param {{ untestedOnHardware?: boolean }} [options]
 * @returns {Uint8Array}
 */
export function wrapForBluetooth(wire, options = {}) {
  if (options.untestedOnHardware !== true) {
    throw new Error('wrapForBluetooth is untested on hardware; pass { untestedOnHardware: true } to use it');
  }
  const out = new Uint8Array(wire.length + 2);
  out[0] = 0x80;
  out[1] = 0x80;
  out.set(wire, 2);
  return out;
}
