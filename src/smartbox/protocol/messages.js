// Messages: builders for what the host sends and parsers for what the pedal sends.
//
// A message is the joined data of its frames and starts with a two-byte opcode; numbers are little-endian
// (specification section 3). Builders return the message data; every builder ends in the send guard, so a builder
// cannot return anything the guard refuses. Parsers are strict: a size, tag or value that does not fit the
// specification throws a ProtocolError instead of being guessed at.

import { hex, hexBytes, u16, u32, f32, readU16, readU32, readF32, isInt } from './bytes.js';
import { assertMessageAllowed, PARAMETER_LIMIT, PARAMETER_SLOTS } from './guard.js';
import {
  PRESET_COUNT, USER_PRESET_COUNT, MODULE_COUNT, CLONE_MODULE, TEMPO_MIN, TEMPO_MAX, VOLUME_MAX, SETTINGS, SETTING_BY_TAG,
  SETTING_BY_KEY, FOOTSWITCH_SLOTS, FOOTSWITCH_TARGETS, EXPRESSION_SLOT, EXPRESSION_TARGETS, NAME_LENGTH, isValidName,
  isValidChain, CONTROL_CHANGES, CC_MODULE_BASE, CC_STATUS, LOOPER_PLACEMENTS,
} from './constants.js';

/** Something the pedal sent that does not fit the specification. */
export class ProtocolError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ProtocolError';
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Builders

const need = (ok, text) => {
  if (!ok) throw new RangeError(text);
};
const finish = (bytes, options) => {
  const message = Uint8Array.from(bytes);
  assertMessageAllowed(message, options);
  return message;
};
const needConfirm = (options, what) => {
  if (!options || options.confirm !== true) {
    throw new Error(`${what} overwrites data stored on the pedal: ask the user, then pass { confirm: true }`);
  }
};
const nameBytes = (name) => {
  need(isValidName(name), `not a valid preset name (1 to ${NAME_LENGTH} characters of printable ASCII without " $ ? ^ \` |, not starting with a space): ${JSON.stringify(name)}`);
  const out = new Array(NAME_LENGTH).fill(0);
  for (let i = 0; i < name.length; i++) out[i] = name.charCodeAt(i);
  return out;
};

/**
 * Builders for the SysEx messages. Each returns the message data (a Uint8Array); `encodeHostMessage` of guard.js
 * turns it into wire bytes. Risk classes as in the specification: read, live, persistent.
 */
export const build = Object.freeze({
  /** `12 43`: which preset is current. Read. */
  readCurrentPreset: () => finish([0x12, 0x43]),
  /** `12 10`: the global settings. Read. */
  readSettings: () => finish([0x12, 0x10]),
  /** `12 40`: the names of all presets. Read. */
  readNames: () => finish([0x12, 0x40]),
  /** `12 41`: the live buffer. Read. */
  readLive: () => finish([0x12, 0x41]),
  /** `12 20`: the names of the user IR slots. Read. */
  readIrNames: () => finish([0x12, 0x20]),
  /** `12 24`: the names of the Clone slots. Read. */
  readCloneNames: () => finish([0x12, 0x24]),
  /** `12 4F`: a stored preset. Read. @param {number} index 0-99 */
  readStored(index) {
    need(isInt(index, 0, PRESET_COUNT - 1), `preset index ${index} is not 0 to ${PRESET_COUNT - 1}`);
    return finish([0x12, 0x4f, ...u32(index)]);
  },

  /** `11 43`: select a preset; selecting the current one reloads it and drops unsaved changes. Live. @param {number} index 0-99 */
  selectPreset(index) {
    need(isInt(index, 0, PRESET_COUNT - 1), `preset index ${index} is not 0 to ${PRESET_COUNT - 1}`);
    return finish([0x11, 0x43, ...u32(index)]);
  },
  /** `11 49`: a module on or off. Live. @param {number} module 0-8 @param {boolean} on */
  setModule(module, on) {
    need(isInt(module, 0, CLONE_MODULE - 1), `module ${module} is not 0 to ${CLONE_MODULE - 1}`);
    need(typeof on === 'boolean', 'on must be true or false');
    return finish([0x11, 0x49, ...u32(module), ...u32(on ? 1 : 0)]);
  },
  /** `11 49` with module 9: the AMP uses Clone (true) or its factory models (false). Live. @param {boolean} clone */
  setAmpMode(clone) {
    need(typeof clone === 'boolean', 'clone must be true or false');
    return finish([0x11, 0x49, ...u32(CLONE_MODULE), ...u32(clone ? 1 : 0)]);
  },
  /** `11 47`: choose the effect of a module; the slot equals the module. Live. @param {number} module 0-9 @param {number} effect the effect number */
  setEffect(module, effect) {
    need(isInt(module, 0, MODULE_COUNT - 1), `module ${module} is not 0 to ${MODULE_COUNT - 1}`);
    need(isInt(effect, 0, 0xffffffff), `effect number ${effect} is not a 32-bit number`);
    return finish([0x11, 0x47, ...u32(module), ...u32(module), ...u32(effect)]);
  },
  /** `11 48`: one parameter of the module's current effect. Live. @param {number} module 0-9 @param {number} parameter 0-7 @param {number} value */
  setParameter(module, parameter, value) {
    need(isInt(module, 0, MODULE_COUNT - 1), `module ${module} is not 0 to ${MODULE_COUNT - 1}`);
    need(isInt(parameter, 0, PARAMETER_SLOTS - 1), `parameter number ${parameter} is not 0 to ${PARAMETER_SLOTS - 1}`);
    need(typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= PARAMETER_LIMIT, `value ${value} is not a number within ±${PARAMETER_LIMIT}`);
    return finish([0x11, 0x48, ...u32(module), ...u32(parameter), ...f32(value)]);
  },
  /** `11 44`: the order of the signal chain. Live. @param {ArrayLike<number>} order ten module numbers */
  setChain(order) {
    need(isValidChain(order), 'not a chain order this library sends: the ten modules, Clone last, DRV AMP IR EQ together in that order');
    return finish([0x11, 0x44, ...Array.from(order)]);
  },
  /** `11 42` field 2001: the preset volume. Live. @param {number} volume 0-100 */
  setPresetVolume(volume) {
    need(isInt(volume, 0, VOLUME_MAX), `volume ${volume} is not 0 to ${VOLUME_MAX}`);
    return finish([0x11, 0x42, 0x01, 0x20, 0x01, 0x00, volume]);
  },
  /** `11 42` field 2002: the tempo. Live. @param {number} bpm 40-260 */
  setTempo(bpm) {
    need(isInt(bpm, TEMPO_MIN, TEMPO_MAX), `tempo ${bpm} is not ${TEMPO_MIN} to ${TEMPO_MAX}`);
    return finish([0x11, 0x42, 0x02, 0x20, 0x01, 0x00, bpm & 255, bpm >> 8]);
  },
  /** `11 4D`: assign a module to a footswitch or remove it. Live. @param {number} footswitch 0 left, 1 right @param {number} module 0-8 @param {boolean} assigned */
  assignFootswitch(footswitch, module, assigned) {
    need(isInt(footswitch, 0, 1), `footswitch ${footswitch} is not 0 (left) or 1 (right)`);
    need(isInt(module, 0, CLONE_MODULE - 1), `module ${module} is not 0 to ${CLONE_MODULE - 1}`);
    need(typeof assigned === 'boolean', 'assigned must be true or false');
    return finish([0x11, 0x4d, footswitch, module, assigned ? 1 : 0]);
  },

  /**
   * `11 11`: a global setting by its key or tag. PERSISTENT: it survives a power cycle; needs `{ confirm: true }`.
   * Only the twelve tags whose write was verified are accepted.
   * @param {string | number} setting key (for example "brightness") or tag (0x0203)
   * @param {number} value
   * @param {{ confirm: true }} options
   */
  setSetting(setting, value, options) {
    needConfirm(options, 'a global setting');
    const definition = typeof setting === 'number' ? SETTING_BY_TAG.get(setting) : SETTING_BY_KEY.get(setting);
    need(!!definition, `unknown setting ${typeof setting === 'number' ? hex(setting, 4) : JSON.stringify(setting)}`);
    const { write, key, tag } = /** @type {import('./constants.js').SettingDefinition} */ (definition);
    need(!!write, `setting ${key} has no verified write`);
    need(isInt(value, write[0], write[1]), `${key} ${value} is not ${write[0]} to ${write[1]}`);
    return finish([0x11, 0x11, ...u32(tag), ...u32(value)], options);
  },
  /**
   * `11 16`: what the external footswitch controls. PERSISTENT; needs `{ confirm: true }`.
   * @param {number} slot 0 single footswitch; 2 and 4 the two switches of a dual footswitch
   * @param {number} target 0-17, see FOOTSWITCH_TARGETS
   * @param {{ confirm: true }} options
   */
  setFootswitchTarget(slot, target, options) {
    needConfirm(options, 'an external footswitch target');
    need(slot in FOOTSWITCH_SLOTS && Number.isInteger(slot), `slot ${slot} is not 0, 2 or 4`);
    need(isInt(target, 0, FOOTSWITCH_TARGETS.length - 1), `target ${target} is not 0 to ${FOOTSWITCH_TARGETS.length - 1}`);
    return finish([0x11, 0x16, slot, target], options);
  },
  /**
   * `11 17`: what the expression pedal controls. PERSISTENT; needs `{ confirm: true }`.
   * @param {number} target 0-7, see EXPRESSION_TARGETS
   * @param {{ confirm: true }} options
   */
  setExpressionTarget(target, options) {
    needConfirm(options, 'the expression pedal target');
    need(isInt(target, 0, EXPRESSION_TARGETS.length - 1), `target ${target} is not 0 to ${EXPRESSION_TARGETS.length - 1}`);
    return finish([0x11, 0x17, EXPRESSION_SLOT, target], options);
  },
  /**
   * `11 4A`: store the live buffer in a user preset under a name. PERSISTENT; needs `{ confirm: true }`.
   * The 19-byte form (index, ten name bytes, three zero bytes) is the one verified on the pedal.
   * @param {number} index 0-49
   * @param {string} name
   * @param {{ confirm: true }} options
   */
  savePreset(index, name, options) {
    needConfirm(options, 'saving a preset');
    need(isInt(index, 0, USER_PRESET_COUNT - 1), `preset index ${index} is not a user preset (0 to ${USER_PRESET_COUNT - 1})`);
    return finish([0x11, 0x4a, ...u32(index), ...nameBytes(name), 0, 0, 0], options);
  },
  /**
   * `11 4B`: copy a stored preset onto a user preset, name included. PERSISTENT: the destination is overwritten;
   * needs `{ confirm: true }`. The pedal answers with the acknowledgement only, although the name directory
   * changes: read the names again afterwards. The live buffer is not touched (specification section 9).
   * @param {number} destination 0-49, a user preset
   * @param {number} source 0-99, another preset
   * @param {{ confirm: true }} options
   */
  copyPreset(destination, source, options) {
    needConfirm(options, 'copying onto a preset');
    need(isInt(destination, 0, USER_PRESET_COUNT - 1), `destination ${destination} is not a user preset (0 to ${USER_PRESET_COUNT - 1})`);
    need(isInt(source, 0, PRESET_COUNT - 1), `source ${source} is not 0 to ${PRESET_COUNT - 1}`);
    need(destination !== source, 'a preset cannot be copied onto itself');
    return finish([0x11, 0x4b, ...u16(destination), ...u16(source)], options);
  },
  /**
   * `11 4C`: rename a user preset. PERSISTENT; needs `{ confirm: true }`.
   * @param {number} index 0-49
   * @param {string} name
   * @param {{ confirm: true }} options
   */
  renamePreset(index, name, options) {
    needConfirm(options, 'renaming a preset');
    need(isInt(index, 0, USER_PRESET_COUNT - 1), `preset index ${index} is not a user preset (0 to ${USER_PRESET_COUNT - 1})`);
    return finish([0x11, 0x4c, ...u32(index), ...nameBytes(name)], options);
  },
});

const controlChange = (number, value) => {
  const cc = CONTROL_CHANGES[number];
  const ok = cc && (cc.only ? cc.only.includes(value) : isInt(value, cc.range[0], cc.range[1]));
  need(!!ok, `control change ${number}: value ${value} is not allowed`);
  return Uint8Array.of(CC_STATUS, number, value);
};
const onOff = (on) => {
  need(typeof on === 'boolean', 'on must be true or false');
  return on ? 127 : 0;
};

/**
 * Builders for the plain MIDI control changes verified on channel 1 (specification section 2). Each returns the
 * three wire bytes; `tempo` returns two messages. The pedal does not acknowledge a control change.
 */
export const cc = Object.freeze({
  /** CC 1. @param {number} index preset index 0-99 (the value sent is index + 1) */
  selectPreset(index) {
    need(isInt(index, 0, PRESET_COUNT - 1), `preset index ${index} is not 0 to ${PRESET_COUNT - 1}`);
    return controlChange(1, index + 1);
  },
  presetUp: () => controlChange(25, 127),
  presetDown: () => controlChange(24, 127),
  /** Ten presets up. */
  bankUp: () => controlChange(23, 127),
  /** Ten presets down. */
  bankDown: () => controlChange(22, 127),
  /** CC 6. The pedal sends no report; the new value is in the next settings read. @param {number} volume 0-100 */
  masterVolume: (volume) => controlChange(6, volume),
  /** CC 7. @param {number} volume 0-100 */
  presetVolume: (volume) => controlChange(7, volume),
  /** CC 43-51. @param {number} module 0-8 @param {boolean} on */
  module(module, on) {
    need(isInt(module, 0, CLONE_MODULE - 1), `module ${module} is not 0 to ${CLONE_MODULE - 1}`);
    return controlChange(CC_MODULE_BASE + module, onOff(on));
  },
  /** CC 68 then 69: tempo = 128 × the first value + the second; nothing changes until 69 arrives. @param {number} bpm 40-260 @returns {Uint8Array[]} */
  tempo(bpm) {
    need(isInt(bpm, TEMPO_MIN, TEMPO_MAX), `tempo ${bpm} is not ${TEMPO_MIN} to ${TEMPO_MAX}`);
    return [controlChange(68, bpm >> 7), controlChange(69, bpm & 127)];
  },
  /** CC 70: one tap. */
  tapTempo: () => controlChange(70, 127),
  /** CC 58: the tuner screen. @param {boolean} on */
  tuner: (on) => controlChange(58, onOff(on)),
  /** CC 59: the looper screen. @param {boolean} on */
  looperScreen: (on) => controlChange(59, onOff(on)),
  /** CC 60: start recording. Verified on an empty looper; only the value 127 was sent. */
  looperRecord: () => controlChange(60, 127),
  /** CC 62: 127 plays (while recording: ends the recording and plays the loop), 0 stops. @param {boolean} playing */
  looperPlay: (playing) => controlChange(62, onOff(playing)),
  /**
   * CC 64: delete the loop. It cannot be brought back, so this needs `{ confirm: true }`, like the send guard.
   * Verified with the loop stopped; only the value 127 was sent.
   * @param {{ confirm: true }} options
   */
  looperDelete(options) {
    if (!options || options.confirm !== true) throw new Error('deleting the loop cannot be undone: ask the user, then pass { confirm: true }');
    return controlChange(64, 127);
  },
  /** CC 65. @param {number} volume 0-100 */
  looperRecordVolume: (volume) => controlChange(65, volume),
  /** CC 66. @param {number} volume 0-100 */
  looperPlayVolume: (volume) => controlChange(66, volume),
  /**
   * CC 67: the looper before the effects ("pre", 127) or after them ("post", 0). Changing the placement empties
   * the looper (seen on the pedal: a stopped loop was gone after Post was changed to Pre), and the loop cannot be
   * brought back, so this needs `{ confirm: true }`, like the send guard.
   * @param {'pre' | 'post'} placement
   * @param {{ confirm: true }} options
   */
  looperPlacement(placement, options) {
    need(Object.hasOwn(LOOPER_PLACEMENTS, placement), 'placement must be "pre" or "post"');
    if (!options || options.confirm !== true) throw new Error('changing the placement empties the looper, and the loop cannot be brought back: ask the user, then pass { confirm: true }');
    return controlChange(67, LOOPER_PLACEMENTS[placement]);
  },
  /** CC 92: the drum machine's editor. @param {boolean} open */
  drumEditor: (open) => controlChange(92, onOff(open)),
  /** CC 93: drums play or stop. @param {boolean} playing */
  drumPlay: (playing) => controlChange(93, onOff(playing)),
  /** CC 94; takes effect with the drum editor open or closed and does not start the drums. @param {number} rhythm 0-9, see DRUM_RHYTHMS */
  drumRhythm: (rhythm) => controlChange(94, rhythm),
  /** CC 95; takes effect with the drum editor open or closed. @param {number} volume 0-100 */
  drumVolume: (volume) => controlChange(95, volume),
});

// ---------------------------------------------------------------------------------------------------------------
// Parsers

const fail = (text) => {
  throw new ProtocolError(text);
};
const expectLength = (d, length, what) => {
  if (d.length !== length) fail(`${what}: ${d.length} bytes, expected ${length} (${hexBytes(d.subarray(0, 24))})`);
};

/**
 * A zero-padded name field -> text. Bytes after the first zero must all be zero, and the text printable ASCII.
 * @param {Uint8Array} field
 * @param {string} what
 */
function decodeName(field, what) {
  let end = field.indexOf(0);
  if (end < 0) end = field.length;
  for (let i = end; i < field.length; i++) if (field[i] !== 0) fail(`${what}: name field is not zero-padded`);
  for (let i = 0; i < end; i++) if (field[i] < 0x20 || field[i] > 0x7e) fail(`${what}: name holds byte ${hex(field[i])}, which is not printable ASCII`);
  return String.fromCharCode(...field.subarray(0, end));
}

/**
 * Records of `id (16 bits), length (16 bits), value` that fill `bytes` exactly.
 * @param {Uint8Array} bytes
 * @param {string} what
 * @returns {{ id: number, value: Uint8Array }[]}
 */
export function decodeRecords(bytes, what) {
  const out = [];
  let p = 0;
  while (p < bytes.length) {
    if (p + 4 > bytes.length) fail(`${what}: record header runs past the end`);
    const id = readU16(bytes, p);
    const length = readU16(bytes, p + 2);
    if (p + 4 + length > bytes.length) fail(`${what}: record ${hex(id, 4)} runs past the end`);
    out.push({ id, value: bytes.subarray(p + 4, p + 4 + length) });
    p += 4 + length;
  }
  return out;
}

/**
 * @typedef {object} Settings
 * @property {{ tag: number, key: string, bytes: number[] }[]} records every record, in the order received
 * @property {Record<string, number | number[]>} values by key: a number for single values, a list for
 *   `firmware` (the four raw bytes), `footswitchTargets` (three numbers) and `expression` (two bytes)
 * @property {string} firmwareText "V1.0.5"-style text from the firmware record, read last byte first.
 *   Which of the record's two leading bytes is the first number is not established (one version seen)
 */

/**
 * The body of a `12 10` answer -> the settings, by tag. An unknown tag, a tag twice or a record of another size
 * than this pedal's throws.
 * @param {Uint8Array} body the message without its opcode
 * @returns {Settings}
 */
export function decodeSettings(body) {
  /** @type {Settings} */
  const settings = { records: [], values: {}, firmwareText: '' };
  for (const { id, value } of decodeRecords(body, 'settings')) {
    const definition = SETTING_BY_TAG.get(id);
    if (!definition) fail(`settings: unknown tag ${hex(id, 4)} (${value.length} bytes)`);
    const { key, size, type } = /** @type {import('./constants.js').SettingDefinition} */ (definition);
    if (key in settings.values) fail(`settings: tag ${hex(id, 4)} appears twice`);
    if (value.length !== size) fail(`settings: tag ${hex(id, 4)} has ${value.length} bytes, expected ${size}`);
    settings.records.push({ tag: id, key, bytes: Array.from(value) });
    if (type === 'u8') settings.values[key] = value[0];
    else if (type === 'i8') settings.values[key] = (value[0] << 24) >> 24;
    else if (type === 'u32') settings.values[key] = readU32(value);
    else if (type === 'u16list') settings.values[key] = Array.from({ length: size / 2 }, (_, i) => readU16(value, 2 * i));
    else settings.values[key] = Array.from(value);
  }
  const firmware = /** @type {number[] | undefined} */ (settings.values.firmware);
  if (firmware) settings.firmwareText = `V${firmware[2]}.${firmware[1]}.${firmware[0]}`;
  return settings;
}

/**
 * @typedef {object} Preset the content of a live buffer or of a stored preset
 * @property {number} formatVersion section 00FF field 0001
 * @property {number[]} signature section 00FF field 0002, four bytes, meaning unknown
 * @property {number} moduleCount
 * @property {number} slotsPerModule
 * @property {number} layout section 0000 field 1003, meaning unknown
 * @property {number} volume preset volume
 * @property {number} bpm tempo
 * @property {number} enabledMask on/off bits, bit n = module n; bit 9 = the AMP uses Clone
 * @property {number[]} chain module numbers in signal order
 * @property {number[]} effects effect number by module
 * @property {number[][]} values parameter values by module and parameter number
 * @property {number[]} footswitchMasks per footswitch (left, right): bit n = module n is assigned
 * @property {number[]} [section4] only in stored presets; two numbers, meaning unknown
 */

const U32 = (b, what) => {
  if (b.length !== 4) fail(`${what}: ${b.length} bytes, expected 4`);
  return readU32(b);
};
const u32List = (b, what) => {
  if (b.length % 4) fail(`${what}: ${b.length} bytes is not a list of 32-bit numbers`);
  return Array.from({ length: b.length / 4 }, (_, i) => readU32(b, 4 * i));
};
const f32List = (b, what) => {
  if (b.length % 4) fail(`${what}: ${b.length} bytes is not a list of 32-bit floats`);
  return Array.from({ length: b.length / 4 }, (_, i) => readF32(b, 4 * i));
};

/** Section -> field -> [key, decoder]. Sizes of the lists are checked against the counts the body itself carries. */
const PRESET_FIELDS = {
  0x00ff: {
    0x0001: ['formatVersion', U32],
    0x0002: ['signature', (b, what) => (b.length === 4 ? Array.from(b) : fail(`${what}: ${b.length} bytes, expected 4`))],
  },
  0x0000: { 0x1001: ['moduleCount', U32], 0x1002: ['slotsPerModule', U32], 0x1003: ['layout', U32] },
  0x0001: { 0x2001: ['volume', U32], 0x2002: ['bpm', U32] },
  0x0002: {
    0x3001: ['enabledMask', U32],
    0x3002: ['chain', (b) => Array.from(b)],
    0x3003: ['effects', u32List],
    0x3004: ['values', f32List],
  },
};
const PRESET_KEYS = [...Object.values(PRESET_FIELDS).flatMap((fields) => Object.values(fields).map(([key]) => key)), 'footswitchMasks'];

/**
 * A preset body (a live buffer after its opcode; a stored preset after its 20-byte head) -> its content, by
 * section and field tag. Unknown or repeated sections and fields, missing fields, and lists whose size does not
 * fit the module and slot counts all throw.
 * @param {Uint8Array} body
 * @param {{ stored?: boolean }} [options] `stored: true` requires section 0004, `false` forbids it; left out, either is accepted
 * @returns {Preset}
 */
export function decodePreset(body, options = {}) {
  /** @type {Record<string, any>} */
  const preset = {};
  const seen = new Set();
  for (const { id, value } of decodeRecords(body, 'preset')) {
    if (seen.has(id)) fail(`preset: section ${hex(id, 4)} appears twice`);
    seen.add(id);
    if (id === 0x0003 || id === 0x0004) {
      const list = u32List(value, `preset section ${hex(id, 4)}`);
      if (list.length !== 2) fail(`preset section ${hex(id, 4)}: ${value.length} bytes, expected 8`);
      preset[id === 0x0003 ? 'footswitchMasks' : 'section4'] = list;
    } else if (PRESET_FIELDS[id]) {
      for (const field of decodeRecords(value, `preset section ${hex(id, 4)}`)) {
        const known = PRESET_FIELDS[id][field.id];
        if (!known) fail(`preset: unknown field ${hex(field.id, 4)} in section ${hex(id, 4)}`);
        if (known[0] in preset) fail(`preset: field ${hex(field.id, 4)} appears twice`);
        preset[known[0]] = known[1](field.value, `preset field ${hex(field.id, 4)}`);
      }
    } else {
      fail(`preset: unknown section ${hex(id, 4)}`);
    }
  }
  for (const key of PRESET_KEYS) if (!(key in preset)) fail(`preset: missing ${key}`);
  if (options.stored === true && !preset.section4) fail('stored preset: missing section 0004');
  if (options.stored === false && preset.section4) fail('live buffer: unexpected section 0004');
  const { moduleCount, slotsPerModule } = preset;
  if (moduleCount < 1 || moduleCount > 32 || slotsPerModule < 1 || slotsPerModule > 64) fail(`preset: ${moduleCount} modules with ${slotsPerModule} slots is not plausible`);
  if (preset.chain.length !== moduleCount || preset.effects.length !== moduleCount || preset.values.length !== moduleCount * slotsPerModule) {
    fail('preset: size of chain, effects or values does not fit the module and slot counts');
  }
  if (new Set(preset.chain).size !== moduleCount || preset.chain.some((m) => m >= moduleCount)) fail(`preset: chain ${hexBytes(preset.chain)} is not an order of the ${moduleCount} modules`);
  const flat = preset.values;
  preset.values = Array.from({ length: moduleCount }, (_, m) => flat.slice(m * slotsPerModule, (m + 1) * slotsPerModule));
  return /** @type {Preset} */ (preset);
}

/** Length of a name field in the name directory and in a stored preset. */
const NAME_FIELD = 16;

function parseSlotNames(d, type) {
  // opcode, one byte per slot (meaning unknown), then one 16-byte name per slot
  const slots = (d.length - 2) / (1 + NAME_FIELD);
  if (!Number.isInteger(slots) || slots < 1) fail(`${type}: ${d.length} bytes is not a whole number of slots`);
  return {
    type,
    flags: Array.from(d.subarray(2, 2 + slots)),
    names: Array.from({ length: slots }, (_, i) => decodeName(d.subarray(2 + slots + NAME_FIELD * i, 2 + slots + NAME_FIELD * (i + 1)), `${type} slot ${i}`)),
  };
}

const moduleNumber = (n, what, max = MODULE_COUNT - 1) => (n <= max ? n : fail(`${what}: module ${n} is not 0 to ${max}`));
const flag = (n, what) => (n <= 1 ? n === 1 : fail(`${what}: state ${n} is not 0 or 1`));

/**
 * @typedef {(
 *   { type: 'currentPreset', index: number } |
 *   { type: 'presetSelected', index: number } |
 *   { type: 'settings', settings: Settings } |
 *   { type: 'names', names: string[] } |
 *   { type: 'live', preset: Preset } |
 *   { type: 'stored', head: number[], name: string, preset: Preset } |
 *   { type: 'irNames' | 'cloneNames', flags: number[], names: string[] } |
 *   { type: 'changed', domain: number } |
 *   { type: 'dirty', dirty: boolean } |
 *   { type: 'parameter', module: number, parameter: number, value: number } |
 *   { type: 'module', module: number, on: boolean } |
 *   { type: 'moduleMask', mask: number } |
 *   { type: 'effect', module: number, effect: number } |
 *   { type: 'chain', order: number[] } |
 *   { type: 'footswitch', footswitch: number, module: number, assigned: boolean } |
 *   { type: 'presetVolume', volume: number } |
 *   { type: 'tempo', bpm: number } |
 *   { type: 'syncChanged' } |
 *   { type: 'ack', status: number }
 * )} PedalMessage
 */

/** What a `12 1B` domain asks to be read again (specification section 6). Domains 3 and 4 are from a public source only. */
export const CHANGED_DOMAINS = Object.freeze({ 1: 'preset', 2: 'names', 3: 'cloneNames', 4: 'irNames' });

/**
 * A message from the pedal -> what it says. Throws a ProtocolError for an opcode, size or value the
 * specification does not describe.
 *
 * `12 43` comes in two sizes: 4 bytes as the answer to a read (`currentPreset`), 6 bytes as the pedal's own
 * report of a preset change (`presetSelected`).
 * @param {Uint8Array} d the joined data of the message's frames
 * @returns {PedalMessage}
 */
export function parsePedalMessage(d) {
  if (d.length < 2) fail(`message of ${d.length} byte(s) has no opcode`);
  const opcode = (d[0] << 8) | d[1];
  const name = hexBytes(d.subarray(0, 2));
  switch (opcode) {
    case 0x1243: {
      if (d.length !== 4 && d.length !== 6) fail(`12 43: ${d.length} bytes, expected 4 (answer) or 6 (report)`);
      const index = d.length === 4 ? readU16(d, 2) : readU32(d, 2);
      if (index >= PRESET_COUNT) fail(`12 43: preset index ${index} is not 0 to ${PRESET_COUNT - 1}`);
      return { type: d.length === 4 ? 'currentPreset' : 'presetSelected', index };
    }
    case 0x1210:
      return { type: 'settings', settings: decodeSettings(d.subarray(2)) };
    case 0x1240: {
      const body = d.subarray(2);
      expectLength(body, PRESET_COUNT * (4 + NAME_FIELD), 'name directory');
      return {
        type: 'names',
        names: Array.from({ length: PRESET_COUNT }, (_, i) => {
          const at = (4 + NAME_FIELD) * i;
          if (readU32(body, at) !== i) fail(`name directory: entry ${i} carries index ${readU32(body, at)}`);
          return decodeName(body.subarray(at + 4, at + 4 + NAME_FIELD), `name directory entry ${i}`);
        }),
      };
    }
    case 0x1241:
      return { type: 'live', preset: decodePreset(d.subarray(2), { stored: false }) };
    case 0x124f: {
      if (d.length < 22) fail(`12 4F: ${d.length} bytes is shorter than its head`);
      const head = Array.from(d.subarray(2, 6));
      if (head.some((b) => b !== 0xff)) fail(`12 4F: head is ${hexBytes(head)}, expected FF FF FF FF`);
      return { type: 'stored', head, name: decodeName(d.subarray(6, 22), 'stored preset'), preset: decodePreset(d.subarray(22), { stored: true }) };
    }
    case 0x1220:
      return /** @type {PedalMessage} */ (parseSlotNames(d, 'irNames'));
    case 0x1224:
      return /** @type {PedalMessage} */ (parseSlotNames(d, 'cloneNames'));
    case 0x121b: {
      expectLength(d, 6, name);
      const domain = readU32(d, 2);
      if (!(domain in CHANGED_DOMAINS)) fail(`12 1B: unknown domain ${domain}`);
      return { type: 'changed', domain };
    }
    case 0x1245:
      expectLength(d, 3, name);
      return { type: 'dirty', dirty: flag(d[2], name) };
    case 0x1248: {
      expectLength(d, 14, name);
      const parameter = readU32(d, 6);
      if (parameter >= PARAMETER_SLOTS) fail(`12 48: parameter number ${parameter} is not 0 to ${PARAMETER_SLOTS - 1}`);
      const value = readF32(d, 10);
      if (!Number.isFinite(value)) fail('12 48: value is not a finite number');
      return { type: 'parameter', module: moduleNumber(readU32(d, 2), name), parameter, value };
    }
    case 0x1249:
      expectLength(d, 10, name);
      return { type: 'module', module: moduleNumber(readU32(d, 2), name), on: flag(readU32(d, 6), name) };
    case 0x124e: {
      expectLength(d, 6, name);
      const mask = readU32(d, 2);
      if (mask >= 1 << MODULE_COUNT) fail(`12 4E: on/off bits ${hex(mask, 4)} name a module above ${MODULE_COUNT - 1}`);
      return { type: 'moduleMask', mask };
    }
    case 0x1247:
      expectLength(d, 10, name);
      return { type: 'effect', module: moduleNumber(readU32(d, 2), name), effect: readU32(d, 6) };
    case 0x1244: {
      expectLength(d, 2 + MODULE_COUNT, name);
      const order = Array.from(d.subarray(2));
      if (new Set(order).size !== MODULE_COUNT || order.some((m) => m >= MODULE_COUNT)) fail(`12 44: ${hexBytes(order)} is not an order of the ${MODULE_COUNT} modules`);
      return { type: 'chain', order };
    }
    case 0x124d:
      expectLength(d, 5, name);
      if (d[2] > 1) fail(`12 4D: footswitch ${d[2]} is not 0 or 1`);
      return { type: 'footswitch', footswitch: d[2], module: moduleNumber(d[3], name, CLONE_MODULE - 1), assigned: flag(d[4], name) };
    case 0x1242: {
      if (d.length < 6) fail(`12 42: ${d.length} bytes is shorter than its head`);
      const field = readU16(d, 2);
      const length = readU16(d, 4);
      if (field === 0x2001 && length === 1 && d.length === 7) {
        if (d[6] > VOLUME_MAX) fail(`12 42: preset volume ${d[6]} is above ${VOLUME_MAX}`);
        return { type: 'presetVolume', volume: d[6] };
      }
      if (field === 0x2002 && length === 4 && d.length === 10) {
        const bpm = readU32(d, 6);
        if (bpm < TEMPO_MIN || bpm > TEMPO_MAX) fail(`12 42: tempo ${bpm} is not ${TEMPO_MIN} to ${TEMPO_MAX}`);
        return { type: 'tempo', bpm };
      }
      if (field === 0x3005 && length === 1 && d.length === 7 && d[6] === 1) return { type: 'syncChanged' };
      return fail(`12 42: unknown field or size: ${hexBytes(d)}`);
    }
    case 0x1408:
      expectLength(d, 3, name);
      return { type: 'ack', status: d[2] };
    default:
      return fail(`unknown opcode ${name} (${d.length} bytes)`);
  }
}

/** The settings in the order of the specification's table; for documentation and user interfaces. */
export { SETTINGS };
