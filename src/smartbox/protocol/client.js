// The client: a conversation with the pedal that follows the rules of specification section 4.1.
//
//   1. One message in flight. Wait for the complete answer: every frame of the count, in order, each with a
//      valid CRC; for a write, the acknowledgement 14 08 00.
//   2. No complete answer to a read within the time limit: ask once more.
//   3. No acknowledgement within the time limit: do not repeat the write; send 12 43. If the acknowledgement
//      arrives with its answer, go on.
//   4. Still nothing: stop sending (state "stopped") and tell the application. Never keep sending into silence.
//
// The client is transport-agnostic: give it `send(bytes)` and call `receive(bytes)` with whatever arrives.
// Everything it sends passes the send guard on the finished bytes (guard.js).
//
// An acknowledgement only says the frame arrived (section 4), so the write methods read back what they changed.
// The pedal reports edits made on it by hand; the client turns them into events and keeps `shadow` current.
// What the pedal never reports (drum state, tuner and looper screen, the looper, master volume set by control
// change) is kept in `shadow` as the last value this client sent, or null while unknown.

import { hexBytes, sameBytes } from './bytes.js';
import { decodeFrame, Assembler, MidiSplitter, FramingError } from './framing.js';
import { guardedSender, encodeHostMessage } from './guard.js';
import { build, cc, parsePedalMessage, ProtocolError } from './messages.js';
import { indexCatalog } from './catalog.js';
import {
  CLONE_MODULE, SETTING_BY_KEY, SETTING_BY_TAG, FOOTSWITCH_SLOTS, JACK, SYNC_ON_DIVISION, NOTE_DIVISIONS, MODULES,
  presetLabel,
} from './constants.js';

/** The pedal answered nothing; the client has stopped sending (rule 4). */
export class PedalSilentError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'PedalSilentError';
  }
}
/** A call on a client that has stopped. Reopen the port, then call `resume()`. */
export class ClientStoppedError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ClientStoppedError';
  }
}
/** A write got no acknowledgement although the pedal still answers reads. Whether it was applied is unknown: read back. */
export class NotAcknowledgedError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'NotAcknowledgedError';
  }
}
/** A read-back did not show what was written. */
export class VerifyError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'VerifyError';
  }
}

/** Time limits in milliseconds. */
export const DEFAULT_TIMEOUTS = Object.freeze({
  /** complete answer to a read (rule 2) */
  read: 1000,
  /** acknowledgement of a write (rule 3); normally there within 1 ms, about 110 ms for a save (section 9) */
  ack: 1000,
  /** pause before a read is asked again */
  retryDelay: 500,
  /** how long after the answer to the rule-3 check a late acknowledgement still counts as "arrived with it" */
  lateAck: 50,
  /**
   * pause between the acknowledgement of a save or rename and the first read-back. The pedal acknowledges a save
   * before it stores it: a stored read 53 ms after the acknowledgement still held the old preset, one at 81 ms the
   * new one (docs/editor-hardware-test.md, restore run 2; specification section 9). 150 ms is about twice that
   */
  storeSettle: 150,
  /**
   * pause before the one further read when the first read after a save or rename does not show it yet; only a
   * second read that still differs is a failure
   */
  storeRetry: 150,
  /**
   * pause between the acknowledgement of a copy and its read-back. A copy is stored when it is acknowledged: a
   * read 53 ms after the acknowledgement held the copy, three runs out of three (docs/editor-hardware-test.md)
   */
  copySettle: 50,
  /** pause after a control change, which the pedal does not acknowledge */
  controlChange: 50,
  /** quiet time after a report before the client reads again on its own, so that it does not send into a run of reports */
  follow: 50,
  /**
   * how long after the client gave up waiting for an answer that answer still counts as its own when it arrives
   * after all (section 4.1: an answer was seen 1.5 s late, after the client had asked again). Within this time it
   * is a `lateAnswer`; later, or without a question of this client behind it, it is somebody else's traffic
   */
  lateAnswer: 10000,
});

const OP_READ_CURRENT = 0x1243;
/** What the pedal sends only in answer to a read (`live` also when it pushes a live buffer by itself). */
const ANSWER_TYPES = new Set(['currentPreset', 'live', 'settings', 'names', 'stored', 'irNames', 'cloneNames']);
const clone = (value) => (value == null ? value : JSON.parse(JSON.stringify(value)));
const sameFloat = (a, b) => Math.fround(a) === Math.fround(b);
/**
 * Puts a value into one parameter slot of a live buffer, and only there: module and parameter must be whole
 * numbers that name an existing slot of the lists the buffer was decoded into. Anything else (a number outside
 * the lists, or a key such as "__proto__") changes nothing.
 * @param {import('./messages.js').Preset} live @param {unknown} module @param {unknown} parameter @param {number} value
 * @returns {boolean} whether the slot was written
 */
function storeSlot(live, module, parameter, value) {
  if (typeof module !== 'number' || typeof parameter !== 'number' || typeof value !== 'number') return false;
  if (!Number.isInteger(module) || !Number.isInteger(parameter) || !Array.isArray(live.values)) return false;
  if (module < 0 || module >= live.values.length) return false;
  const slots = live.values[module];
  if (!Array.isArray(slots) || parameter < 0 || parameter >= slots.length) return false;
  slots[parameter] = value;
  return true;
}
/** Two presets hold the same sound; section 0004, which only a stored preset has, is left out. */
const samePreset = (a, b) => {
  const keys = (p) => Object.keys(p).filter((k) => k !== 'section4').sort();
  return JSON.stringify(keys(a)) === JSON.stringify(keys(b)) && keys(a).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
};

/**
 * @typedef {object} Shadow what the client knows about the pedal; null means not known yet
 * @property {number | null} currentPreset
 * @property {import('./messages.js').Preset | null} live the live buffer as last read, with later reports applied
 * @property {boolean | null} dirty the current preset has unsaved changes (from 12 45)
 * @property {boolean} liveStale a report said the live buffer changed and it has not been read again yet
 * @property {import('./messages.js').Settings | null} settings as last read; the pedal does not report changes
 * @property {string[] | null} names
 * @property {number | null} masterVolume last value read, or sent by control change 6 (never reported)
 * @property {{ editorOpen: boolean | null, playing: boolean | null, rhythm: number | null, volume: number | null }} drums
 *   last values sent by control change (never reported, in no read)
 * @property {boolean | null} tunerOpen last value sent by control change 58
 * @property {boolean | null} looperOpen last value sent by control change 59
 * @property {{ lastSent: 'record' | 'play' | 'stop' | 'delete' | null, recordVolume: number | null, playVolume: number | null, placement: 'pre' | 'post' | null }} looper
 *   what this client last sent to the looper (control changes 60-67). Never reported and in no read: `lastSent`
 *   is the last command, not the looper's state, which also depends on what is done on the pedal
 */

export class SmartBoxClient {
  /**
   * @param {object} options
   * @param {(bytes: Uint8Array) => unknown} options.send hands wire bytes to the transport
   * @param {import('./catalog.js').Catalog} [options.catalog] effect catalogue, for range checks and Sync handling
   * @param {Partial<typeof DEFAULT_TIMEOUTS>} [options.timeouts]
   * @param {{ setTimeout: Function, clearTimeout: Function }} [options.timers] for tests
   * @param {boolean} [options.follow] read the live buffer or the names again when the pedal says they changed (default true)
   */
  constructor({ send, catalog, timeouts, timers, follow = true }) {
    this._send = guardedSender(send);
    this.catalog = catalog ? indexCatalog(catalog) : null;
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...timeouts };
    this._timers = timers ?? { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (id) => clearTimeout(id) };
    this.follow = follow;
    this._splitter = new MidiSplitter();
    this._assembler = new Assembler();
    /** @type {Map<string, Set<Function>>} */
    this._listeners = new Map();
    /** @type {null | { kind: 'read' | 'write', opcode: number, done: Function, reports: import('./messages.js').PedalMessage[], broken: boolean, ackSeen: boolean, wantAck: boolean }} */
    this._pending = null;
    this._tail = Promise.resolve();
    this._queued = 0;
    /** @type {string | null} */
    this._stopReason = null;
    this._refresh = { live: false, names: false };
    this._followTimer = null;
    /**
     * Answers this client stopped waiting for and that may still arrive (section 4.1): one entry per message that
     * ran into its time limit with nothing received, `key` being the read's opcode or 'ack'. Each entry excuses
     * one late answer and lapses after `timeouts.lateAnswer`.
     * @type {{ key: number | 'ack', timer: unknown }[]}
     */
    this._owed = [];
    /**
     * Counters for diagnosis; `lateAcks`, `retriedReads`, `lateAnswers` and `strays` show how often section 4.1
     * was needed. `lateAnswers`: answers to this client's own messages that came after it had stopped waiting.
     */
    this.stats = { sent: 0, lateAcks: 0, retriedReads: 0, strays: 0, framingErrors: 0, lateAnswers: 0 };
    /** @type {Shadow} */
    this.shadow = {
      currentPreset: null,
      live: null,
      dirty: null,
      liveStale: false,
      settings: null,
      names: null,
      masterVolume: null,
      drums: { editorOpen: null, playing: null, rhythm: null, volume: null },
      tunerOpen: null,
      looperOpen: null,
      looper: { lastSent: null, recordVolume: null, playVolume: null, placement: null },
    };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Events

  /**
   * Events:
   * - `report` (message): every message the pedal sent on its own, parsed; also emitted under its own type
   *   (`presetSelected`, `changed`, `dirty`, `parameter`, `module`, `moduleMask`, `effect`, `chain`, `footswitch`,
   *   `presetVolume`, `tempo`, `syncChanged`, `live`). The second argument is `{ duringWrite }`: true when the
   *   report came between a write of this client and its acknowledgement
   * - `shadow` (shadow): the shadow changed
   * - `stray` ({ status }): an acknowledgement nobody waited for, such as `14 08 01` after the port was opened.
   *   With status 0 and no write of this client behind it, another program is writing to the pedal
   * - `lateAnswer` ({ kind: 'read' | 'ack', opcode, type }): the answer to a message of this client arrived after
   *   the client had stopped waiting for it (it asked again, or gave the write up). Expected now and then
   *   (section 4.1); it is ignored, changes nothing, and is not emitted as `report` or `stray`. An answer to a
   *   read this client never sent is still a `report` with the answer's type (`currentPreset`, `settings`,
   *   `names`, `stored`, `irNames`, `cloneNames`, `live`): somebody else's traffic
   * - `framingError` (error), `protocolError` (error, bytes): something arrived that could not be used
   * - `stopped` ({ reason }): the pedal went silent and the client stopped sending
   * - `followError` (error): reading again after a report failed
   * @param {string} event @param {Function} listener
   * @returns {() => void} removes the listener
   */
  on(event, listener) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    /** @type {Set<Function>} */ (this._listeners.get(event)).add(listener);
    return () => this.off(event, listener);
  }

  /** @param {string} event @param {Function} listener */
  off(event, listener) {
    this._listeners.get(event)?.delete(listener);
  }

  _emit(event, ...args) {
    for (const listener of Array.from(this._listeners.get(event) ?? [])) {
      try {
        listener(...args);
      } catch (error) {
        // A listener's failure must not break the conversation with the pedal.
        if (event !== 'listenerError') this._emit('listenerError', error);
      }
    }
  }

  /** 'ready', 'busy' (a message is in flight or queued) or 'stopped'. */
  get state() {
    if (this._stopReason) return 'stopped';
    return this._queued > 0 ? 'busy' : 'ready';
  }

  /** Why the client stopped, or null. */
  get stopReason() {
    return this._stopReason;
  }

  /**
   * Leave the stopped state. Call it only after the cause is dealt with: the observed silence ended when no
   * program had the MIDI port open for some seconds (specification section 4.1).
   */
  resume() {
    this._stopReason = null;
    this._assembler.reset();
    this._splitter.reset();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Receiving

  /**
   * Feed the client what arrived from the pedal: one or more MIDI messages, or pieces of them.
   * @param {ArrayLike<number>} bytes
   */
  receive(bytes) {
    for (const item of this._splitter.push(bytes)) {
      if (item.type !== 'sysex') continue; // the pedal's editor traffic is System Exclusive only
      let frame;
      try {
        frame = decodeFrame(item.bytes);
      } catch (error) {
        this._framingError(/** @type {FramingError} */ (error));
        continue;
      }
      const { message, error, ended } = this._assembler.push(frame);
      if (error) this._framingError(error);
      if (message) this._onMessage(message);
      else if (ended && this._pending?.broken && this._pending.kind === 'read') {
        // The broken transfer is over: no need to wait for the time limit before asking again.
        this._pending.done({ ok: false, reason: 'incomplete answer' });
      }
    }
  }

  /** The client gave up waiting for an answer to its own message: one late answer of that kind is excused. */
  _owe(key) {
    const entry = { key, timer: null };
    entry.timer = this._timers.setTimeout(() => {
      const at = this._owed.indexOf(entry);
      if (at >= 0) this._owed.splice(at, 1);
    }, this.timeouts.lateAnswer);
    // a real timer must not keep a program alive only to forget an answer that never came
    /** @type {any} */ (entry.timer)?.unref?.();
    this._owed.push(entry);
  }

  /** Takes one excused late answer of this kind off the list. @returns {boolean} whether there was one */
  _settleOwed(key) {
    const at = this._owed.findIndex((entry) => entry.key === key);
    if (at < 0) return false;
    this._timers.clearTimeout(this._owed[at].timer);
    this._owed.splice(at, 1);
    return true;
  }

  _lateAnswer(kind, opcode, type) {
    this.stats.lateAnswers++;
    this._emit('lateAnswer', { kind, opcode, type });
  }

  _framingError(error) {
    this.stats.framingErrors++;
    if (this._pending) this._pending.broken = true;
    this._emit('framingError', error);
  }

  /** @param {Uint8Array} data */
  _onMessage(data) {
    let parsed;
    try {
      parsed = parsePedalMessage(data);
    } catch (error) {
      this._emit('protocolError', error, data);
      const pending = this._pending;
      if (pending && pending.kind === 'read' && ((data[0] << 8) | data[1]) === pending.opcode) pending.done({ ok: false, error });
      return;
    }
    const pending = this._pending;
    if (parsed.type === 'ack') {
      if (parsed.status === 0 && pending && pending.wantAck && !pending.ackSeen) {
        this._settleOwed('ack'); // the held acknowledgement the rule-3 check waits for
        pending.ackSeen = true;
      } else if (parsed.status === 0 && this._settleOwed('ack')) {
        // The acknowledgement of a write this client gave up on, later than the rule-3 check allows for. It is
        // that write's, not the one now waiting: acknowledgements carry nothing that says which write they
        // answer, and they come in order. Taking it for the waiting write would let a write that was never
        // applied count as done. The waiting write goes on waiting for its own.
        if (pending && pending.kind === 'write') pending.tookEarlierAck = true;
        this._lateAnswer('ack', 0x1408, 'ack');
      } else if (parsed.status === 0 && pending && pending.kind === 'write') {
        pending.done({ ok: true, reports: pending.reports });
      } else {
        // 14 08 01 arrives about 0.3 s after the port is opened (section 4.1). It is never taken as the
        // acknowledgement of a write: only status 0 means "accepted".
        this.stats.strays++;
        this._emit('stray', { status: parsed.status });
      }
      return;
    }
    if (pending && pending.kind === 'read' && ((data[0] << 8) | data[1]) === pending.opcode && parsed.type !== 'presetSelected') {
      pending.done({ ok: true, message: parsed, data });
      return;
    }
    // An answer nobody waits for (any more). When this client asked for it and gave up waiting, it is its own
    // late answer (section 4.1): dropped quietly, and never applied, since a newer answer has been used since.
    // The pedal's own report of a preset change shares the opcode 12 43 and is not an answer.
    if (ANSWER_TYPES.has(parsed.type) && this._settleOwed((data[0] << 8) | data[1])) {
      this._lateAnswer('read', (data[0] << 8) | data[1], parsed.type);
      return;
    }
    const duringWrite = !!pending && pending.kind === 'write';
    if (duringWrite) /** @type {NonNullable<typeof pending>} */ (pending).reports.push(parsed);
    this._onReport(parsed, { duringWrite });
  }

  /**
   * @param {import('./messages.js').PedalMessage} report
   * @param {{ duringWrite: boolean }} context
   */
  _onReport(report, context) {
    const { shadow } = this;
    const live = shadow.live;
    let wantLive = false;
    let wantNames = false;
    switch (report.type) {
      case 'presetSelected':
        shadow.currentPreset = report.index;
        shadow.dirty = false;
        wantLive = true;
        break;
      case 'changed':
        if (report.domain === 1) wantLive = true;
        else if (report.domain === 2) wantNames = true;
        break;
      case 'dirty':
        shadow.dirty = report.dirty;
        break;
      case 'parameter':
        if (live) storeSlot(live, report.module, report.parameter, report.value);
        break;
      case 'module':
        if (live) live.enabledMask = report.on ? (live.enabledMask | (1 << report.module)) >>> 0 : (live.enabledMask & ~(1 << report.module)) >>> 0;
        break;
      case 'moduleMask':
        if (live) live.enabledMask = report.mask;
        break;
      case 'effect':
        if (live) live.effects[report.module] = report.effect;
        wantLive = true; // the new effect's parameters come up with their defaults
        break;
      case 'chain':
        if (live) live.chain = report.order.slice();
        break;
      case 'footswitch':
        if (live) {
          const mask = live.footswitchMasks[report.footswitch];
          live.footswitchMasks[report.footswitch] = report.assigned ? (mask | (1 << report.module)) >>> 0 : (mask & ~(1 << report.module)) >>> 0;
        }
        break;
      case 'presetVolume':
        if (live) live.volume = report.volume;
        break;
      case 'tempo':
        if (live) live.bpm = report.bpm;
        break;
      case 'syncChanged':
        wantLive = true; // the governed Time or Rate value changes at that moment
        break;
      case 'live':
        // A live buffer nobody asked for. A public source handles this case; it was not seen on this pedal.
        shadow.live = report.preset;
        shadow.liveStale = false;
        break;
      default:
        break; // answers that nobody waits for any more (a late answer after a time limit) carry no news
    }
    if (wantLive) shadow.liveStale = true;
    this._emit('report', report, context);
    this._emit(report.type, report, context);
    this._emit('shadow', shadow);
    // What follows a write of this client is read back by the method that sent the write.
    if (this.follow && !context.duringWrite && (wantLive || wantNames)) {
      this._refresh.live ||= wantLive;
      this._refresh.names ||= wantNames;
      this._scheduleRefresh();
    }
  }

  /** Reads again what reports marked as changed, once the pedal has been quiet for a moment and no call is under way. */
  _scheduleRefresh() {
    if (this._followTimer !== null) this._timers.clearTimeout(this._followTimer);
    this._followTimer = null;
    if (this._queued > 0 || this._stopReason || !(this._refresh.live || this._refresh.names)) return;
    this._followTimer = this._timers.setTimeout(() => {
      this._followTimer = null;
      this._refreshNow();
    }, this.timeouts.follow);
  }

  _refreshNow() {
    if (this._queued > 0 || this._stopReason || !(this._refresh.live || this._refresh.names)) return;
    const want = { ...this._refresh };
    this._refresh = { live: false, names: false }; // cleared first, so that a failing read is not repeated for ever
    this._run(async () => {
      if (want.live) await this._readLiveChecked();
      if (want.names) await this._readNames();
    }).catch((error) => this._emit('followError', error));
  }

  // -------------------------------------------------------------------------------------------------------------
  // Sending: one operation at a time, one message in flight

  /**
   * Runs `operation` when every earlier one has finished.
   * @template T
   * @param {() => Promise<T>} operation
   * @returns {Promise<T>}
   */
  _run(operation) {
    this._queued++;
    const start = () => {
      if (this._stopReason) throw new ClientStoppedError(`the client has stopped (${this._stopReason}); nothing is sent until resume() is called`);
      return operation();
    };
    const result = this._tail.then(start, start);
    this._tail = result.then(() => {}, () => {}).then(() => {
      this._queued--;
      this._scheduleRefresh();
    });
    return result;
  }

  _delay(ms) {
    return new Promise((resolve) => {
      this._timers.setTimeout(resolve, ms);
    });
  }

  /**
   * Sends wire bytes and waits until `done` is called or the time limit passes.
   * @returns {Promise<any>}
   */
  _sendAndWait(wire, { kind, opcode, limit, confirm = false, wantAck = false }) {
    if (this._stopReason) return Promise.reject(new ClientStoppedError(`the client has stopped (${this._stopReason})`));
    if (this._pending) return Promise.reject(new Error('internal error: a message is already in flight'));
    return new Promise((resolve, reject) => {
      let timer = null;
      const pending = {
        kind,
        opcode,
        reports: [],
        broken: false,
        ackSeen: false,
        tookEarlierAck: false,
        wantAck,
        done: (result) => {
          if (this._pending !== pending) return;
          this._pending = null;
          if (timer !== null) this._timers.clearTimeout(timer);
          resolve({ reports: pending.reports, ...result, ackSeen: pending.ackSeen });
        },
      };
      this._pending = pending;
      timer = this._timers.setTimeout(() => {
        // The answer may still be on its way, so one late answer of this kind is excused. Also when a framing
        // error was seen meanwhile: it may have come from other traffic on the port, and the client cannot tell
        // (an excused answer that never comes only lapses after `timeouts.lateAnswer`). Not for a write whose
        // acknowledgement was taken for an earlier write's: one acknowledgement did come after it, so owing
        // another would make each following write's acknowledgement look late in turn.
        if (!pending.tookEarlierAck) this._owe(kind === 'write' ? 'ack' : opcode);
        pending.done({ ok: false, reason: pending.broken ? 'incomplete answer' : 'no answer' });
      }, limit);
      try {
        this._send(wire, { confirm });
        this.stats.sent++;
      } catch (error) {
        this._pending = null;
        this._timers.clearTimeout(timer);
        reject(error);
      }
    });
  }

  _stop(reason) {
    this._stopReason = reason;
    this._emit('stopped', { reason });
  }

  /**
   * One read request and its answer (rules 1, 2 and 4).
   * @param {Uint8Array} message
   * @returns {Promise<import('./messages.js').PedalMessage>}
   */
  async _read(message) {
    return (await this._readAsking(message)).message;
  }

  /**
   * `_read`, and with `wantAck` also whether a held acknowledgement arrived during any of the attempts (the
   * rule-3 check). `stop` gives the reason and the error when both attempts get no complete answer.
   * @param {Uint8Array} message
   * @param {{ wantAck?: boolean, stop?: { reason: string, message: string } }} [options]
   * @returns {Promise<{ message: import('./messages.js').PedalMessage, ackSeen: boolean }>}
   */
  async _readAsking(message, { wantAck = false, stop } = {}) {
    const wire = encodeHostMessage(message);
    const opcode = (message[0] << 8) | message[1];
    const what = hexBytes(message);
    let ackSeen = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt === 1) {
        this.stats.retriedReads++;
        await this._delay(this.timeouts.retryDelay);
        this._assembler.reset();
      }
      const result = await this._sendAndWait(wire, { kind: 'read', opcode, limit: this.timeouts.read, wantAck: wantAck && !ackSeen });
      ackSeen ||= result.ackSeen;
      if (result.ok) return { message: result.message, ackSeen };
      if (result.error) throw result.error; // a complete answer that does not fit the specification: asking again would not help
    }
    this._stop(stop?.reason ?? `no complete answer to ${what}, asked twice`);
    throw new PedalSilentError(stop?.message ?? `no complete answer to ${what} after asking twice; the client has stopped sending`);
  }

  /**
   * One write and its acknowledgement (rules 1, 3 and 4).
   * @param {Uint8Array} message
   * @param {{ confirm?: boolean }} [options]
   * @returns {Promise<{ reports: import('./messages.js').PedalMessage[], late: boolean }>}
   */
  async _write(message, options = {}) {
    const wire = encodeHostMessage(message, options);
    const what = hexBytes(message);
    const result = await this._sendAndWait(wire, { kind: 'write', opcode: 0x1408, limit: this.timeouts.ack, confirm: options.confirm === true });
    if (result.ok) return { reports: result.reports, late: false };
    // Rule 3: do not repeat the write. One 12 43 read shows whether the pedal still answers; a held
    // acknowledgement arrives together with its answer. The check is a read like any other: asked once more when
    // its answer is lost or broken (rule 2, section 4.1), and only two failures stop the client.
    let check;
    try {
      check = await this._readAsking(build.readCurrentPreset(), {
        wantAck: true,
        stop: {
          reason: `no acknowledgement for ${what} and no answer to 12 43`,
          message: `no acknowledgement for ${what} and no answer to the 12 43 check, asked twice; the client has stopped sending`,
        },
      });
    } catch (error) {
      // A complete answer that does not fit the specification: the pedal answers, the write stays unconfirmed.
      if (!(error instanceof ProtocolError)) throw error;
      throw new NotAcknowledgedError(`no acknowledgement for ${what}, and the 12 43 check got an answer that does not fit (${error.message}); whether it was applied is unknown, read back before going on`);
    }
    if (check.message.type === 'currentPreset') this.shadow.currentPreset = check.message.index;
    let acknowledged = check.ackSeen;
    if (!acknowledged) {
      // The acknowledgement may come a moment after the answer instead of before it.
      const wait = await this._sendNothingAndWaitForAck(this.timeouts.lateAck);
      acknowledged = wait;
    }
    if (acknowledged) {
      this.stats.lateAcks++;
      return { reports: result.reports ?? [], late: true };
    }
    throw new NotAcknowledgedError(`no acknowledgement for ${what}, although the pedal answers; whether it was applied is unknown, read back before going on`);
  }

  _sendNothingAndWaitForAck(limit) {
    return new Promise((resolve) => {
      let timer = null;
      const pending = {
        kind: /** @type {'read'} */ ('read'),
        opcode: -1,
        reports: [],
        broken: false,
        ackSeen: false,
        wantAck: true,
        done: () => {
          if (this._pending !== pending) return;
          this._pending = null;
          if (timer !== null) this._timers.clearTimeout(timer);
          resolve(pending.ackSeen);
        },
      };
      // `ackSeen` is set by _onMessage; poll it through a setter so that the wait ends at once.
      let seen = false;
      Object.defineProperty(pending, 'ackSeen', {
        get: () => seen,
        set: (value) => {
          seen = value;
          if (value) pending.done();
        },
      });
      this._pending = pending;
      timer = this._timers.setTimeout(() => pending.done(), limit);
    });
  }

  /** @param {Uint8Array | Uint8Array[]} messages three-byte control changes @param {number} [pause] @param {{ confirm?: boolean }} [options] */
  async _controlChange(messages, pause = this.timeouts.controlChange, options = {}) {
    for (const bytes of Array.isArray(messages) ? messages : [messages]) {
      this._send(bytes, { confirm: options.confirm === true });
      this.stats.sent++;
    }
    if (pause > 0) await this._delay(pause);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Reads

  async _readCurrent() {
    const answer = await this._read(build.readCurrentPreset());
    if (answer.type !== 'currentPreset') throw new ProtocolError('12 43 was answered with something else');
    this.shadow.currentPreset = answer.index;
    return answer.index;
  }

  /**
   * 12 43, 12 41, 12 43: the live buffer is accepted only when both indexes agree (specification section 5).
   * @returns {Promise<{ index: number, live: import('./messages.js').Preset }>}
   */
  async _readLiveChecked() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await this._readCurrent();
      const answer = await this._read(build.readLive());
      const after = await this._readCurrent();
      if (answer.type !== 'live') throw new ProtocolError('12 41 was answered with something else');
      if (before !== after) continue; // the preset changed under the read
      this.shadow.live = answer.preset;
      this.shadow.liveStale = false;
      this._refresh.live = false;
      this._emit('shadow', this.shadow);
      return { index: after, live: clone(answer.preset) };
    }
    throw new VerifyError('the current preset changed three times while the live buffer was being read');
  }

  async _readSettings() {
    const answer = await this._read(build.readSettings());
    if (answer.type !== 'settings') throw new ProtocolError('12 10 was answered with something else');
    this.shadow.settings = answer.settings;
    if (typeof answer.settings.values.masterVolume === 'number') this.shadow.masterVolume = answer.settings.values.masterVolume;
    this._emit('shadow', this.shadow);
    return answer.settings;
  }

  async _readNames() {
    const answer = await this._read(build.readNames());
    if (answer.type !== 'names') throw new ProtocolError('12 40 was answered with something else');
    this.shadow.names = answer.names;
    this._refresh.names = false;
    this._emit('shadow', this.shadow);
    return answer.names;
  }

  async _readStored(index) {
    const answer = await this._read(build.readStored(index));
    if (answer.type !== 'stored') throw new ProtocolError('12 4F was answered with something else');
    return { name: answer.name, preset: answer.preset };
  }

  /** The index of the current preset (`12 43`). @returns {Promise<number>} */
  readCurrentPreset() {
    return this._run(() => this._readCurrent());
  }

  /** The global settings (`12 10`). @returns {Promise<import('./messages.js').Settings>} */
  readSettings() {
    return this._run(async () => clone(await this._readSettings()));
  }

  /** The names of all 100 presets (`12 40`). @returns {Promise<string[]>} */
  readNames() {
    return this._run(async () => (await this._readNames()).slice());
  }

  /** The live buffer with the preset it belongs to (`12 43`, `12 41`, `12 43`). */
  readLive() {
    return this._run(() => this._readLiveChecked());
  }

  /** A stored preset (`12 4F`). @param {number} index 0-99 */
  readStored(index) {
    return this._run(() => this._readStored(index));
  }

  /** The names of the user IR slots (`12 20`). The meaning of `flags` (one byte per slot) is unknown. */
  readIrNames() {
    return this._run(async () => {
      const answer = await this._read(build.readIrNames());
      if (answer.type !== 'irNames') throw new ProtocolError('12 20 was answered with something else');
      return { flags: answer.flags, names: answer.names };
    });
  }

  /** The names of the Clone slots (`12 24`). The meaning of `flags` (one byte per slot) is unknown. */
  readCloneNames() {
    return this._run(async () => {
      const answer = await this._read(build.readCloneNames());
      if (answer.type !== 'cloneNames') throw new ProtocolError('12 24 was answered with something else');
      return { flags: answer.flags, names: answer.names };
    });
  }

  /** Everything an editor needs at the start: current preset, live buffer, settings and names. */
  readAll() {
    return this._run(async () => {
      const { index, live } = await this._readLiveChecked();
      const settings = clone(await this._readSettings());
      const names = (await this._readNames()).slice();
      return { index, live, settings, names };
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Live writes, each read back unless `readBack: false`

  /**
   * A live write followed by a read of the live buffer and a check.
   * @param {Uint8Array} message
   * @param {{ readBack?: boolean }} options
   * @param {(live: import('./messages.js').Preset) => string | null} check returns what is wrong, or null
   * @param {(live: import('./messages.js').Preset) => void} assume applies the change to the shadow when nothing is read back
   */
  async _liveWrite(message, options, check, assume) {
    const { reports } = await this._write(message);
    const mustRead = reports.some((r) => r.type === 'syncChanged');
    if (options.readBack === false && !mustRead) {
      if (this.shadow.live) assume(this.shadow.live);
      if (reports.some((r) => r.type === 'dirty' && r.dirty)) this.shadow.dirty = true;
      this._emit('shadow', this.shadow);
      return null;
    }
    const { live } = await this._readLiveChecked();
    const wrong = check(live);
    if (wrong) throw new VerifyError(`${hexBytes(message)} was acknowledged, but the live buffer shows ${wrong}`);
    return live;
  }

  /**
   * Select a preset (`11 43`), then read which preset is current and its live buffer. Selecting the current
   * preset reloads it and drops all unsaved changes.
   * @param {number} index 0-99
   */
  selectPreset(index) {
    return this._run(async () => {
      await this._write(build.selectPreset(index));
      const result = await this._readLiveChecked();
      if (result.index !== index) throw new VerifyError(`preset ${index} was selected, but the pedal says ${result.index} is current`);
      this.shadow.dirty = false;
      return result;
    });
  }

  /** A module on or off (`11 49`). @param {number} module 0-8 @param {boolean} on @param {{ readBack?: boolean }} [options] */
  setModule(module, on, options = {}) {
    const bit = (live) => ((live.enabledMask >>> module) & 1) === 1;
    return this._run(() => this._liveWrite(build.setModule(module, on), options,
      (live) => (bit(live) === on ? null : `${MODULES[module]} ${bit(live) ? 'on' : 'off'}`),
      (live) => { live.enabledMask = on ? (live.enabledMask | (1 << module)) >>> 0 : (live.enabledMask & ~(1 << module)) >>> 0; }));
  }

  /** The AMP uses Clone (true) or its factory models (false): `11 49` with module 9. @param {boolean} useClone @param {{ readBack?: boolean }} [options] */
  setAmpMode(useClone, options = {}) {
    const bit = (live) => ((live.enabledMask >>> CLONE_MODULE) & 1) === 1;
    return this._run(() => this._liveWrite(build.setAmpMode(useClone), options,
      (live) => (bit(live) === useClone ? null : `Clone ${bit(live) ? 'on' : 'off'}`),
      (live) => { live.enabledMask = useClone ? (live.enabledMask | (1 << CLONE_MODULE)) >>> 0 : (live.enabledMask & ~(1 << CLONE_MODULE)) >>> 0; }));
  }

  /**
   * Choose the effect of a module (`11 47`). The live buffer is always read afterwards: the new effect's
   * parameters come up with their defaults, and slots it does not use keep what they held.
   *
   * With a catalogue, the effect must be one of the module's. Without a catalogue, or for an effect number that
   * is not in it, pass `{ untestedOnHardware: true }`: only the catalogue's numbers were verified, and nothing
   * is known about what the pedal answers to, or does with, a number it does not know (specification section 4).
   * @param {number} module 0-9 @param {number} effect @param {{ untestedOnHardware?: boolean }} [options]
   */
  setEffect(module, effect, options = {}) {
    const message = build.setEffect(module, effect);
    if (options.untestedOnHardware !== true && !this.catalog?.effect(module, effect)) {
      return Promise.reject(new RangeError(this.catalog
        ? `effect number ${effect} is not in the catalogue for module ${module}; what the pedal does with a number it does not know is not established, pass { untestedOnHardware: true } to send it anyway`
        : 'without a catalogue the effect number cannot be checked; pass { untestedOnHardware: true } to send it anyway'));
    }
    return this._run(() => this._liveWrite(message, {},
      (live) => (live.effects[module] === effect ? null : `effect ${live.effects[module]} in module ${module}`), () => {}));
  }

  /**
   * The range a parameter accepts right now, from the catalogue: 0-10 (a note division) while its Sync switch is
   * on, otherwise the catalogue's range. Null when it cannot be told.
   * @returns {{ min: number, max: number, synced: boolean } | null}
   */
  _range(live, module, parameter) {
    const definition = this.catalog?.param(module, live.effects[module], parameter);
    if (!definition) return null;
    if (definition.sync != null && live.values[module][definition.sync] === 1) return { min: 0, max: NOTE_DIVISIONS.length - 1, synced: true };
    return { min: definition.min, max: definition.max, synced: false };
  }

  /**
   * Set one parameter of a module's current effect (`11 48`) and read it back. Resolves with
   * `{ requested, applied, clamped, live }`.
   *
   * The catalogue is checked first, and nothing is sent unless it passes. There is no opt-in past either check:
   * - the current effect must have the parameter. The pedal does not store a parameter number the effect lacks
   *   where it was written: it overwrites parameter 0 (specification 8.3). Without a catalogue the client cannot
   *   tell, so `setParameter` needs one;
   * - the value must be inside the parameter's range (0-10 while its Sync switch is on). The pedal clamps a
   *   value outside it at both ends and acknowledges it (8.3); the client refuses instead of sending a value
   *   that will not be the one applied. Clamp in the application if that is what you want.
   *
   * Writing a Sync switch changes the Time or Rate value it governs, so the live buffer is then always read.
   * `readBack: false` skips the read otherwise (for a slider that is being dragged): `applied` is then null.
   * @param {number} module 0-9 @param {number} parameter 0-7 @param {number} value
   * @param {{ readBack?: boolean }} [options]
   */
  setParameter(module, parameter, value, options = {}) {
    const message = build.setParameter(module, parameter, value);
    if (!this.catalog) {
      return Promise.reject(new RangeError('setParameter needs a catalogue: without one the client cannot tell whether the current effect has the parameter, and the pedal writes a parameter number the effect lacks into parameter 0'));
    }
    return this._run(() => this._setParameter(message, module, parameter, value, options));
  }

  async _setParameter(message, module, parameter, value, options) {
    const catalog = /** @type {NonNullable<typeof this.catalog>} */ (this.catalog);
    const known = this.shadow.live && !this.shadow.liveStale ? this.shadow.live : (await this._readLiveChecked()).live;
    const range = this._range(known, module, parameter);
    if (!range) {
      throw new RangeError(`the effect in module ${module} has no parameter ${parameter} in the catalogue; nothing was sent, because the pedal would overwrite parameter 0 with the value`);
    }
    if (!(value >= range.min && value <= range.max)) {
      throw new RangeError(`value ${value} is outside ${range.min} to ${range.max}${range.synced ? ' (note divisions, Sync is on)' : ''}; nothing was sent, because the pedal would clamp it`);
    }
    const governs = catalog.governedBy(module, known.effects[module], parameter).length > 0;
    const live = await this._liveWrite(message, { readBack: governs ? true : options.readBack }, () => null, (shadowLive) => {
      storeSlot(shadowLive, module, parameter, Math.fround(value));
    });
    const applied = live ? live.values[module][parameter] : null;
    return { requested: value, applied, clamped: applied !== null && !sameFloat(applied, value), live };
  }

  /**
   * Turn the Sync switch of a Time or Rate parameter on or off and set the value, in the order the pedal needs
   * (specification 8.3): the switch first, then the value, then a read of the live buffer.
   *
   * Turning Sync on makes the value a note division 0-10 (it comes up as 4); turning it off puts the catalogue's
   * default into the slot, not the value it held before. A switch that already has the state asked for is not
   * written: the pedal would only acknowledge it, and the value stays as it is (8.3). Needs a catalogue, which
   * names the switch.
   * @param {number} module @param {number} parameter the Time or Rate parameter, not the switch
   * @param {{ sync: boolean, value?: number }} change `value`: a note division 0-10 with sync on, a time or rate with sync off
   * @returns {Promise<{ sync: boolean, applied: number, live: import('./messages.js').Preset }>}
   */
  setSynced(module, parameter, { sync, value }) {
    if (typeof sync !== 'boolean') return Promise.reject(new TypeError('sync must be true or false'));
    return this._run(async () => {
      if (!this.catalog) throw new Error('setSynced needs a catalogue: it names the Sync switch of a parameter');
      let { live } = await this._readLiveChecked();
      const definition = this.catalog.param(module, live.effects[module], parameter);
      if (!definition || definition.sync == null) throw new RangeError(`parameter ${parameter} of the effect in module ${module} has no Sync switch`);
      const range = sync ? { min: 0, max: NOTE_DIVISIONS.length - 1 } : { min: definition.min, max: definition.max };
      if (value !== undefined && !(value >= range.min && value <= range.max)) throw new RangeError(`value ${value} is outside ${range.min} to ${range.max}`);
      const switched = (live.values[module][definition.sync] === 1) !== sync;
      const held = live.values[module][parameter];
      if (switched) await this._write(build.setParameter(module, definition.sync, sync ? 1 : 0));
      if (value !== undefined) await this._write(build.setParameter(module, parameter, value));
      if (switched || value !== undefined) ({ live } = await this._readLiveChecked());
      if ((live.values[module][definition.sync] === 1) !== sync) throw new VerifyError(`Sync was written as ${sync ? 'on' : 'off'}, but the live buffer shows the opposite`);
      const applied = live.values[module][parameter];
      const expected = value ?? (switched ? (sync ? SYNC_ON_DIVISION : definition.default) : held);
      if (!sameFloat(applied, expected)) throw new VerifyError(`after the Sync change the value reads ${applied}, expected ${expected}`);
      return { sync, applied, live };
    });
  }

  /** The order of the signal chain (`11 44`). @param {number[]} order @param {{ readBack?: boolean }} [options] */
  setChain(order, options = {}) {
    return this._run(() => this._liveWrite(build.setChain(order), options,
      (live) => (sameBytes(live.chain, order) ? null : `chain ${live.chain.join(' ')}`),
      (live) => { live.chain = Array.from(order); }));
  }

  /** The preset volume (`11 42`). @param {number} volume 0-100 @param {{ readBack?: boolean }} [options] */
  setPresetVolume(volume, options = {}) {
    return this._run(() => this._liveWrite(build.setPresetVolume(volume), options,
      (live) => (live.volume === volume ? null : `volume ${live.volume}`),
      (live) => { live.volume = volume; }));
  }

  /** The tempo (`11 42`). @param {number} bpm 40-260 @param {{ readBack?: boolean }} [options] */
  setTempo(bpm, options = {}) {
    return this._run(() => this._liveWrite(build.setTempo(bpm), options,
      (live) => (live.bpm === bpm ? null : `tempo ${live.bpm}`),
      (live) => { live.bpm = bpm; }));
  }

  /**
   * Assign a module to a footswitch for stomp mode, or remove it (`11 4D`).
   * @param {number} footswitch 0 left, 1 right @param {number} module 0-8 @param {boolean} assigned @param {{ readBack?: boolean }} [options]
   */
  assignFootswitch(footswitch, module, assigned, options = {}) {
    const bit = (live) => ((live.footswitchMasks[footswitch] >>> module) & 1) === 1;
    return this._run(() => this._liveWrite(build.assignFootswitch(footswitch, module, assigned), options,
      (live) => (bit(live) === assigned ? null : `module ${module} ${bit(live) ? 'assigned' : 'not assigned'}`),
      (live) => {
        const mask = live.footswitchMasks[footswitch];
        live.footswitchMasks[footswitch] = assigned ? (mask | (1 << module)) >>> 0 : (mask & ~(1 << module)) >>> 0;
      }));
  }

  // -------------------------------------------------------------------------------------------------------------
  // Persistent writes. Each needs { confirm: true }: the application must have asked the user.

  /**
   * Write a global setting (`11 11`), then read the settings and check. PERSISTENT: survives a power cycle.
   * The pedal sends no report for a settings change.
   * @param {string | number} setting key (see SETTINGS) or tag
   * @param {number} value
   * @param {{ confirm: true }} options
   * @returns {Promise<import('./messages.js').Settings>}
   */
  writeSetting(setting, value, options) {
    let message;
    try {
      message = build.setSetting(setting, value, options);
    } catch (error) {
      return Promise.reject(error);
    }
    const definition = /** @type {import('./constants.js').SettingDefinition} */ (typeof setting === 'number' ? SETTING_BY_TAG.get(setting) : SETTING_BY_KEY.get(setting));
    return this._run(async () => {
      await this._write(message, { confirm: true });
      const settings = await this._readSettings();
      if (settings.values[definition.key] !== value) throw new VerifyError(`${definition.key} was written as ${value}, but reads ${settings.values[definition.key]}`);
      return clone(settings);
    });
  }

  async _needJack(type, what, options) {
    const settings = await this._readSettings();
    if (settings.values.jackType !== type && options.untestedOnHardware !== true) {
      throw new Error(`${what} was verified only with the EXP/FS jack type set to match (${type}); it is ${settings.values.jackType}. Untested on hardware: pass { untestedOnHardware: true } to send it anyway`);
    }
  }

  /**
   * What the external footswitch controls (`11 16`), then a settings read and check. PERSISTENT.
   * Verified with the jack type (setting `jackType`) matching the slot; with another jack type it is untested
   * on hardware and needs `{ untestedOnHardware: true }`.
   * @param {number} slot 0 single footswitch; 2 and 4 first and second switch of a dual footswitch
   * @param {number} target 0-17 (FOOTSWITCH_TARGETS)
   * @param {{ confirm: true, untestedOnHardware?: boolean }} options
   */
  setFootswitchTarget(slot, target, options) {
    let message;
    try {
      message = build.setFootswitchTarget(slot, target, options);
    } catch (error) {
      return Promise.reject(error);
    }
    return this._run(async () => {
      await this._needJack(FOOTSWITCH_SLOTS[slot], 'An external footswitch target', options);
      await this._write(message, { confirm: true });
      const settings = await this._readSettings();
      const read = /** @type {number[]} */ (settings.values.footswitchTargets)[slot / 2];
      if (read !== target) throw new VerifyError(`footswitch target ${slot} was written as ${target}, but reads ${read}`);
      return clone(settings);
    });
  }

  /**
   * What the expression pedal controls (`11 17`), then a settings read and check. PERSISTENT.
   * Verified with the jack type set to expression pedal; otherwise needs `{ untestedOnHardware: true }`.
   * @param {number} target 0-7 (EXPRESSION_TARGETS)
   * @param {{ confirm: true, untestedOnHardware?: boolean }} options
   */
  setExpressionTarget(target, options) {
    let message;
    try {
      message = build.setExpressionTarget(target, options);
    } catch (error) {
      return Promise.reject(error);
    }
    return this._run(async () => {
      await this._needJack(JACK.expression, 'The expression pedal target', options);
      await this._write(message, { confirm: true });
      const settings = await this._readSettings();
      const read = /** @type {number[]} */ (settings.values.expression)[1];
      if (read !== target) throw new VerifyError(`expression target was written as ${target}, but reads ${read}`);
      return clone(settings);
    });
  }

  async _needCurrent(index, what, options) {
    const current = await this._readCurrent();
    if (current !== index && options.untestedOnHardware !== true) {
      throw new Error(`${what} was verified only for the current preset (${current}), not for another one (${index}). Untested on hardware: select the preset first, or pass { untestedOnHardware: true }`);
    }
    return current;
  }

  /**
   * The read-back after a save or rename: waits `timeouts.storeSettle`, reads, and when `landed` says the write
   * is not there yet, waits `timeouts.storeRetry` and reads once more. The caller judges the last read.
   * @template T
   * @param {() => Promise<T>} read @param {(value: T) => boolean} landed
   * @returns {Promise<{ value: T, reads: 1 | 2 }>}
   */
  async _readStoredBack(read, landed) {
    await this._delay(this.timeouts.storeSettle);
    const first = await read();
    if (landed(first)) return { value: first, reads: 1 };
    await this._delay(this.timeouts.storeRetry);
    return { value: await read(), reads: 2 };
  }

  /**
   * Store the live buffer in a user preset under a name (`11 4A`), then read the stored preset and the name
   * directory and check both. PERSISTENT: overwrites the preset. The pedal's acknowledgement of a save takes about
   * 110 ms, and it comes before the preset is stored (between 53 and 81 ms later, docs/editor-hardware-test.md,
   * restore run 2). So the read-back follows `timeouts.storeSettle` after it, and a stored preset that does not
   * show the save yet is read once more `timeouts.storeRetry` later; only then is a difference a `VerifyError`.
   * `reads` in the result says how many stored reads it took (1 or 2).
   *
   * Verified for the preset that is current. Saving to another slot is untested on hardware and needs
   * `{ untestedOnHardware: true }`.
   * @param {number} index 0-49
   * @param {string} name 1-10 characters
   * @param {{ confirm: true, untestedOnHardware?: boolean }} options
   */
  savePreset(index, name, options) {
    let message;
    try {
      message = build.savePreset(index, name, options);
    } catch (error) {
      return Promise.reject(error);
    }
    return this._run(async () => {
      const current = await this._needCurrent(index, 'Saving', options);
      const { live } = await this._readLiveChecked();
      await this._write(message, { confirm: true });
      // The acknowledgement comes before the store: wait, read, and read once more if it has not landed yet.
      const landed = (record) => record.name === name && samePreset(record.preset, live);
      const { value: stored, reads } = await this._readStoredBack(() => this._readStored(index), landed);
      if (stored.name !== name) throw new VerifyError(`the preset was saved as ${JSON.stringify(name)}, but its stored name reads ${JSON.stringify(stored.name)} (${reads} reads)`);
      if (!samePreset(stored.preset, live)) throw new VerifyError(`the stored preset read after the save differs from the live buffer (${reads} reads)`);
      const names = await this._readNames();
      if (names[index] !== name) throw new VerifyError(`the name directory reads ${JSON.stringify(names[index])} after the save`);
      if (current === index) this.shadow.dirty = false;
      this._emit('shadow', this.shadow);
      return { index, name, preset: stored.preset, reads };
    });
  }

  /**
   * Rename a user preset (`11 4C`), then read the name directory and check, with the same timing as a save:
   * `timeouts.storeSettle`, and one more read `timeouts.storeRetry` later if the name is not there yet (`reads`
   * in the result). PERSISTENT.
   *
   * Verified for the preset that is current. Renaming another one is untested on hardware and needs
   * `{ untestedOnHardware: true }`.
   * @param {number} index 0-49
   * @param {string} name 1-10 characters
   * @param {{ confirm: true, untestedOnHardware?: boolean }} options
   */
  renamePreset(index, name, options) {
    let message;
    try {
      message = build.renamePreset(index, name, options);
    } catch (error) {
      return Promise.reject(error);
    }
    return this._run(async () => {
      await this._needCurrent(index, 'Renaming', options);
      await this._write(message, { confirm: true });
      // Treated like a save: one read 61 ms after the acknowledgement held the new name (section 9), too few to
      // count on after what a save showed.
      const { value: names, reads } = await this._readStoredBack(() => this._readNames(), (list) => list[index] === name);
      if (names[index] !== name) throw new VerifyError(`the preset was renamed to ${JSON.stringify(name)}, but the name directory reads ${JSON.stringify(names[index])} (${reads} reads)`);
      return { index, name, names: names.slice(), reads };
    });
  }

  /**
   * Copy a stored preset onto a user preset, name included (`11 4B`). PERSISTENT: the destination is overwritten.
   *
   * The pedal answers with the acknowledgement only (about 100 ms later): no `12 1B 02`, although the name
   * directory changes (specification section 9). So the client reads for itself: the stored destination and the
   * stored source, which must be equal, and the name directory, which `shadow.names` then holds.
   *
   * The live buffer and the current preset are not touched by a copy (section 9, verified with a destination
   * that was not the current preset). When the destination is the current preset, the result says so
   * (`destinationIsCurrent`), and the client assumes nothing about the live buffer: it reads it (`12 43`,
   * `12 41`, `12 43`) and gives it back as `live`, with `liveEqualsStored` saying whether the pedal now plays
   * what was copied. It does not select the preset; that is the application's choice, and it drops unsaved
   * changes. `shadow.dirty` is left as it was.
   * @param {number} destination 0-49, a user preset
   * @param {number} source 0-99, another preset
   * @param {{ confirm: true }} options
   * @returns {Promise<{ destination: number, source: number, name: string, names: string[], destinationIsCurrent: boolean, live: import('./messages.js').Preset | null, liveEqualsStored: boolean | null }>}
   */
  copyPreset(destination, source, options) {
    let message;
    try {
      message = build.copyPreset(destination, source, options);
    } catch (error) {
      return Promise.reject(error);
    }
    return this._run(async () => {
      await this._write(message, { confirm: true });
      await this._delay(this.timeouts.copySettle);
      const from = await this._readStored(source);
      const to = await this._readStored(destination);
      if (to.name !== from.name || !samePreset(to.preset, from.preset)) {
        throw new VerifyError(`${presetLabel(source)} was copied onto ${presetLabel(destination)}, but the stored preset read afterwards differs from the source`);
      }
      const names = await this._readNames();
      if (names[destination] !== from.name) throw new VerifyError(`the name directory reads ${JSON.stringify(names[destination])} for ${presetLabel(destination)} after the copy`);
      // Which preset is current is read last, so that the answer is as fresh as it can be. Nothing is selected
      // and nothing about the live buffer is taken for granted: when the destination is current, it is read.
      let destinationIsCurrent = (await this._readCurrent()) === destination;
      let live = null;
      if (destinationIsCurrent) {
        const read = await this._readLiveChecked();
        destinationIsCurrent = read.index === destination;
        if (destinationIsCurrent) live = read.live;
      }
      return {
        destination,
        source,
        name: from.name,
        names: names.slice(),
        destinationIsCurrent,
        live,
        liveEqualsStored: live ? samePreset(live, to.preset) : null,
      };
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Control changes (plain MIDI, channel 1). The pedal does not acknowledge them. Those that change the preset, a
  // module or a preset value make it send the same reports as a change by hand, which the client follows.

  /** CC 1: select a preset. Followed through the pedal's reports. @param {number} index 0-99 */
  controlSelectPreset(index) {
    const bytes = cc.selectPreset(index);
    return this._run(() => this._controlChange(bytes));
  }

  /** CC 25 / 24: next or previous preset. @param {1 | -1} direction */
  controlPresetStep(direction) {
    const bytes = direction === 1 ? cc.presetUp() : direction === -1 ? cc.presetDown() : null;
    if (!bytes) return Promise.reject(new RangeError('direction must be 1 or -1'));
    return this._run(() => this._controlChange(bytes));
  }

  /** CC 23 / 22: ten presets up or down. @param {1 | -1} direction */
  controlBankStep(direction) {
    const bytes = direction === 1 ? cc.bankUp() : direction === -1 ? cc.bankDown() : null;
    if (!bytes) return Promise.reject(new RangeError('direction must be 1 or -1'));
    return this._run(() => this._controlChange(bytes));
  }

  /**
   * CC 6: master volume. The pedal sends no report, so the value goes into `shadow.masterVolume` as sent; a
   * settings read shows what the pedal holds. Like every global setting it stays set.
   * @param {number} volume 0-100
   */
  controlMasterVolume(volume) {
    const bytes = cc.masterVolume(volume);
    return this._run(async () => {
      await this._controlChange(bytes);
      this.shadow.masterVolume = volume;
      if (this.shadow.settings) this.shadow.settings.values.masterVolume = volume;
      this._emit('shadow', this.shadow);
    });
  }

  /** CC 7: preset volume. Followed through the pedal's report. @param {number} volume 0-100 */
  controlPresetVolume(volume) {
    const bytes = cc.presetVolume(volume);
    return this._run(() => this._controlChange(bytes));
  }

  /** CC 43-51: a module on or off. Followed through the pedal's report. @param {number} module 0-8 @param {boolean} on */
  controlModule(module, on) {
    const bytes = cc.module(module, on);
    return this._run(() => this._controlChange(bytes));
  }

  /** CC 68 + 69: tempo. Followed through the pedal's report. @param {number} bpm 40-260 */
  controlTempo(bpm) {
    const messages = cc.tempo(bpm);
    return this._run(() => this._controlChange(messages));
  }

  /** CC 70: one tap; the pedal reports a tempo from the second tap on. Sent without a pause so that taps keep their timing. */
  tapTempo() {
    const bytes = cc.tapTempo();
    return this._run(() => this._controlChange(bytes, 0));
  }

  _shadowControl(bytes, apply, options = {}) {
    return this._run(async () => {
      await this._controlChange(bytes, this.timeouts.controlChange, options);
      apply(this.shadow);
      this._emit('shadow', this.shadow);
    });
  }

  /** CC 58: the tuner screen. Never reported: kept in `shadow.tunerOpen`. @param {boolean} on */
  setTuner(on) {
    return this._shadowControl(cc.tuner(on), (s) => { s.tunerOpen = on; });
  }

  /** CC 59: the looper screen. Never reported: kept in `shadow.looperOpen`. @param {boolean} on */
  setLooperScreen(on) {
    return this._shadowControl(cc.looperScreen(on), (s) => { s.looperOpen = on; });
  }

  /** CC 92: the drum machine's editor. Never reported: kept in `shadow.drums`. @param {boolean} open */
  setDrumEditor(open) {
    return this._shadowControl(cc.drumEditor(open), (s) => { s.drums.editorOpen = open; });
  }

  /** CC 93: drums play or stop. Never reported: kept in `shadow.drums`. @param {boolean} playing */
  setDrumPlaying(playing) {
    return this._shadowControl(cc.drumPlay(playing), (s) => { s.drums.playing = playing; });
  }

  /**
   * CC 94: drum rhythm 0-9 (DRUM_RHYTHMS). Takes effect with the drum editor open or closed and does not start
   * the drums (specification section 2). Kept in `shadow.drums`.
   * @param {number} rhythm
   */
  setDrumRhythm(rhythm) {
    return this._shadowControl(cc.drumRhythm(rhythm), (s) => { s.drums.rhythm = rhythm; });
  }

  /** CC 95: drum volume 0-100, with the drum editor open or closed. Kept in `shadow.drums`. @param {number} volume */
  setDrumVolume(volume) {
    return this._shadowControl(cc.drumVolume(volume), (s) => { s.drums.volume = volume; });
  }

  // The looper (control changes 60-67, specification section 2). The pedal reports none of them and no read
  // shows the looper, so `shadow.looper` holds what this client last sent and nothing more. Each was verified
  // with the looper screen open (`setLooperScreen(true)`), one value each for record and delete. Two of them erase
// the loop and need `{ confirm: true }`: delete, and the placement.

  /** CC 60: start recording (verified on an empty looper). */
  looperRecord() {
    return this._shadowControl(cc.looperRecord(), (s) => { s.looper.lastSent = 'record'; });
  }

  /** CC 62 with 127: play; while recording it ends the recording and plays the loop. */
  looperPlay() {
    return this._shadowControl(cc.looperPlay(true), (s) => { s.looper.lastSent = 'play'; });
  }

  /** CC 62 with 0: stop. */
  looperStop() {
    return this._shadowControl(cc.looperPlay(false), (s) => { s.looper.lastSent = 'stop'; });
  }

  /**
   * CC 64: delete the loop (verified with the loop stopped). The loop cannot be brought back: ask the user first,
   * then pass `{ confirm: true }`. Without it nothing is sent.
   * @param {{ confirm: true }} options
   */
  looperDelete(options) {
    let bytes;
    try {
      bytes = cc.looperDelete(options);
    } catch (error) {
      return Promise.reject(error);
    }
    return this._shadowControl(bytes, (s) => { s.looper.lastSent = 'delete'; }, { confirm: true });
  }

  /** CC 65: the looper's record volume. @param {number} volume 0-100 */
  setLooperRecordVolume(volume) {
    return this._shadowControl(cc.looperRecordVolume(volume), (s) => { s.looper.recordVolume = volume; });
  }

  /** CC 66: the looper's play volume. @param {number} volume 0-100 */
  setLooperPlayVolume(volume) {
    return this._shadowControl(cc.looperPlayVolume(volume), (s) => { s.looper.playVolume = volume; });
  }

  /**
   * CC 67: the looper before the effects ("pre") or after them ("post"). Changing the placement empties the
   * looper (seen on the pedal with a stopped loop), and the loop cannot be brought back: ask the user first, then
   * pass `{ confirm: true }`. Without it nothing is sent. `shadow.looper.lastSent` stays what it was: it is the
   * last transport command, and the placement is none.
   * @param {'pre' | 'post'} placement
   * @param {{ confirm: true }} options
   */
  setLooperPlacement(placement, options) {
    let bytes;
    try {
      bytes = cc.looperPlacement(placement, options);
    } catch (error) {
      if (error instanceof RangeError) throw error; // a placement that does not exist, like every other value out of range
      return Promise.reject(error);
    }
    return this._shadowControl(bytes, (s) => { s.looper.placement = placement; }, { confirm: true });
  }
}
