// A simulated pedal: answers like the hardware as far as the specification describes it, for tests and for
// trying a user interface without the device. It holds 100 presets, a live buffer, the global settings and the
// drum, tuner and looper state.
//
// Copied from the hardware (specification sections 2, 4, 6, 7, 8.3 and 9):
// - a read is answered with the data and no acknowledgement; a write with 14 08 00, after any reports it causes;
// - a host write is not echoed. The first write to a clean preset sends 12 45 01 before the acknowledgement;
//   a Sync switch write that changes the switch sends 12 42 05 30 01 00 01 before it, after 12 45 01 when both
//   are due (section 4); a switch written with the state it already has is only acknowledged (8.3);
// - 11 43 answers 12 1B 01 00 00 00, then 12 45 00 if the old preset had changes, then the acknowledgement;
//   selecting the current preset reloads it;
// - 11 47 sets the new effect's parameters to their defaults and leaves the slots it does not use; selecting
//   the effect a module already has changes nothing and sets no change mark (8.3);
// - a value outside a parameter's range is clamped at both ends, with Sync on or off (8.3);
// - 11 48 with a parameter number the current effect does not have overwrites parameter 0 (8.3);
// - 11 4A answers 12 45 00 if there were changes, 12 1B 02 00 00 00, then the acknowledgement; 11 4C the last two.
//   The acknowledgement of a save comes before the preset is stored: the new record and name land `storeDelay.save`
//   ms after it (80 by default; on the hardware a stored read 53 ms after the acknowledgement still held the old
//   preset and one at 81 ms the new one, docs/editor-hardware-test.md, restore run 2). A rename lands
//   `storeDelay.rename` ms after it (0 by default: one stored read 61 ms after it held the new name, section 9).
//   Names are zero-padded (8.6);
// - edits "by hand" (the `hand` API) and control changes send the report first and 12 45 01 after it;
// - tap tempo (control change 70): nothing on the first tap, the tempo report from the second on, nothing for
//   taps slower than 40 BPM (section 2);
// - 11 4B copies a stored preset onto a user preset, name included, and answers with the acknowledgement only:
//   no 12 1B 02 although the name directory changes, and the live buffer and the current preset stay (section 9);
// - the looper (control changes 60, 62, 64-67): record on an empty looper, play ends a recording and plays, stop,
//   delete, the two volumes and the placement, a change of which empties the looper (section 2);
// - drum rhythm and volume take effect with the drum editor open or closed and do not start the drums (section 2);
// - global settings, drums, tuner and looper are never reported.
//
// Assumptions where the hardware's behaviour is not established are marked ASSUMPTION below.
//
// Faults (specification 4.1): `faults.holdNextAck()`, `faults.dropStartOfNextLongAnswer()`, `faults.goSilent()`,
// `faults.delayNextAnswer(ms)` (a late answer), and `faults.when(opcode, fault, nth)`, which injects one of them
// when a given message arrives, so that a test can hit one step of a longer run.
//
// What restoring a preset relies on, and where it comes from: a copy (11 4B) and a save (11 4A) each change one
// stored record with one message; selecting a preset (11 43) loads the stored record into the live buffer;
// selecting an effect (11 47) brings its defaults; every stored record ends with section 0004 = 1, 1 (8.7).
// Two things are modelled without evidence and can be switched with `assumptions` to see that a client does not
// depend on them: a save stores the slots the effects do not use as the live buffer holds them
// (`saveKeepsUnusedSlots`), and selecting another effect leaves the module's slots the new effect does not use
// (`effectSelectKeepsOtherSlots`; section 7 says so for the cases seen, the hardware session counts it as untested
// for restoring). A client must read back and compare instead of relying on either.
//
// The simulated pedal refuses every never-send message and records it in `rejected`, so a test can assert that
// nothing dangerous was ever emitted: `assert.deepEqual(pedal.dangerous, [])`.

import { readU16, readU32, readI32, readF32, hexBytes, u16 } from '../bytes.js';
import { encodeMessage, decodeFrame, MidiSplitter } from '../framing.js';
import { indexCatalog } from '../catalog.js';
import {
  PRESET_COUNT, USER_PRESET_COUNT, MODULE_COUNT, CLONE_MODULE, SETTINGS, SETTING_BY_TAG, TEMPO_MIN, TEMPO_MAX, VOLUME_MAX,
  SYNC_ON_DIVISION, NOTE_DIVISIONS, CC_MODULE_BASE,
} from '../constants.js';
import { encodeLive, encodeStored, encodeNames, encodeSlotNames, encodeSettings, settingBytes, report } from './encode.js';

const clone = (value) => JSON.parse(JSON.stringify(value));
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const SLOTS = 8;

/** Answers of this many frames or more can lose their start (observed for the 26 and 27 frame answers). */
export const LONG_ANSWER_FRAMES = 26;

// The simulated pedal's own statement of what it must never be sent. Written out here, independently of
// never.js, so that a mistake there does not hide itself in the tests.
const isNeverSend = (d) => d.length >= 2 && (
  (d[0] === 0x11 && (d[1] === 0x3f || (d[1] >= 0x60 && d[1] <= 0x6f)))
  || (d[0] === 0x12 && d[1] === 0x30)
);

/**
 * Invented content for a simulated pedal: 100 presets (each user preset equal to the factory preset of the same
 * number, as on a new pedal), settings, slot names. With a catalogue the presets use its effects and defaults.
 * @param {{ catalog?: import('../catalog.js').Catalog }} [options]
 */
export function createFactoryState({ catalog } = {}) {
  const index = catalog ? indexCatalog(catalog) : null;
  const factory = Array.from({ length: PRESET_COUNT - USER_PRESET_COUNT }, (_, n) => {
    const effects = Array.from({ length: MODULE_COUNT }, (_, m) => {
      const list = index ? index.effects(m) : [];
      return list.length ? list[n % list.length].id : 0;
    });
    const values = effects.map((id, m) => {
      const slots = new Array(SLOTS).fill(0);
      for (const p of index?.effect(m, id)?.params ?? []) slots[p.id] = p.default;
      return slots;
    });
    return {
      name: `Sim ${String(n + 1).padStart(2, '0')}`,
      preset: {
        formatVersion: 1,
        signature: [0x53, 0x49, 0x4d, 0x00],
        moduleCount: MODULE_COUNT,
        slotsPerModule: SLOTS,
        layout: 2,
        volume: 60 + (n % 40),
        bpm: 90 + n,
        enabledMask: 0b0110111101 ^ (n % 8),
        chain: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
        effects,
        values,
        footswitchMasks: [1 << 2, (1 << 7) | (1 << 8)],
        section4: [1, 1],
      },
    };
  });
  return {
    presets: [...clone(factory), ...factory],
    current: 0,
    settings: new Map(/** @type {[number, number | number[]][]} */ ([
      [0x0101, [3, 2, 1, 1]], [0x0102, 1], [0x0202, 50], [0x0201, 0], [0x0203, 5], [0x0301, 0], [0x0401, 0], [0x0402, -10],
      [0x0403, 0], [0x0404, 1], [0x0405, 0], [0x0406, 0], [0x0204, 1], [0x0501, 0], [0x0408, [2, 12, 13]], [0x0409, [0, 0]],
      [0x0205, 0], [0x0206, 0],
    ]).map(([tag, value]) => [tag, settingBytes(tag, value)])),
    irNames: { flags: [1, 1, 1, 1, 1], names: ['Sim IR 1', 'Sim IR 2', 'Sim IR 3', 'Sim IR 4', 'Sim IR 5'] },
    cloneNames: { flags: [1, 1, 1, 1, 1], names: ['Empty', 'Empty', 'Empty', 'Empty', 'Empty'] },
  };
}

export class SimulatedPedal {
  /**
   * @param {object} [options]
   * @param {(bytes: Uint8Array) => void} [options.deliver] receives what the pedal sends, one wire message per call
   * @param {import('../catalog.js').Catalog} [options.catalog] for effect defaults, clamping and Sync
   * @param {ReturnType<typeof createFactoryState>} [options.state] content; invented when left out
   * @param {{ setTimeout: Function, clearTimeout: Function, now: () => number }} [options.timers]
   * @param {number} [options.frameInterval] milliseconds between frames (the hardware: about 1)
   * @param {'before' | 'after'} [options.heldAckPosition] where a held acknowledgement lands relative to the next answer
   * @param {{ save?: number, rename?: number }} [options.storeDelay] milliseconds from the acknowledgement of a save
   *   (default 80) or a rename (default 0) until the new record or name is stored and can be read; 0 stores at once
   * @param {{ saveKeepsUnusedSlots?: boolean, effectSelectKeepsOtherSlots?: boolean }} [options.assumptions]
   *   behaviour that is not established on the hardware (both default to true); false models the alternative:
   *   a save stores 0 in every slot the module's effect does not use, an effect select sets them to 0
   */
  constructor({ deliver, catalog, state, timers, frameInterval = 1, heldAckPosition = 'before', storeDelay = {}, assumptions = {} } = {}) {
    this.storeDelay = { save: 80, rename: 0, ...storeDelay };
    this.assumptions = { saveKeepsUnusedSlots: true, effectSelectKeepsOtherSlots: true, ...assumptions };
    this._deliver = deliver ?? (() => {});
    this.catalog = catalog ? indexCatalog(catalog) : null;
    this._timers = timers ?? { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (id) => clearTimeout(id), now: () => Date.now() };
    this.frameInterval = frameInterval;
    this.heldAckPosition = heldAckPosition;
    const initial = state ?? createFactoryState({ catalog });
    /** @type {{ name: string, preset: import('../messages.js').Preset }[]} */
    this.presets = clone(initial.presets);
    this.current = initial.current;
    /** @type {import('../messages.js').Preset} */
    this.live = this._liveOf(this.current);
    this.dirty = false;
    /** @type {Map<number, number[]>} tag -> bytes of the record */
    this.settings = new Map(Array.from(initial.settings, ([tag, bytes]) => [tag, bytes.slice()]));
    this.irNames = clone(initial.irNames);
    this.cloneNames = clone(initial.cloneNames);
    /** Never reported and in no read: only the display shows them. */
    this.drums = { editorOpen: false, playing: false, rhythm: 0, volume: 50 };
    this.tunerOpen = false;
    this.looperOpen = false;
    /** The looper: `state` is 'empty', 'recording', 'playing' or 'stopped'. Invented volumes; the pedal comes up with "Post". */
    this.looper = { state: 'empty', recordVolume: 80, playVolume: 80, placement: 'post' };

    /** Everything the host sent, in order: `{ kind: 'message' | 'control-change' | 'invalid', bytes }`. */
    this.received = [];
    /** What was refused: `{ reason: 'never-send' | 'unknown' | 'malformed' | 'multi-part', bytes }`. Refused messages get no answer and change nothing. */
    this.rejected = [];
    /** Messages that were acknowledged but changed nothing, with the reason. */
    this.ignored = [];
    /** Breaches of the client rules of specification 4.1: `{ rule: 1 | 3, bytes }`. */
    this.ruleBreaks = [];
    /** Faults that were actually injected, in order. */
    this.faultLog = [];

    this._splitter = new MidiSplitter();
    this._cursor = 0;
    /** When the last frame of the answer to the latest host message leaves; reports sent on the pedal's own account do not count. */
    this._answerUntil = 0;
    this._silent = false;
    /** @type {Uint8Array[]} */
    this._held = [];
    this._holdAcks = 0;
    this._dropStart = 0;
    this._delayAnswer = 0;
    /** @type {{ opcode: number, fault: string, left: number, ms: number }[]} */
    this._when = [];
    this._silentAfterAnswer = false;
    this._lastTap = null;
    this._tempoHigh = 0;

    /** Fault injection, after specification 4.1. */
    this.faults = {
      /** The next `count` acknowledgements are held back until the answer to the following message goes out. */
      holdNextAck: (count = 1) => { this._holdAcks += count; },
      /** The next `count` answers of 26 frames or more lose their first two frames. */
      dropStartOfNextLongAnswer: (count = 1) => { this._dropStart += count; },
      /** The pedal answers nothing more, and sends nothing, until `wake()`. What it receives is still recorded. */
      goSilent: () => { this._silent = true; this.faultLog.push('silent'); },
      /**
       * The answer to the next read starts `ms` late (section 4.1: an answer was seen 1.5 s late). A client that
       * asks again in the meantime gets both answers.
       */
      delayNextAnswer: (ms = 1500) => { this._delayAnswer = ms; },
      /**
       * Injects a fault when the `nth` host message with this opcode (0x114A, 0x124F, ...) arrives, counted from
       * now. `fault`:
       * - 'holdAck': the acknowledgement of that write is held (as `holdNextAck`);
       * - 'dropStart': the answer to that read loses its first two frames (as `dropStartOfNextLongAnswer`);
       * - 'delay': the answer to that read is `ms` late (as `delayNextAnswer`; 1.5 s unless given);
       * - 'silent': the pedal goes silent before it handles the message, which is not carried out;
       * - 'silentAfter': the pedal carries the message out and goes silent without answering it.
       * @param {number} opcode @param {'holdAck' | 'dropStart' | 'delay' | 'silent' | 'silentAfter'} fault @param {number} [nth] @param {number} [ms]
       */
      when: (opcode, fault, nth = 1, ms = 1500) => {
        if (!['holdAck', 'dropStart', 'delay', 'silent', 'silentAfter'].includes(fault)) throw new RangeError(`unknown fault ${fault}`);
        this._when.push({ opcode, fault, left: nth, ms });
      },
      /** Faults asked for that have not happened yet. */
      pending: () => ({ heldAcks: this._holdAcks, lostStarts: this._dropStart, when: this._when.length }),
      /** Ends the silence, as reopening the MIDI port did; held acknowledgements are gone. */
      wake: () => { this._silent = false; this._held = []; this._cursor = 0; this._answerUntil = 0; },
    };

    /**
     * Edits made on the pedal itself. Each sends the reports the hardware sends: the report first, then 12 45 01
     * if the preset was clean.
     */
    this.hand = {
      /** Turn the knob or press a footswitch to another preset. */
      selectPreset: (index) => this._selectByHand(index),
      /**
       * Turn a parameter knob. With a catalogue the value is clamped and a Sync switch behaves as on the pedal.
       * The pedal has no knob for a parameter number its current effect lacks: that throws.
       */
      setParameter: (module, parameter, value) => {
        const effect = this.catalog?.effect(module, this.live.effects[module]);
        if (effect && !effect.params.some((p) => p.id === parameter)) {
          throw new RangeError(`the effect in module ${module} has no parameter ${parameter}: nothing on the pedal changes it by hand`);
        }
        const { syncChanged, applied } = this._applyParameter(module, parameter, value);
        this._handEdit([report.parameter(module, parameter, applied), ...(syncChanged ? [report.syncChanged()] : [])]);
      },
      /** Press a module's button. */
      setModule: (module, on) => {
        this._setBit(module, on);
        this._handEdit([report.module(module, on)]);
      },
      /** Press a footswitch in stomp mode: every module assigned to it changes state. */
      pressFootswitch: (footswitch) => {
        this.live.enabledMask = (this.live.enabledMask ^ (this.live.footswitchMasks[footswitch] & 0x1ff)) >>> 0;
        this._handEdit([report.moduleMask(this.live.enabledMask)]);
      },
      /** Choose another effect in a module. The report carries no values: a client has to read the live buffer. */
      selectEffect: (module, effect) => {
        this._applyEffect(module, effect);
        this._handEdit([report.effect(module, effect)]);
      },
      /** "Move" a module in the chain: one report with the new order. */
      setChain: (order) => {
        this.live.chain = Array.from(order);
        this._handEdit([report.chain(this.live.chain)]);
      },
      /** Assign a module to a footswitch or remove it. */
      assignFootswitch: (footswitch, module, assigned) => {
        this._setFootswitchBit(footswitch, module, assigned);
        this._handEdit([report.footswitch(footswitch, module, assigned)]);
      },
      /** Change the tempo, for example as "Drum BPM" in the drum editor. */
      setTempo: (bpm) => {
        this.live.bpm = clamp(bpm, TEMPO_MIN, TEMPO_MAX);
        this._handEdit([report.tempo(this.live.bpm)]);
      },
      /** Change the preset volume. */
      setPresetVolume: (volume) => {
        this.live.volume = clamp(volume, 0, VOLUME_MAX);
        this._handEdit([report.presetVolume(this.live.volume)]);
      },
      /** Change a global setting in the menu. Nothing is sent: the hardware does not report settings. */
      setSetting: (tag, value) => { this.settings.set(tag, settingBytes(tag, value)); },
      /** Drum machine, tuner and looper: nothing is sent for any of them. */
      setDrums: (change) => { Object.assign(this.drums, change); },
      setTuner: (open) => { this.tunerOpen = open; },
      setLooper: (open) => { this.looperOpen = open; },
      /** The looper's footswitch or menu: state, volumes, placement. Nothing is sent. */
      setLooperState: (change) => { Object.assign(this.looper, change); },
    };
  }

  /** Where the pedal's output goes. @param {(bytes: Uint8Array) => void} deliver */
  connect(deliver) {
    this._deliver = deliver;
  }

  /**
   * A program opens the MIDI port. With `freshMidiServer`, `14 08 01` arrives 0.3 s later, as on a Mac whose
   * MIDI server has just started (specification 4.1).
   */
  open({ freshMidiServer = true } = {}) {
    if (freshMidiServer) this._timers.setTimeout(() => this._out([report.ack(1)]), 300); // queued like any other message, never inside an answer
  }

  /** The never-send messages the host sent. A correct host leaves this empty. */
  get dangerous() {
    return this.rejected.filter((r) => r.reason === 'never-send');
  }

  /** The value of a setting as a number or list, by tag. */
  setting(tag) {
    const bytes = /** @type {number[]} */ (this.settings.get(tag));
    const { type } = /** @type {import('../constants.js').SettingDefinition} */ (SETTING_BY_TAG.get(tag));
    if (type === 'u8') return bytes[0];
    if (type === 'i8') return (bytes[0] << 24) >> 24;
    if (type === 'u32') return readU32(Uint8Array.from(bytes));
    if (type === 'u16list') return Array.from({ length: bytes.length / 2 }, (_, i) => bytes[2 * i] | (bytes[2 * i + 1] << 8));
    return bytes.slice();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Output

  _liveOf(index) {
    const { section4, ...common } = clone(this.presets[index].preset);
    return common;
  }

  /** Queues messages for delivery, one frame every `frameInterval` ms, after anything already queued. */
  _out(messages) {
    if (this._silent) return;
    const now = this._timers.now();
    let t = Math.max(now, this._cursor);
    for (const message of messages) {
      const wires = encodeMessage(message);
      let skip = 0;
      if (this._dropStart > 0 && wires.length >= LONG_ANSWER_FRAMES) {
        this._dropStart--;
        skip = 2;
        this.faultLog.push('lost start');
      }
      wires.forEach((wire, i) => {
        t += this.frameInterval;
        if (i >= skip) this._timers.setTimeout(() => { if (!this._silent) this._deliver(wire); }, t - now);
      });
    }
    this._cursor = t;
  }

  /** The answer to a host message: held acknowledgements travel with it. */
  _answer(messages) {
    const held = this._held.splice(0);
    if (this._delayAnswer > 0) {
      // A late answer: it leaves after the delay. The host may ask again meanwhile (rule 2), which is no breach
      // of rule 1, so the time until this answer is out does not count as "an answer is under way".
      const now = this._timers.now();
      this._cursor = Math.max(now, this._cursor) + this._delayAnswer;
      this._delayAnswer = 0;
      this.faultLog.push('late answer');
      this._out(this.heldAckPosition === 'before' ? [...held, ...messages] : [...messages, ...held]);
      this._answerUntil = now;
      this._lateUntil = this._cursor;
      return;
    }
    // Answers queue behind a late one. A host that already has its answer (the late one, which it took for the
    // answer to its second request) may go on: until the late answer's backlog is out, rule 1 is not checked.
    const behindLate = this._timers.now() < (this._lateUntil ?? 0);
    this._out(this.heldAckPosition === 'before' ? [...held, ...messages] : [...messages, ...held]);
    this._answerUntil = behindLate ? this._timers.now() : this._cursor;
    if (behindLate) this._lateUntil = this._cursor;
  }

  /** Reports, then the acknowledgement of a host write, or nothing yet when the acknowledgement is held. */
  _acknowledge(reports = []) {
    if (this._holdAcks > 0) {
      this._holdAcks--;
      this.faultLog.push('held acknowledgement');
      const held = this._held.splice(0);
      this._out([...held, ...reports]);
      this._answerUntil = this._cursor;
      this._held.push(report.ack(0));
      return;
    }
    this._answer([...reports, report.ack(0)]);
  }

  /** A host write that edits the live buffer: 12 45 01 first when the preset was clean. */
  _hostEdit(extra = []) {
    const first = this.dirty ? [] : [report.dirty(true)];
    this.dirty = true;
    this._acknowledge([...first, ...extra]);
  }

  /** An edit on the pedal or by control change: the report first, then 12 45 01 when the preset was clean. */
  _handEdit(reports) {
    const after = this.dirty ? [] : [report.dirty(true)];
    this.dirty = true;
    this._out([...reports, ...after]);
  }

  _selectByHand(index) {
    const wasDirty = this.dirty;
    this.current = index;
    this.live = this._liveOf(index);
    this.dirty = false;
    this._out([report.changed(1), report.presetSelected(index), ...(wasDirty ? [report.dirty(false)] : [])]);
  }

  // -------------------------------------------------------------------------------------------------------------
  // State changes

  _setBit(module, on) {
    this.live.enabledMask = on ? (this.live.enabledMask | (1 << module)) >>> 0 : (this.live.enabledMask & ~(1 << module)) >>> 0;
  }

  _setFootswitchBit(footswitch, module, assigned) {
    const mask = this.live.footswitchMasks[footswitch];
    this.live.footswitchMasks[footswitch] = assigned ? (mask | (1 << module)) >>> 0 : (mask & ~(1 << module)) >>> 0;
  }

  /** @returns {boolean} whether anything changed */
  _applyEffect(module, effect) {
    if (this.live.effects[module] === effect) return false; // selecting the effect it already has changes nothing
    this.live.effects[module] = effect;
    // ASSUMPTION for restoring (see the head of this file): the slots the new effect does not use keep what they
    // held. With `assumptions.effectSelectKeepsOtherSlots` false they become 0 instead.
    if (!this.assumptions.effectSelectKeepsOtherSlots) this.live.values[module].fill(0);
    for (const p of this.catalog?.effect(module, effect)?.params ?? []) this.live.values[module][p.id] = p.default;
    return true;
  }

  /**
   * A write to one parameter (specification 8.3). `slot` is where the value landed, `changed` whether anything
   * was written at all.
   * @returns {{ syncChanged: boolean, applied: number, slot: number, changed: boolean }}
   */
  _applyParameter(module, parameter, value) {
    const slots = this.live.values[module];
    const effect = this.catalog?.effect(module, this.live.effects[module]);
    if (!effect) {
      // Without a catalogue, or with an effect it does not list, the simulated pedal knows no ranges and no
      // parameter list: the value is stored as written.
      slots[parameter] = Math.fround(value);
      return { syncChanged: false, applied: slots[parameter], slot: parameter, changed: true };
    }
    const definition = effect.params.find((p) => p.id === parameter);
    if (!definition) {
      // A parameter number the effect does not have overwrites parameter 0 (8.3, verified on two delays). The
      // one exception seen there, an unlisted 0/1 parameter at number 4 of one effect, follows no stated rule
      // and is not modelled.
      // ASSUMPTION: the value is treated like any write to parameter 0 (clamped to its range); only values
      // inside that range were written this way.
      if (effect.params.some((p) => p.id === 0)) return this._applyParameter(module, 0, value);
      slots[0] = Math.fround(value);
      return { syncChanged: false, applied: slots[0], slot: 0, changed: true };
    }
    const governed = effect.params.filter((p) => p.sync === parameter);
    if (governed.length) {
      // A Sync switch: on puts the note division 4 into the governed slot, off its default (not the old value).
      const on = clamp(Math.round(value), 0, 1);
      // Written with the state it already has, it does nothing: the governed slot keeps its value (8.3).
      if (slots[parameter] === on) return { syncChanged: false, applied: on, slot: parameter, changed: false };
      slots[parameter] = on;
      for (const g of governed) slots[g.id] = on ? SYNC_ON_DIVISION : g.default;
      return { syncChanged: true, applied: on, slot: parameter, changed: true };
    }
    const synced = definition.sync != null && slots[definition.sync] === 1;
    // Outside the range: clamped at both ends, with Sync on (note divisions 0-10) or off (8.3).
    slots[parameter] = Math.fround(synced ? clamp(value, 0, NOTE_DIVISIONS.length - 1) : clamp(value, definition.min, definition.max));
    return { syncChanged: false, applied: slots[parameter], slot: parameter, changed: true };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Input

  /**
   * What the host sends: wire bytes, one or more MIDI messages.
   * @param {ArrayLike<number>} bytes
   */
  send(bytes) {
    for (const item of this._splitter.push(bytes)) {
      const raw = Array.from(item.bytes);
      if (item.type === 'midi') {
        this.received.push({ kind: 'control-change', bytes: raw });
        if (item.bytes.length === 3 && item.bytes[0] === 0xb0) this._onControlChange(item.bytes[1], item.bytes[2]);
        else this.rejected.push({ reason: 'unknown', bytes: raw });
        continue;
      }
      if (item.type !== 'sysex') {
        this.received.push({ kind: 'invalid', bytes: raw });
        this.rejected.push({ reason: 'malformed', bytes: raw });
        continue;
      }
      // Count FF, read from the raw half-bytes: the mark of firmware data, whatever else the frame holds.
      if (raw.length >= 5 && raw[3] === 0x0f && raw[4] === 0x0f) {
        this.received.push({ kind: 'invalid', bytes: raw });
        this.rejected.push({ reason: 'never-send', bytes: raw });
        continue;
      }
      let frame;
      try {
        frame = decodeFrame(item.bytes);
      } catch {
        this.received.push({ kind: 'invalid', bytes: raw });
        this.rejected.push({ reason: 'malformed', bytes: raw });
        continue;
      }
      this.received.push({ kind: 'message', bytes: Array.from(frame.data) });
      if (frame.index === 0 && isNeverSend(frame.data)) {
        this.rejected.push({ reason: 'never-send', bytes: Array.from(frame.data) });
        continue;
      }
      if (frame.count !== 1) {
        this.rejected.push({ reason: 'multi-part', bytes: Array.from(frame.data) });
        continue;
      }
      if (this._timers.now() < this._answerUntil) this.ruleBreaks.push({ rule: 1, bytes: Array.from(frame.data) });
      if (this._held.length && !(frame.data[0] === 0x12 && frame.data[1] === 0x43)) this.ruleBreaks.push({ rule: 3, bytes: Array.from(frame.data) });
      if (this._silent) continue;
      const opcode = (frame.data[0] << 8) | frame.data[1];
      const due = this._when.find((w) => w.opcode === opcode);
      if (due && --due.left <= 0) {
        this._when.splice(this._when.indexOf(due), 1);
        if (due.fault === 'holdAck') this._holdAcks++;
        else if (due.fault === 'dropStart') this._dropStart++;
        else if (due.fault === 'delay') this._delayAnswer = due.ms;
        else if (due.fault === 'silent') {
          this.faults.goSilent();
          continue;
        } else {
          // carried out, never answered
          this._silent = true;
          this.faultLog.push('silent after carrying the message out');
          this._onMessage(frame.data);
          continue;
        }
      }
      this._onMessage(frame.data);
    }
  }

  /** @param {Uint8Array} d */
  _onMessage(d) {
    const opcode = (d[0] << 8) | d[1];
    const reject = () => { this.rejected.push({ reason: 'unknown', bytes: Array.from(d) }); };
    const ignore = (why) => { this.ignored.push({ why, bytes: Array.from(d) }); };
    switch (opcode) {
      case 0x1243:
        if (d.length !== 2) return reject();
        return this._answer([report.currentPreset(this.current)]);
      case 0x1210:
        if (d.length !== 2) return reject();
        return this._answer([encodeSettings(SETTINGS.map(({ tag }) => ({ tag, bytes: /** @type {number[]} */ (this.settings.get(tag)) })))]);
      case 0x1240:
        if (d.length !== 2) return reject();
        return this._answer([encodeNames(this.presets.map((p) => p.name))]);
      case 0x1241:
        if (d.length !== 2) return reject();
        return this._answer([encodeLive(this.live)]);
      case 0x1220:
        if (d.length !== 2) return reject();
        return this._answer([encodeSlotNames(0x20, this.irNames.flags, this.irNames.names)]);
      case 0x1224:
        if (d.length !== 2) return reject();
        return this._answer([encodeSlotNames(0x24, this.cloneNames.flags, this.cloneNames.names)]);
      case 0x124f: {
        if (d.length !== 6 || readU32(d, 2) >= PRESET_COUNT) return reject();
        const { name, preset } = this.presets[readU32(d, 2)];
        return this._answer([encodeStored(name, preset)]);
      }
      case 0x1143: {
        if (d.length !== 6 || readU32(d, 2) >= PRESET_COUNT) return reject();
        const wasDirty = this.dirty;
        this.current = readU32(d, 2);
        this.live = this._liveOf(this.current);
        this.dirty = false;
        return this._acknowledge([report.changed(1), ...(wasDirty ? [report.dirty(false)] : [])]);
      }
      case 0x1149: {
        if (d.length !== 10 || readU32(d, 2) >= MODULE_COUNT || readU32(d, 6) > 1) return reject();
        this._setBit(readU32(d, 2), readU32(d, 6) === 1);
        return this._hostEdit();
      }
      case 0x1147: {
        if (d.length !== 14 || readU32(d, 2) >= MODULE_COUNT || readU32(d, 6) !== readU32(d, 2)) return reject();
        const [module, effect] = [readU32(d, 2), readU32(d, 10)];
        if (this.catalog && !this.catalog.effect(module, effect)) {
          // ASSUMPTION: an effect number the pedal does not know is acknowledged and changes nothing.
          ignore('effect number not in the catalogue');
          return this._acknowledge();
        }
        // Selecting the effect the module already has is acknowledged and nothing more: no 12 45 01 on a clean
        // preset (8.3).
        if (!this._applyEffect(module, effect)) return this._acknowledge();
        return this._hostEdit();
      }
      case 0x1148: {
        if (d.length !== 14 || readU32(d, 2) >= MODULE_COUNT || readU32(d, 6) >= SLOTS || !Number.isFinite(readF32(d, 10))) return reject();
        const { syncChanged, changed } = this._applyParameter(readU32(d, 2), readU32(d, 6), readF32(d, 10));
        // A Sync switch written with the state it already has: only the acknowledgement (8.3).
        // ASSUMPTION: also on a clean preset, where it was not tried; it then sets no change mark, like selecting
        // the effect a module already has.
        if (!changed) return this._acknowledge();
        // When both are due, 12 45 01 comes before 12 42 05 30 01 00 01 (section 4).
        return this._hostEdit(syncChanged ? [report.syncChanged()] : []);
      }
      case 0x1144: {
        const order = Array.from(d.subarray(2));
        if (d.length !== 12 || new Set(order).size !== MODULE_COUNT || order.some((m) => m >= MODULE_COUNT)) return reject();
        this.live.chain = order;
        return this._hostEdit();
      }
      case 0x1142: {
        if (d.length === 7 && d[2] === 0x01 && d[3] === 0x20 && d[4] === 0x01 && d[5] === 0x00) {
          this.live.volume = clamp(d[6], 0, VOLUME_MAX);
        } else if (d.length === 8 && d[2] === 0x02 && d[3] === 0x20 && d[4] === 0x01 && d[5] === 0x00) {
          this.live.bpm = clamp(d[6] | (d[7] << 8), TEMPO_MIN, TEMPO_MAX);
        } else {
          return reject();
        }
        return this._hostEdit();
      }
      case 0x114d: {
        if (d.length !== 5 || d[2] > 1 || d[3] >= CLONE_MODULE || d[4] > 1) return reject();
        this._setFootswitchBit(d[2], d[3], d[4] === 1);
        return this._hostEdit();
      }
      case 0x1111: {
        if (d.length !== 10) return reject();
        const setting = SETTING_BY_TAG.get(readU32(d, 2));
        if (!setting || !['u8', 'i8', 'u32'].includes(setting.type)) {
          ignore('settings tag without a single value');
          return this._acknowledge();
        }
        this.settings.set(setting.tag, settingBytes(setting.tag, readI32(d, 6)));
        return this._acknowledge(); // no report, no change mark: settings are not part of a preset
      }
      case 0x1116:
      case 0x1117: {
        if (d.length !== 4) return reject();
        const record = /** @type {number[]} */ (this.settings.get(opcode === 0x1116 ? 0x0408 : 0x0409));
        const size = opcode === 0x1116 ? 2 : 1;
        if (d[2] + size > record.length) {
          ignore('slot outside the record');
          return this._acknowledge();
        }
        record.splice(d[2], size, ...(size === 2 ? u16(d[3]) : [d[3]]));
        return this._acknowledge();
      }
      case 0x114a:
      case 0x114c: {
        const save = opcode === 0x114a;
        if (d.length !== (save ? 19 : 16)) return reject();
        const index = readU32(d, 2);
        if (index >= PRESET_COUNT) return reject();
        if (index >= USER_PRESET_COUNT) {
          // The sibling pedal rejects factory presets as destinations; how is not established.
          // ASSUMPTION: acknowledged, nothing stored.
          ignore('factory presets cannot be overwritten');
          return this._acknowledge();
        }
        // The name field is zero-padded (8.6).
        const field = d.subarray(6, 16);
        const end = field.indexOf(0) < 0 ? field.length : field.indexOf(0);
        const name = String.fromCharCode(...field.subarray(0, end));
        const reports = [];
        /** @type {() => void} */
        let store;
        if (save) {
          // Section 0004 is 1, 1 in every stored preset seen, a saved one included (8.7).
          // ASSUMPTION for restoring: the record holds the live buffer as it is, slots the effects do not use
          // included (the saves on the hardware were compared with presets that had none). With
          // `assumptions.saveKeepsUnusedSlots` false those slots are stored as 0.
          const stored = { ...clone(this.live), section4: [1, 1] };
          if (!this.assumptions.saveKeepsUnusedSlots && this.catalog) {
            stored.values = stored.values.map((slots, m) => {
              const used = this.catalog.effect(m, stored.effects[m])?.params.map((p) => p.id);
              return used ? slots.map((v, k) => (used.includes(k) ? v : 0)) : slots;
            });
          }
          store = () => { this.presets[index] = { name, preset: stored }; };
          // ASSUMPTION: saving to another slot than the current one leaves the change mark as it is.
          if (index === this.current && this.dirty) {
            this.dirty = false;
            reports.push(report.dirty(false));
          }
        } else {
          store = () => { this.presets[index].name = name; };
        }
        this._acknowledge([...reports, report.changed(2)]);
        // The acknowledgement comes before the store (docs/editor-hardware-test.md, restore run 2): until the
        // delay after it has passed, a read gets the old record and name.
        const delay = save ? this.storeDelay.save : this.storeDelay.rename;
        if (delay > 0) this._timers.setTimeout(store, Math.max(0, this._cursor - this._timers.now()) + delay);
        else store();
        return;
      }
      case 0x114b: {
        // Copy: destination, then source, 16 bits each (section 9).
        if (d.length !== 6) return reject();
        const [destination, source] = [readU16(d, 2), readU16(d, 4)];
        if (destination >= PRESET_COUNT || source >= PRESET_COUNT) return reject();
        if (destination >= USER_PRESET_COUNT) {
          // ASSUMPTION: as for save and rename, a factory preset as destination is acknowledged and nothing is stored.
          ignore('factory presets cannot be overwritten');
          return this._acknowledge();
        }
        // The stored record and the directory entry change; the live buffer, the current preset and the change
        // mark do not, and the acknowledgement comes alone: no 12 1B 02 (section 9, with a destination that was
        // not current). ASSUMPTION: the same when the destination is the current preset, which was not tried.
        // ASSUMPTION: a user preset as the source copies like a factory preset (only factory sources were tried).
        this.presets[destination] = clone(this.presets[source]);
        return this._acknowledge();
      }
      default:
        return reject();
    }
  }

  /** Control changes on channel 1 (specification section 2). None is acknowledged. */
  _onControlChange(number, value) {
    if (this._silent) return;
    const on = value >= 64;
    if (number === 1 && value >= 1 && value <= PRESET_COUNT) return this._selectByHand(value - 1);
    if (number === 25) return this._selectByHand(Math.min(PRESET_COUNT - 1, this.current + 1));
    if (number === 24) return this._selectByHand(Math.max(0, this.current - 1));
    if (number === 23) return this._selectByHand(Math.min(PRESET_COUNT - 1, this.current + 10));
    if (number === 22) return this._selectByHand(Math.max(0, this.current - 10));
    if (number === 6) return void this.settings.set(0x0202, settingBytes(0x0202, clamp(value, 0, 100)));
    if (number === 7) return this.hand.setPresetVolume(value);
    if (number >= CC_MODULE_BASE && number < CC_MODULE_BASE + CLONE_MODULE) {
      // A report comes even when the module already had that state.
      return this.hand.setModule(number - CC_MODULE_BASE, on);
    }
    if (number === 68) return void (this._tempoHigh = value);
    if (number === 69) return this.hand.setTempo(128 * this._tempoHigh + value); // nothing changes until 69 arrives
    if (number === 70) {
      // Tap tempo (section 2): nothing on the first tap; from the second on the tempo report, then 12 45 01 on a
      // clean preset; taps further apart than a tempo of 40 give no report and no change.
      // ASSUMPTION: taps closer together than a tempo of 260 give nothing either.
      const now = this._timers.now();
      const gap = this._lastTap === null ? null : now - this._lastTap;
      this._lastTap = now;
      if (gap !== null && gap >= 60000 / TEMPO_MAX && gap <= 60000 / TEMPO_MIN) this.hand.setTempo(Math.round(60000 / gap));
      return undefined;
    }
    if (number === 58) return void (this.tunerOpen = on);
    if (number === 59) return void (this.looperOpen = on);
    // The looper (section 2). Only the values that were sent to the hardware are taken; another value is
    // recorded as unknown. None is reported.
    if (number === 60 && value === 127) {
      // Verified on an empty looper. ASSUMPTION: with a loop in it, record changes nothing here (what the
      // pedal does then, an overdub for instance, was not tried).
      if (this.looper.state === 'empty') this.looper.state = 'recording';
      return undefined;
    }
    if (number === 62 && value === 127) {
      // Verified while recording: the recording ends and the loop plays. ASSUMPTION: a stopped loop plays, and
      // an empty looper stays empty.
      if (this.looper.state !== 'empty') this.looper.state = 'playing';
      return undefined;
    }
    if (number === 62 && value === 0) {
      // Verified while playing. ASSUMPTION: a recording is stopped the same way, with its loop kept.
      if (this.looper.state !== 'empty') this.looper.state = 'stopped';
      return undefined;
    }
    // Verified with the loop stopped. ASSUMPTION: delete empties the looper from every state.
    if (number === 64 && value === 127) return void (this.looper.state = 'empty');
    if (number === 65 && value <= 100) return void (this.looper.recordVolume = value);
    if (number === 66 && value <= 100) return void (this.looper.playVolume = value);
    if (number === 67 && (value === 0 || value === 127)) {
      // Verified with a stopped loop: Post changed to Pre left the looper empty (section 2); the volumes above do
      // not. ASSUMPTION: a change of the placement empties the looper from every state, in both directions, and
      // the placement it already has changes nothing.
      const placement = value === 127 ? 'pre' : 'post';
      if (placement !== this.looper.placement) this.looper.state = 'empty';
      this.looper.placement = placement;
      return undefined;
    }
    if (number === 92) return void (this.drums.editorOpen = on);
    if (number === 93) return void (this.drums.playing = on);
    // Rhythm and volume take effect with the drum editor open or closed and do not start the drums (section 2).
    if (number === 94 && value <= 9) return void (this.drums.rhythm = value);
    if (number === 95 && value <= 100) return void (this.drums.volume = value);
    this.rejected.push({ reason: 'unknown', bytes: [0xb0, number, value] });
    return undefined;
  }
}

/** For tests and documentation: the bytes of a rejected or received entry as text. */
export const describe = (entry) => `${entry.reason ?? entry.kind}: ${hexBytes(entry.bytes)}`;
