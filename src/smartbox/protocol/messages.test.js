import test from 'node:test';
import assert from 'node:assert/strict';
import { build, cc, parsePedalMessage, decodeSettings, decodePreset, decodeRecords, ProtocolError } from './messages.js';
import { SETTINGS, isValidName, isValidChain, presetLabel, NOTE_DIVISIONS } from './constants.js';
import { fromHex, hexBytes, u16, u32, f32 } from './bytes.js';
import { encodeLive, encodeStored, encodeNames, encodeSlotNames, encodeSettings, encodePresetBody, settingBytes, report } from './sim/encode.js';
import { createFactoryState } from './sim/pedal.js';
import { inventedCatalog } from './testkit/fixtures.js';

const h = (message) => hexBytes(message);
const parse = (text) => parsePedalMessage(typeof text === 'string' ? fromHex(text) : text);
const bad = (text, pattern) => assert.throws(() => parse(text), (e) => e instanceof ProtocolError && (!pattern || pattern.test(e.message)), String(text));
const record = (id, value) => [...u16(id), ...u16(value.length), ...value];

/** An invented preset with a different value in every place, so that a decoder cannot mix places up. */
function inventedPreset() {
  return {
    formatVersion: 1,
    signature: [9, 8, 7, 6],
    moduleCount: 10,
    slotsPerModule: 8,
    layout: 2,
    volume: 77,
    bpm: 133,
    enabledMask: 0x2a5,
    chain: [0, 6, 1, 2, 3, 4, 5, 8, 7, 9],
    effects: Array.from({ length: 10 }, (_, m) => 0x01000000 * m + 0x100 + m),
    values: Array.from({ length: 10 }, (_, m) => Array.from({ length: 8 }, (_, s) => Math.fround(m * 10 + s + 0.25))),
    footswitchMasks: [0x14, 0x180],
  };
}

// --- builders ---------------------------------------------------------------------------------------------------

test('read builders', () => {
  assert.equal(h(build.readCurrentPreset()), '12 43');
  assert.equal(h(build.readSettings()), '12 10');
  assert.equal(h(build.readNames()), '12 40');
  assert.equal(h(build.readLive()), '12 41');
  assert.equal(h(build.readIrNames()), '12 20');
  assert.equal(h(build.readCloneNames()), '12 24');
  assert.equal(h(build.readStored(0)), '12 4F 00 00 00 00');
  assert.equal(h(build.readStored(99)), '12 4F 63 00 00 00');
  for (const index of [-1, 100, 1.5, '3', null, undefined, NaN]) assert.throws(() => build.readStored(index), RangeError);
});

test('live write builders', () => {
  assert.equal(h(build.selectPreset(84)), '11 43 54 00 00 00');
  assert.equal(h(build.setModule(0, false)), '11 49 00 00 00 00 00 00 00 00');
  assert.equal(h(build.setModule(2, true)), '11 49 02 00 00 00 01 00 00 00');
  assert.equal(h(build.setAmpMode(true)), '11 49 09 00 00 00 01 00 00 00');
  assert.equal(h(build.setAmpMode(false)), '11 49 09 00 00 00 00 00 00 00');
  assert.equal(h(build.setEffect(1, 0x21)), '11 47 01 00 00 00 01 00 00 00 21 00 00 00');
  assert.equal(h(build.setEffect(7, 0x12000034)), '11 47 07 00 00 00 07 00 00 00 34 00 00 12');
  assert.equal(h(build.setParameter(0, 0, 16)), '11 48 00 00 00 00 00 00 00 00 00 00 80 41');
  assert.equal(h(build.setParameter(7, 3, 1)), '11 48 07 00 00 00 03 00 00 00 00 00 80 3F');
  assert.equal(h(build.setParameter(7, 1, 382)), '11 48 07 00 00 00 01 00 00 00 00 00 BF 43');
  assert.equal(h(build.setParameter(5, 2, -50)), '11 48 05 00 00 00 02 00 00 00 00 00 48 C2');
  assert.equal(h(build.setParameter(6, 1, 0.5)), '11 48 06 00 00 00 01 00 00 00 00 00 00 3F');
  assert.equal(h(build.setChain([0, 1, 2, 3, 4, 5, 7, 6, 8, 9])), '11 44 00 01 02 03 04 05 07 06 08 09');
  assert.equal(h(build.setPresetVolume(99)), '11 42 01 20 01 00 63');
  assert.equal(h(build.setTempo(121)), '11 42 02 20 01 00 79 00');
  assert.equal(h(build.setTempo(260)), '11 42 02 20 01 00 04 01');
  assert.equal(h(build.assignFootswitch(0, 0, true)), '11 4D 00 00 01');
  assert.equal(h(build.assignFootswitch(1, 8, false)), '11 4D 01 08 00');
});

test('live write builders refuse arguments outside the verified ranges', () => {
  const refused = [
    () => build.selectPreset(100), () => build.selectPreset(-1), () => build.selectPreset(1.5),
    () => build.setModule(9, true), () => build.setModule(0, 1), () => build.setModule(-1, true), () => build.setAmpMode(1),
    () => build.setEffect(10, 1), () => build.setEffect(1, -1), () => build.setEffect(1, 2 ** 32), () => build.setEffect(1, 1.5),
    () => build.setParameter(10, 0, 1), () => build.setParameter(0, 8, 1), () => build.setParameter(0, 0, NaN),
    () => build.setParameter(0, 0, Infinity), () => build.setParameter(0, 0, 10001), () => build.setParameter(0, 0, '5'),
    () => build.setChain([0, 1, 2, 3, 4, 5, 6, 7, 9, 8]), () => build.setChain([2, 0, 3, 4, 5, 1, 6, 7, 8, 9]), () => build.setChain([0, 1, 2]),
    () => build.setChain(null), () => build.setPresetVolume(101), () => build.setPresetVolume(-1), () => build.setTempo(39), () => build.setTempo(261),
    () => build.assignFootswitch(2, 0, true), () => build.assignFootswitch(0, 9, true), () => build.assignFootswitch(0, 0, 1),
  ];
  for (const attempt of refused) assert.throws(attempt, RangeError, attempt.toString());
});

test('persistent write builders need confirm: true and build the verified frames', () => {
  const ok = { confirm: true };
  assert.equal(h(build.setSetting('brightness', 1, ok)), '11 11 03 02 00 00 01 00 00 00');
  assert.equal(h(build.setSetting(0x0501, 2, ok)), '11 11 01 05 00 00 02 00 00 00');
  assert.equal(h(build.setSetting('monitorLevel', -19, ok)), '11 11 02 04 00 00 ED FF FF FF');
  assert.equal(h(build.setSetting('masterVolume', 100, ok)), '11 11 02 02 00 00 64 00 00 00');
  assert.equal(h(build.setFootswitchTarget(0, 3, ok)), '11 16 00 03');
  assert.equal(h(build.setFootswitchTarget(4, 13, ok)), '11 16 04 0D');
  assert.equal(h(build.setExpressionTarget(1, ok)), '11 17 01 01');
  assert.equal(h(build.savePreset(49, 'Test 1', ok)), '11 4A 31 00 00 00 54 65 73 74 20 31 00 00 00 00 00 00 00');
  assert.equal(h(build.renamePreset(49, 'ABCDEFGHIJ', ok)), '11 4C 31 00 00 00 41 42 43 44 45 46 47 48 49 4A');
  // copy: destination, then source, 16 bits each; the two frames sent to the pedal (specification section 9)
  assert.equal(h(build.copyPreset(49, 50, ok)), '11 4B 31 00 32 00');
  assert.equal(h(build.copyPreset(49, 99, ok)), '11 4B 31 00 63 00');
  assert.equal(h(build.copyPreset(0, 1, ok)), '11 4B 00 00 01 00');
  for (const options of [undefined, {}, { confirm: false }, { confirm: 'yes' }, { confirm: 1 }, null]) {
    assert.throws(() => build.setSetting('brightness', 1, options), /confirm: true/);
    assert.throws(() => build.setFootswitchTarget(0, 3, options), /confirm: true/);
    assert.throws(() => build.setExpressionTarget(1, options), /confirm: true/);
    assert.throws(() => build.savePreset(49, 'Test 1', options), /confirm: true/);
    assert.throws(() => build.renamePreset(49, 'Test 1', options), /confirm: true/);
    assert.throws(() => build.copyPreset(49, 50, options), /confirm: true/);
  }
});

test('persistent write builders refuse what was not verified', () => {
  const ok = { confirm: true };
  const refused = [
    () => build.setSetting('brightness', 11, ok), () => build.setSetting('brightness', -1, ok), () => build.setSetting('inputLevel', 21, ok),
    () => build.setSetting('firmware', 1, ok), () => build.setSetting('presetFormat', 2, ok), () => build.setSetting('tuner', 1, ok),
    () => build.setSetting('reAmpState', 1, ok), () => build.setSetting('footswitchTargets', 1, ok), () => build.setSetting('expression', 1, ok),
    () => build.setSetting('nothing', 1, ok), () => build.setSetting(0x0207, 1, ok), () => build.setSetting('eco', 0.5, ok),
    () => build.setFootswitchTarget(1, 0, ok), () => build.setFootswitchTarget(6, 0, ok), () => build.setFootswitchTarget(0, 18, ok), () => build.setFootswitchTarget('0', 1, ok),
    () => build.setExpressionTarget(8, ok), () => build.setExpressionTarget(-1, ok),
    () => build.savePreset(50, 'Name', ok), () => build.savePreset(-1, 'Name', ok), () => build.renamePreset(99, 'Name', ok),
    () => build.savePreset(0, '', ok), () => build.savePreset(0, 'elevenchars', ok), () => build.savePreset(0, ' lead', ok),
    () => build.savePreset(0, 'a?b', ok), () => build.savePreset(0, 'a"b', ok), () => build.savePreset(0, 'a$b', ok), () => build.savePreset(0, 'a^b', ok),
    () => build.savePreset(0, 'a`b', ok), () => build.savePreset(0, 'a|b', ok), () => build.savePreset(0, 'café', ok), () => build.savePreset(0, 'tab\t', ok),
    () => build.copyPreset(50, 0, ok), () => build.copyPreset(99, 0, ok), () => build.copyPreset(-1, 0, ok), () => build.copyPreset(0, 100, ok),
    () => build.copyPreset(0, -1, ok), () => build.copyPreset(7, 7, ok), () => build.copyPreset(0.5, 1, ok), () => build.copyPreset('1', 2, ok), () => build.copyPreset(1, '2', ok),
    () => build.renamePreset(0, 42, ok), () => build.renamePreset(0, '\u{1F3B8}', ok),
  ];
  for (const attempt of refused) assert.throws(attempt, RangeError, attempt.toString());
  // the twelve settings with a verified write, and no other
  assert.deepEqual(SETTINGS.filter((s) => s.write).map((s) => s.tag.toString(16).padStart(4, '0')).sort(),
    ['0202', '0203', '0204', '0205', '0206', '0301', '0401', '0402', '0404', '0405', '0406', '0501']);
});

test('control change builders', () => {
  assert.equal(h(cc.selectPreset(49)), 'B0 01 32');
  assert.equal(h(cc.selectPreset(0)), 'B0 01 01');
  assert.equal(h(cc.selectPreset(99)), 'B0 01 64');
  assert.equal(h(cc.presetUp()), 'B0 19 7F');
  assert.equal(h(cc.presetDown()), 'B0 18 7F');
  assert.equal(h(cc.bankUp()), 'B0 17 7F');
  assert.equal(h(cc.bankDown()), 'B0 16 7F');
  assert.equal(h(cc.masterVolume(36)), 'B0 06 24');
  assert.equal(h(cc.presetVolume(99)), 'B0 07 63');
  assert.equal(h(cc.module(7, false)), 'B0 32 00');
  assert.equal(h(cc.module(7, true)), 'B0 32 7F');
  assert.equal(h(cc.module(0, true)), 'B0 2B 7F');
  assert.equal(h(cc.module(8, true)), 'B0 33 7F');
  assert.deepEqual(cc.tempo(130).map(h), ['B0 44 01', 'B0 45 02']);
  assert.deepEqual(cc.tempo(120).map(h), ['B0 44 00', 'B0 45 78']);
  assert.deepEqual(cc.tempo(260).map(h), ['B0 44 02', 'B0 45 04']);
  assert.deepEqual(cc.tempo(40).map(h), ['B0 44 00', 'B0 45 28']);
  assert.equal(h(cc.tapTempo()), 'B0 46 7F');
  assert.equal(h(cc.tuner(true)), 'B0 3A 7F');
  assert.equal(h(cc.tuner(false)), 'B0 3A 00');
  assert.equal(h(cc.looperScreen(true)), 'B0 3B 7F');
  assert.equal(h(cc.drumEditor(true)), 'B0 5C 7F');
  assert.equal(h(cc.drumEditor(false)), 'B0 5C 00');
  assert.equal(h(cc.drumPlay(true)), 'B0 5D 7F');
  assert.equal(h(cc.drumRhythm(7)), 'B0 5E 07');
  assert.equal(h(cc.drumVolume(36)), 'B0 5F 24');
  // the looper, as sent to the pedal on 11 December
  assert.equal(h(cc.looperRecord()), 'B0 3C 7F');
  assert.equal(h(cc.looperPlay(true)), 'B0 3E 7F');
  assert.equal(h(cc.looperPlay(false)), 'B0 3E 00');
  assert.equal(h(cc.looperDelete({ confirm: true })), 'B0 40 7F');
  assert.equal(h(cc.looperRecordVolume(80)), 'B0 41 50');
  assert.equal(h(cc.looperPlayVolume(96)), 'B0 42 60');
  assert.equal(h(cc.looperPlacement('pre', { confirm: true })), 'B0 43 7F');
  assert.equal(h(cc.looperPlacement('post', { confirm: true })), 'B0 43 00');
  const refused = [
    () => cc.selectPreset(100), () => cc.selectPreset(-1), () => cc.masterVolume(101), () => cc.presetVolume(-1), () => cc.module(9, true),
    () => cc.module(0, 1), () => cc.tempo(39), () => cc.tempo(261), () => cc.tuner(127), () => cc.drumRhythm(10), () => cc.drumVolume(101), () => cc.drumVolume(1.5),
    () => cc.looperPlay(127), () => cc.looperPlay(0), () => cc.looperRecordVolume(101), () => cc.looperRecordVolume(-1), () => cc.looperPlayVolume(101),
    () => cc.looperPlayVolume(50.5), () => cc.looperPlacement(127, { confirm: true }), () => cc.looperPlacement('Pre', { confirm: true }), () => cc.looperPlacement('toString', { confirm: true }), () => cc.looperPlacement(undefined, { confirm: true }),
    () => cc.looperPlacement(127), () => cc.looperPlacement('middle'),
  ];
  for (const attempt of refused) assert.throws(attempt, RangeError, attempt.toString());
});

test('names, chains and labels', () => {
  for (const name of ['A', 'ABCDEFGHIJ', 'a b', "it's #1!", 'x~{}[]()']) assert.equal(isValidName(name), true, name);
  for (const name of ['', 'ABCDEFGHIJK', ' a', 'a"', 'ü', null, 5]) assert.equal(isValidName(name), false, String(name));
  assert.equal(isValidChain([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), true);
  assert.equal(isValidChain([1, 0, 6, 7, 8, 2, 3, 4, 5, 9]), true);
  assert.equal(isValidChain([0, 1, 2, 3, 4, 6, 5, 7, 8, 9]), false);
  assert.equal(presetLabel(0), 'P01');
  assert.equal(presetLabel(49), 'P50');
  assert.equal(presetLabel(50), 'F01');
  assert.equal(presetLabel(83), 'F34');
  assert.throws(() => presetLabel(100), RangeError);
  assert.equal(NOTE_DIVISIONS.length, 11);
});

// --- parsers ----------------------------------------------------------------------------------------------------

test('12 43: the answer carries 16 bits, the report 32', () => {
  assert.deepEqual(parse('12 43 53 00'), { type: 'currentPreset', index: 83 });
  assert.deepEqual(parse('12 43 31 00 00 00'), { type: 'presetSelected', index: 49 });
  assert.deepEqual(parse(report.currentPreset(7)), { type: 'currentPreset', index: 7 });
  assert.deepEqual(parse(report.presetSelected(99)), { type: 'presetSelected', index: 99 });
  bad('12 43', /expected 4/);
  bad('12 43 00', /expected 4/);
  bad('12 43 00 00 00', /expected 4/);
  bad('12 43 64 00', /preset index 100/);
  bad('12 43 00 01 00 00', /preset index 256/);
});

test('short reports and the acknowledgement', () => {
  assert.deepEqual(parse('12 1B 01 00 00 00'), { type: 'changed', domain: 1 });
  assert.deepEqual(parse('12 1B 02 00 00 00'), { type: 'changed', domain: 2 });
  assert.deepEqual(parse('12 1B 04 00 00 00'), { type: 'changed', domain: 4 });
  assert.deepEqual(parse('12 45 01'), { type: 'dirty', dirty: true });
  assert.deepEqual(parse('12 45 00'), { type: 'dirty', dirty: false });
  assert.deepEqual(parse('12 48 00 00 00 00 00 00 00 00 00 00 80 41'), { type: 'parameter', module: 0, parameter: 0, value: 16 });
  assert.deepEqual(parse(report.parameter(7, 1, 0.75)), { type: 'parameter', module: 7, parameter: 1, value: 0.75 });
  assert.deepEqual(parse(report.parameter(5, 2, -12)), { type: 'parameter', module: 5, parameter: 2, value: -12 });
  assert.deepEqual(parse('12 49 07 00 00 00 00 00 00 00'), { type: 'module', module: 7, on: false });
  assert.deepEqual(parse('12 49 09 00 00 00 01 00 00 00'), { type: 'module', module: 9, on: true });
  assert.deepEqual(parse('12 4E A5 02 00 00'), { type: 'moduleMask', mask: 0x2a5 });
  assert.deepEqual(parse('12 47 01 00 00 00 78 56 34 12'), { type: 'effect', module: 1, effect: 0x12345678 });
  assert.deepEqual(parse('12 44 00 02 03 04 05 01 06 07 08 09'), { type: 'chain', order: [0, 2, 3, 4, 5, 1, 6, 7, 8, 9] });
  assert.deepEqual(parse('12 4D 00 00 01'), { type: 'footswitch', footswitch: 0, module: 0, assigned: true });
  assert.deepEqual(parse('12 4D 01 08 00'), { type: 'footswitch', footswitch: 1, module: 8, assigned: false });
  assert.deepEqual(parse('12 42 01 20 01 00 63'), { type: 'presetVolume', volume: 99 });
  assert.deepEqual(parse('12 42 02 20 04 00 82 00 00 00'), { type: 'tempo', bpm: 130 });
  assert.deepEqual(parse('12 42 02 20 04 00 04 01 00 00'), { type: 'tempo', bpm: 260 });
  assert.deepEqual(parse('12 42 05 30 01 00 01'), { type: 'syncChanged' });
  assert.deepEqual(parse('14 08 00'), { type: 'ack', status: 0 });
  assert.deepEqual(parse('14 08 01'), { type: 'ack', status: 1 });
});

test('the encoders of the simulated pedal and the parser agree on every report', () => {
  const cases = [
    [report.changed(3), { type: 'changed', domain: 3 }], [report.dirty(true), { type: 'dirty', dirty: true }],
    [report.module(3, true), { type: 'module', module: 3, on: true }], [report.moduleMask(0x3ff), { type: 'moduleMask', mask: 0x3ff }],
    [report.effect(9, 0xa02), { type: 'effect', module: 9, effect: 0xa02 }],
    [report.chain([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), { type: 'chain', order: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }],
    [report.footswitch(1, 4, true), { type: 'footswitch', footswitch: 1, module: 4, assigned: true }],
    [report.presetVolume(0), { type: 'presetVolume', volume: 0 }], [report.tempo(40), { type: 'tempo', bpm: 40 }],
    [report.syncChanged(), { type: 'syncChanged' }], [report.ack(), { type: 'ack', status: 0 }],
  ];
  for (const [message, expected] of cases) assert.deepEqual(parse(message), expected);
});

test('reports of another size or with impossible values are refused', () => {
  for (const text of [
    '12', '', '12 1B 01 00 00', '12 1B 05 00 00 00', '12 1B 00 00 00 00', '12 45', '12 45 02', '12 45 01 00',
    '12 48 00 00 00 00 00 00 00 00 00 00 80', '12 48 0A 00 00 00 00 00 00 00 00 00 80 41', '12 48 00 00 00 00 08 00 00 00 00 00 80 41',
    '12 48 00 00 00 00 00 00 00 00 00 00 80 7F', '12 49 0A 00 00 00 01 00 00 00', '12 49 00 00 00 00 02 00 00 00', '12 49 00 00 00 00 01',
    '12 4E 00 04 00 00', '12 4E A5 02', '12 47 01 00 00 00 01 00 00 00 78 56 34 12', '12 47 0A 00 00 00 78 56 34 12',
    '12 44 00 01 02 03 04 05 06 07 08', '12 44 00 00 02 03 04 05 06 07 08 09', '12 44 00 01 02 03 04 05 06 07 08 0A',
    '12 4D 02 00 01', '12 4D 00 09 01', '12 4D 00 00 02', '12 4D 00 00',
    '12 42', '12 42 01 20 01 00', '12 42 01 20 01 00 65', '12 42 01 20 04 00 63 00 00 00', '12 42 02 20 04 00 27 00 00 00',
    '12 42 02 20 04 00 05 01 00 00', '12 42 02 20 01 00 78 00', '12 42 05 30 01 00 00', '12 42 05 30 01 00 02', '12 42 06 30 01 00 01',
    '14 08', '14 08 00 00',
  ]) bad(text);
});

test('unknown opcodes are refused, among them everything a host sends and the never-send family', () => {
  for (const text of ['11 30 00 00', '11 43 00 00 00 00', '12 30', '12 3A 00', '13 00 00', '14 09 00', '12 46 00', '12 4A', '12 4C', '00 00', 'FF FF FF']) bad(text, /unknown opcode/);
});

test('settings are decoded by tag, in any order', () => {
  const values = [[0x0206, 1], [0x0202, 35], [0x0402, -19], [0x0101, [5, 0, 1, 1]], [0x0408, [2, 12, 13]], [0x0409, [0, 3]], [0x0301, -20]];
  const message = encodeSettings(values.map(([tag, value]) => ({ tag, bytes: settingBytes(tag, value) })));
  const { settings } = parse(message);
  assert.deepEqual(settings.values, { batteryOnly: 1, masterVolume: 35, monitorLevel: -19, firmware: [5, 0, 1, 1], footswitchTargets: [2, 12, 13], expression: [0, 3], inputLevel: -20 });
  assert.equal(settings.firmwareText, 'V1.0.5');
  assert.deepEqual(settings.records.map((r) => r.tag), values.map(([tag]) => tag));
  assert.deepEqual(settings.records[2], { tag: 0x0402, key: 'monitorLevel', bytes: [0xed] });
});

test('a full settings block of this pedal is 107 bytes and decodes to all 18 records', () => {
  const state = createFactoryState();
  const message = encodeSettings(SETTINGS.map(({ tag }) => ({ tag, bytes: state.settings.get(tag) })));
  assert.equal(message.length, 107);
  const { settings } = parse(message);
  assert.equal(settings.records.length, 18);
  assert.deepEqual(Object.keys(settings.values), SETTINGS.map((s) => s.key));
  assert.deepEqual(parse(encodeSettings([])).settings.values, {});
});

test('settings with an unknown tag, a repeated tag, another size or a broken record are refused', () => {
  const one = (tag, bytes) => Uint8Array.from([0x12, 0x10, ...record(tag, bytes)]);
  bad(one(0x0207, [1]), /unknown tag 0207/); // the sibling pedal's tuner tool
  bad(one(0x0208, [0]), /unknown tag 0208/);
  bad(one(0x9999, [0, 0, 0, 0]), /unknown tag/);
  bad(one(0x0202, [35]), /expected 4/); // sizes are this pedal's
  bad(one(0x0203, [1, 0, 0, 0]), /expected 1/);
  bad(one(0x0408, [2, 0, 12, 0]), /expected 6/);
  bad(Uint8Array.from([0x12, 0x10, ...record(0x0203, [1]), ...record(0x0203, [2])]), /twice/);
  bad(Uint8Array.from([0x12, 0x10, 0x03, 0x02, 0x01]), /header runs past/);
  bad(Uint8Array.from([0x12, 0x10, 0x03, 0x02, 0x02, 0x00, 0x01]), /runs past the end/);
  assert.throws(() => decodeSettings(Uint8Array.from(record(0x0203, []))), ProtocolError);
  assert.deepEqual(decodeRecords(Uint8Array.from([...record(1, [9]), ...record(2, [])]), 'x').map((r) => [r.id, [...r.value]]), [[1, [9]], [2, []]]);
});

test('the name directory: 100 entries of index and zero-padded name', () => {
  const names = Array.from({ length: 100 }, (_, i) => (i % 9 ? `Name ${i}` : 'TenLetters'));
  const message = encodeNames(names);
  assert.equal(message.length, 2002);
  assert.deepEqual(parse(message), { type: 'names', names });
  bad(message.subarray(0, 2001), /expected 2000/);
  bad(encodeNames(names.slice(0, 99)), /expected 2000/);
  const wrongIndex = Uint8Array.from(message);
  wrongIndex[2 + 20 * 5] = 6;
  bad(wrongIndex, /entry 5 carries index 6/);
  const notPadded = Uint8Array.from(message);
  notPadded[2 + 20 * 3 + 4 + 15] = 0x41;
  bad(notPadded, /not zero-padded/);
  const notAscii = Uint8Array.from(message);
  notAscii[2 + 4] = 0x80;
  bad(notAscii, /not printable ASCII/);
});

test('IR and Clone slot names: one byte and one name per slot', () => {
  const names = ['Slot one', 'Slot two', '', 'Fifteen letters', 'E'];
  const ir = encodeSlotNames(0x20, [1, 0, 1, 1, 1], names);
  assert.equal(ir.length, 87);
  assert.deepEqual(parse(ir), { type: 'irNames', flags: [1, 0, 1, 1, 1], names });
  assert.deepEqual(parse(encodeSlotNames(0x24, [1, 1, 1, 1, 1], names)), { type: 'cloneNames', flags: [1, 1, 1, 1, 1], names });
  bad(ir.subarray(0, 86), /whole number of slots/);
  bad('12 20', /whole number of slots/);
  bad('12 24 01', /whole number of slots/);
});

test('a live buffer of this pedal is 476 bytes and decodes by section and field tag', () => {
  const preset = inventedPreset();
  const message = encodeLive(preset);
  assert.equal(message.length, 476);
  assert.deepEqual(parse(message), { type: 'live', preset });
  assert.deepEqual(decodePreset(message.subarray(2)), preset);
});

test('a stored preset of this pedal is 508 bytes: head, name, the same sections and section 0004', () => {
  const preset = { ...inventedPreset(), section4: [1, 1] };
  const message = encodeStored('My Preset', preset);
  assert.equal(message.length, 508);
  assert.deepEqual(parse(message), { type: 'stored', head: [255, 255, 255, 255], name: 'My Preset', preset });
  const head = Uint8Array.from(message);
  head[3] = 0;
  bad(head, /head is FF 00 FF FF/);
  bad(message.subarray(0, 21), /shorter than its head/);
  bad(Uint8Array.from([0x12, 0x4f, 255, 255, 255, 255, ...Array(16).fill(0), ...encodePresetBody(preset)]), /missing section 0004/); // the sibling's 496 bytes
  bad(Uint8Array.from([0x12, 0x41, ...encodePresetBody(preset, { stored: true })]), /unexpected section 0004/);
});

test('sections and fields are found by tag, whatever their order', () => {
  const preset = inventedPreset();
  const sections = decodeRecords(Uint8Array.from(encodePresetBody(preset)), 'test');
  const reversed = sections.reverse().flatMap(({ id, value }) => {
    const fields = id === 0x0003 ? [...value] : decodeRecords(value, 'test').reverse().flatMap((f) => record(f.id, [...f.value]));
    return record(id, fields);
  });
  assert.deepEqual(decodePreset(Uint8Array.from(reversed)), preset);
});

test('the sizes of chain, effects and values follow the counts in the body, not fixed numbers', () => {
  const small = { ...inventedPreset(), moduleCount: 3, slotsPerModule: 2, chain: [2, 0, 1], effects: [5, 6, 7], values: [[1, 2], [3, 4], [5, 6]] };
  assert.deepEqual(decodePreset(Uint8Array.from(encodePresetBody(small))), small);
  const wide = { ...inventedPreset(), slotsPerModule: 6, values: Array.from({ length: 10 }, (_, m) => Array.from({ length: 6 }, (_, s) => m + s)) };
  assert.deepEqual(decodePreset(Uint8Array.from(encodePresetBody(wide))), wide);
});

test('a preset body with anything unexpected is refused', () => {
  const preset = inventedPreset();
  const body = encodePresetBody(preset);
  const decode = (bytes, options) => () => decodePreset(Uint8Array.from(bytes), options);
  const rebuilt = (change) => {
    const sections = decodeRecords(Uint8Array.from(body), 'test').map(({ id, value }) => ({ id, fields: id === 0x0003 ? null : decodeRecords(value, 'test').map((f) => ({ id: f.id, value: [...f.value] })), raw: [...value] }));
    change(sections);
    return sections.flatMap(({ id, fields, raw }) => record(id, fields ? fields.flatMap((f) => record(f.id, f.value)) : raw));
  };
  const section = (sections, id) => sections.find((s) => s.id === id);
  assert.throws(decode([...body, ...record(0x0005, [1, 2])]), /unknown section 0005/);
  assert.throws(decode([...body, ...record(0x0003, Array(8).fill(0))]), /section 0003 appears twice/);
  assert.throws(decode(body.slice(0, -1)), /runs past the end/);
  assert.throws(decode([...body, 0]), /header runs past/);
  assert.throws(decode(rebuilt((s) => section(s, 0x0001).fields.push({ id: 0x2003, value: [0] }))), /unknown field 2003 in section 0001/);
  assert.throws(decode(rebuilt((s) => section(s, 0x0001).fields.push({ id: 0x2001, value: [1, 0, 0, 0] }))), /field 2001 appears twice/);
  assert.throws(decode(rebuilt((s) => { section(s, 0x0001).fields.pop(); })), /missing bpm/);
  assert.throws(decode(rebuilt((s) => { s.splice(s.findIndex((x) => x.id === 0x0003), 1); })), /missing footswitchMasks/);
  assert.throws(decode(rebuilt((s) => { s.splice(s.findIndex((x) => x.id === 0x00ff), 1); })), /missing formatVersion/);
  assert.throws(decode(rebuilt((s) => { section(s, 0x0001).fields[0].value = [100]; })), /field 2001: 1 bytes, expected 4/);
  assert.throws(decode(rebuilt((s) => { section(s, 0x00ff).fields[1].value = [1, 2, 3]; })), /field 0002: 3 bytes, expected 4/);
  assert.throws(decode(rebuilt((s) => { section(s, 0x0002).fields[2].value.pop(); })), /not a list of 32-bit numbers/);
  assert.throws(decode(rebuilt((s) => { section(s, 0x0002).fields[3].value.length -= 4; })), /does not fit the module and slot counts/);
  assert.throws(decode(rebuilt((s) => { section(s, 0x0002).fields[1].value.pop(); })), /does not fit the module and slot counts/);
  assert.throws(decode(rebuilt((s) => { section(s, 0x0002).fields[1].value[0] = 1; })), /is not an order/);
  assert.throws(decode(rebuilt((s) => { section(s, 0x0000).fields[0].value = u32(0); })), /not plausible/);
  assert.throws(decode(rebuilt((s) => { section(s, 0x0003).raw.length = 4; })), /section 0003: 4 bytes, expected 8/);
  assert.throws(decode(body, { stored: true }), /missing section 0004/);
  for (const attempt of [decode([]), decode([1, 2, 3])]) assert.throws(attempt, ProtocolError);
});

test('float values travel unchanged, including fractions that have no exact float', () => {
  for (const value of [0, 1, -50, 0.1, 0.9, 2.6, 9.9, 382, 4000, -0.5]) {
    const message = build.setParameter(1, 1, value);
    assert.deepEqual([...message.subarray(10)], f32(value));
    assert.equal(parse(report.parameter(1, 1, value)).value, Math.fround(value));
  }
});

test('the invented catalogue used by the tests is not the real one: it only has its shape', () => {
  assert.equal(inventedCatalog.model, 'invented');
  assert.equal(inventedCatalog.modules.length, 10);
});
