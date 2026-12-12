// Numbers and tables of the protocol. Section numbers refer to the protocol specification
// (docs/protocol/README.md in the research repository).

/** Presets on the pedal: indexes 0-49 are the user presets P01-P50, 50-99 the factory presets F01-F50 (8.1). */
export const PRESET_COUNT = 100;
export const USER_PRESET_COUNT = 50;

/** Module numbers (8.2). Module 9 is the Clone side of the AMP. */
export const MODULES = Object.freeze(['NR', 'FX1', 'DRV', 'AMP', 'IR', 'EQ', 'FX2', 'DLY', 'RVB', 'Clone']);
export const MODULE_COUNT = MODULES.length;
/** Bit of the on/off bits that switches the AMP from its factory models to Clone. */
export const CLONE_MODULE = 9;

export const TEMPO_MIN = 40;
export const TEMPO_MAX = 260;
export const VOLUME_MAX = 100;

/**
 * Note divisions of a synced delay time, by value 0-10 (8.3). Observed for a delay; whether the Rate parameters
 * of the modulation effects show the same names is unknown.
 */
export const NOTE_DIVISIONS = Object.freeze(['1/1', '1/2', '1/2D', '1/2T', '1/4', '1/4D', '1/4T', '1/8', '1/8D', '1/8T', '1/16']);
/** The value a Time or Rate slot takes when its Sync switch is turned on. */
export const SYNC_ON_DIVISION = 4;

/** Label of a preset index as the pedal shows it: 0 -> "P01", 83 -> "F34". */
export function presetLabel(index) {
  if (!Number.isInteger(index) || index < 0 || index >= PRESET_COUNT) throw new RangeError(`preset index ${index} is not 0 to ${PRESET_COUNT - 1}`);
  return `${index < USER_PRESET_COUNT ? 'P' : 'F'}${String((index % USER_PRESET_COUNT) + 1).padStart(2, '0')}`;
}

/**
 * @typedef {object} SettingDefinition
 * @property {number} tag
 * @property {string} key name used by this library
 * @property {number} size bytes of the record's value on this pedal
 * @property {'u8' | 'i8' | 'u32' | 'bytes' | 'u16list'} type
 * @property {[number, number] | null} write allowed values for a write with 11 11, or null when no write is verified
 * @property {string} note
 */

/**
 * The records of the settings block, in the order this pedal sends them (8.5). A decoder goes by tag, never by
 * position. `write` is set for the twelve tags whose write was verified on the pedal. The ranges are those of the
 * public editor and the manual, and both ends of each were written and read back: brightness 0 and 10, master
 * volume 0 and 100, the four levels -20 and 20, each stored as written (a negative level as one signed byte);
 * the on/off settings and the jack type have no values beyond those written (8.5, gap 8). What the pedal does
 * with a value outside a range is unknown: the guard refuses it.
 * @type {readonly SettingDefinition[]}
 */
export const SETTINGS = Object.freeze([
  { tag: 0x0101, key: 'firmware', size: 4, type: 'bytes', write: null, note: 'firmware version, last number first' },
  { tag: 0x0102, key: 'presetFormat', size: 4, type: 'u32', write: null, note: 'preset format version' },
  { tag: 0x0202, key: 'masterVolume', size: 4, type: 'u32', write: [0, 100], note: 'master volume' },
  { tag: 0x0201, key: 'tuner', size: 1, type: 'u8', write: null, note: 'tuner on/off (meaning from a public source)' },
  { tag: 0x0203, key: 'brightness', size: 1, type: 'u8', write: [0, 10], note: 'display brightness' },
  { tag: 0x0301, key: 'inputLevel', size: 1, type: 'i8', write: [-20, 20], note: 'input level, dB' },
  { tag: 0x0401, key: 'usbRecordLevel', size: 1, type: 'i8', write: [-20, 20], note: 'USB / FX record level, dB' },
  { tag: 0x0402, key: 'monitorLevel', size: 1, type: 'i8', write: [-20, 20], note: 'monitor level, dB' },
  { tag: 0x0403, key: 'reAmpState', size: 1, type: 'u8', write: null, note: 're-amp (meaning from a public source)' },
  { tag: 0x0404, key: 'usbRecordMode', size: 1, type: 'u8', write: [0, 1], note: 'USB record mode: 0 dry, 1 wet' },
  { tag: 0x0405, key: 'bluetoothRecordLevel', size: 1, type: 'i8', write: [-20, 20], note: 'Bluetooth record level, dB' },
  { tag: 0x0406, key: 'reAmp', size: 1, type: 'u8', write: [0, 1], note: 're-amp, the tag the public editor writes' },
  { tag: 0x0204, key: 'eco', size: 1, type: 'u8', write: [0, 1], note: 'energy saving' },
  { tag: 0x0501, key: 'jackType', size: 1, type: 'u8', write: [0, 2], note: 'EXP/FS jack: 0 expression pedal, 1 single footswitch, 2 dual footswitch' },
  { tag: 0x0408, key: 'footswitchTargets', size: 6, type: 'u16list', write: null, note: 'external footswitch targets: single, dual first, dual second; written with 11 16' },
  { tag: 0x0409, key: 'expression', size: 2, type: 'bytes', write: null, note: 'second byte: expression pedal target, written with 11 17; first byte unknown' },
  { tag: 0x0205, key: 'powerConfirm', size: 1, type: 'u8', write: [0, 1], note: 'power confirm' },
  { tag: 0x0206, key: 'batteryOnly', size: 1, type: 'u8', write: [0, 1], note: 'battery-only mode' },
].map(Object.freeze));

/** @type {ReadonlyMap<number, SettingDefinition>} */
export const SETTING_BY_TAG = new Map(SETTINGS.map((s) => [s.tag, s]));
/** @type {ReadonlyMap<string, SettingDefinition>} */
export const SETTING_BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

/** EXP/FS jack types (settings tag 0501). */
export const JACK = Object.freeze({ expression: 0, singleFootswitch: 1, dualFootswitch: 2 });
/** Byte positions in record 0408 that 11 16 writes, with the jack type each belongs to. */
export const FOOTSWITCH_SLOTS = Object.freeze({ 0: JACK.singleFootswitch, 2: JACK.dualFootswitch, 4: JACK.dualFootswitch });
/** The one position in record 0409 that 11 17 writes. */
export const EXPRESSION_SLOT = 1;
/** Target names from the public editor; not compared with the pedal's own menu. */
export const FOOTSWITCH_TARGETS = Object.freeze(['Preset-', 'Preset+', 'Tap Tempo', 'NR', 'FX1', 'DRV', 'AMP', 'IR', 'EQ', 'FX2', 'DLY', 'RVB', 'CTRL 1', 'CTRL 2', 'Drum', 'REC/Play', 'Loop Stop', 'Tuner']);
export const EXPRESSION_TARGETS = Object.freeze(['VOL', 'FX1', 'DRV', 'AMP', 'IR', 'FX2', 'DLY', 'RVB']);

/** Longest preset name, in characters. */
export const NAME_LENGTH = 10;
const NAME_EXCLUDED = '"$?^`|';

/**
 * A preset name that may be written: 1 to 10 characters of printable ASCII without " $ ? ^ ` |, not starting
 * with a space (8.6: the public editor's character set).
 * @param {unknown} name
 * @returns {boolean}
 */
export function isValidName(name) {
  if (typeof name !== 'string' || name.length < 1 || name.length > NAME_LENGTH || name[0] === ' ') return false;
  for (const ch of name) {
    const c = ch.charCodeAt(0);
    if (ch.length !== 1 || c < 0x20 || c > 0x7e || NAME_EXCLUDED.includes(ch)) return false;
  }
  return true;
}

/**
 * A chain order that may be written (8.4): the ten modules, Clone last, and DRV, AMP, IR, EQ next to each other
 * in that order. These are the 720 orders the public editor offers; whether the pedal accepts others is unknown.
 * @param {ArrayLike<number>} order
 * @returns {boolean}
 */
export function isValidChain(order) {
  if (order == null || order.length !== MODULE_COUNT) return false;
  const seen = new Set(Array.from(order));
  if (seen.size !== MODULE_COUNT) return false;
  for (let m = 0; m < MODULE_COUNT; m++) if (!seen.has(m)) return false;
  if (order[MODULE_COUNT - 1] !== CLONE_MODULE) return false;
  const drv = Array.from(order).indexOf(2);
  return drv + 3 < MODULE_COUNT - 1 && order[drv + 1] === 3 && order[drv + 2] === 4 && order[drv + 3] === 5;
}

/**
 * The control changes verified on this pedal, on MIDI channel 1 (section 2), with the values this library sends.
 * `values` is either a [min, max] range or a list of the only values allowed.
 * `confirm: true` marks a control change that erases something the user made: it needs `{ confirm: true }`.
 * Two do: 64 deletes the loop, and 67 (the placement) empties the looper as well: on 11 December a stopped loop
 * was gone after Post was changed to Pre, while the two volumes left it alone.
 * The looper ones (60, 62, 64-67) are of 11 December, each seen on the looper screen; for 60 and 64 only 127 was
 * sent, so only 127 is allowed. Not here on purpose, because they were never sent: 29 footswitch mode, 71/72 CTRL,
 * and 61 and 63, which no source lists.
 */
export const CONTROL_CHANGES = Object.freeze({
  1: { name: 'preset select', range: [1, 100] },
  6: { name: 'master volume', range: [0, 100] },
  7: { name: 'preset volume', range: [0, 100] },
  22: { name: 'bank -', only: [127] },
  23: { name: 'bank +', only: [127] },
  24: { name: 'preset -', only: [127] },
  25: { name: 'preset +', only: [127] },
  43: { name: 'NR on/off', only: [0, 127] },
  44: { name: 'FX1 on/off', only: [0, 127] },
  45: { name: 'DRV on/off', only: [0, 127] },
  46: { name: 'AMP on/off', only: [0, 127] },
  47: { name: 'IR on/off', only: [0, 127] },
  48: { name: 'EQ on/off', only: [0, 127] },
  49: { name: 'FX2 on/off', only: [0, 127] },
  50: { name: 'DLY on/off', only: [0, 127] },
  51: { name: 'RVB on/off', only: [0, 127] },
  58: { name: 'tuner', only: [0, 127] },
  59: { name: 'looper screen', only: [0, 127] },
  60: { name: 'looper record', only: [127] },
  62: { name: 'looper play/stop', only: [0, 127] },
  64: { name: 'looper delete', only: [127], confirm: true },
  65: { name: 'looper record volume', range: [0, 100] },
  66: { name: 'looper play volume', range: [0, 100] },
  67: { name: 'looper placement', only: [0, 127], confirm: true },
  68: { name: 'tempo, high part', range: [0, 2] },
  69: { name: 'tempo, low part', range: [0, 127] },
  70: { name: 'tap tempo', only: [127] },
  92: { name: 'drum editor', only: [0, 127] },
  93: { name: 'drums play/stop', only: [0, 127] },
  94: { name: 'drum rhythm', range: [0, 9] },
  95: { name: 'drum volume', range: [0, 100] },
});
/** Looper placement by the value of control change 67: 127 puts the looper before the effects, 0 after them. */
export const LOOPER_PLACEMENTS = Object.freeze({ pre: 127, post: 0 });
/** First module on/off control change: 43 is module 0 (NR), 51 is module 8 (RVB). */
export const CC_MODULE_BASE = 43;
/** Status byte of a control change on MIDI channel 1. */
export const CC_STATUS = 0xb0;
/** The ten drum rhythms by value 0-9, as read on the pedal. */
export const DRUM_RHYTHMS = Object.freeze(['Metro 1/4', 'Metro 2/4', 'Metro 3/4', 'Metro 4/4', 'Metro 5/4', 'Metro 6/4', 'Metro 7/4', 'Metro 6/8', 'Metro 7/8', 'Metro 9/8']);
