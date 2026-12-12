// Encoders for what the pedal sends: the simulated pedal's side of the protocol, and a way for tests to make
// answers out of invented data. The layouts are those of specification sections 5, 6 and 8.

import { u16, u32, f32 } from '../bytes.js';
import { SETTING_BY_TAG } from '../constants.js';

const record = (id, value) => [...u16(id), ...u16(value.length), ...value];

/** A name as a zero-padded field. @param {string} name @param {number} [size] */
export function nameField(name, size = 16) {
  if (name.length > size) throw new RangeError(`name ${JSON.stringify(name)} is longer than ${size}`);
  const out = new Array(size).fill(0);
  for (let i = 0; i < name.length; i++) out[i] = name.charCodeAt(i) & 0x7f;
  return out;
}

/**
 * The sections of a preset; with `stored`, section 0004 is added.
 * @param {import('../messages.js').Preset} p
 * @param {{ stored?: boolean }} [options]
 * @returns {number[]}
 */
export function encodePresetBody(p, { stored = false } = {}) {
  const body = [
    ...record(0x00ff, [...record(0x0001, u32(p.formatVersion)), ...record(0x0002, p.signature)]),
    ...record(0x0000, [...record(0x1001, u32(p.moduleCount)), ...record(0x1002, u32(p.slotsPerModule)), ...record(0x1003, u32(p.layout))]),
    ...record(0x0001, [...record(0x2001, u32(p.volume)), ...record(0x2002, u32(p.bpm))]),
    ...record(0x0002, [
      ...record(0x3001, u32(p.enabledMask)),
      ...record(0x3002, p.chain),
      ...record(0x3003, p.effects.flatMap(u32)),
      ...record(0x3004, p.values.flat().flatMap(f32)),
    ]),
    ...record(0x0003, p.footswitchMasks.flatMap(u32)),
  ];
  if (stored) body.push(...record(0x0004, (p.section4 ?? [1, 1]).flatMap(u32)));
  return body;
}

/** The answer to `12 41`. @param {import('../messages.js').Preset} preset */
export const encodeLive = (preset) => Uint8Array.from([0x12, 0x41, ...encodePresetBody(preset)]);

/** The answer to `12 4F`. @param {string} name @param {import('../messages.js').Preset} preset */
export const encodeStored = (name, preset) => Uint8Array.from([0x12, 0x4f, 0xff, 0xff, 0xff, 0xff, ...nameField(name), ...encodePresetBody(preset, { stored: true })]);

/** The answer to `12 40`. @param {string[]} names */
export const encodeNames = (names) => Uint8Array.from([0x12, 0x40, ...names.flatMap((name, i) => [...u32(i), ...nameField(name)])]);

/** The answer to `12 20` or `12 24`. @param {number} second 0x20 or 0x24 @param {number[]} flags @param {string[]} names */
export const encodeSlotNames = (second, flags, names) => Uint8Array.from([0x12, second, ...flags, ...names.flatMap((name) => nameField(name))]);

/**
 * The answer to `12 10`.
 * @param {{ tag: number, bytes: number[] }[]} records in the order to send
 */
export const encodeSettings = (records) => Uint8Array.from([0x12, 0x10, ...records.flatMap(({ tag, bytes }) => record(tag, bytes))]);

/**
 * A setting's value -> the bytes of its record.
 * @param {number} tag @param {number | number[]} value
 * @returns {number[]}
 */
export function settingBytes(tag, value) {
  const definition = SETTING_BY_TAG.get(tag);
  if (!definition) throw new RangeError(`unknown settings tag ${tag.toString(16)}`);
  if (definition.type === 'u32') return u32(/** @type {number} */ (value));
  if (definition.type === 'u8' || definition.type === 'i8') return [/** @type {number} */ (value) & 255];
  if (definition.type === 'u16list') return /** @type {number[]} */ (value).flatMap(u16);
  return Array.from(/** @type {number[]} */ (value));
}

/** Reports and acknowledgements. */
export const report = Object.freeze({
  ack: (status = 0) => Uint8Array.of(0x14, 0x08, status),
  currentPreset: (index) => Uint8Array.from([0x12, 0x43, ...u16(index)]),
  presetSelected: (index) => Uint8Array.from([0x12, 0x43, ...u32(index)]),
  changed: (domain) => Uint8Array.from([0x12, 0x1b, ...u32(domain)]),
  dirty: (dirty) => Uint8Array.of(0x12, 0x45, dirty ? 1 : 0),
  parameter: (module, parameter, value) => Uint8Array.from([0x12, 0x48, ...u32(module), ...u32(parameter), ...f32(value)]),
  module: (module, on) => Uint8Array.from([0x12, 0x49, ...u32(module), ...u32(on ? 1 : 0)]),
  moduleMask: (mask) => Uint8Array.from([0x12, 0x4e, ...u32(mask)]),
  effect: (module, effect) => Uint8Array.from([0x12, 0x47, ...u32(module), ...u32(effect)]),
  chain: (order) => Uint8Array.from([0x12, 0x44, ...order]),
  footswitch: (footswitch, module, assigned) => Uint8Array.of(0x12, 0x4d, footswitch, module, assigned ? 1 : 0),
  presetVolume: (volume) => Uint8Array.of(0x12, 0x42, 0x01, 0x20, 0x01, 0x00, volume),
  tempo: (bpm) => Uint8Array.from([0x12, 0x42, 0x02, 0x20, 0x04, 0x00, ...u32(bpm)]),
  syncChanged: () => Uint8Array.of(0x12, 0x42, 0x05, 0x30, 0x01, 0x00, 0x01),
});
