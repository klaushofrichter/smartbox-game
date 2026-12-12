import test from 'node:test';
import assert from 'node:assert/strict';
import { SimulatedPedal, createFactoryState, LONG_ANSWER_FRAMES } from './pedal.js';
import { FakeClock } from '../testkit/clock.js';
import { inventedCatalog, M } from '../testkit/fixtures.js';
import { decodeFrame, encodeFrame, Assembler } from '../framing.js';
import { parsePedalMessage, build } from '../messages.js';
import { fromHex, hexBytes, u32, f32 } from '../bytes.js';

/** A simulated pedal on a fake clock, with a bare host that frames messages itself and logs what comes back. */
function bench(options = {}) {
  const clock = new FakeClock();
  const frames = [];
  const pedal = new SimulatedPedal({ catalog: inventedCatalog, timers: clock, deliver: (bytes) => frames.push({ at: clock.time, frame: decodeFrame(bytes) }), ...options });
  /** Sends one message (hex text or bytes) and returns the complete messages that came back, as hex. */
  const ask = async (message) => {
    const start = frames.length;
    const data = typeof message === 'string' ? fromHex(message) : message;
    pedal.send(data[0] === 0xb0 ? data : encodeFrame({ count: 1, index: 0, data }));
    await clock.drain();
    return collect(frames.slice(start));
  };
  const collect = (list) => {
    const assembler = new Assembler();
    return list.map(({ frame }) => assembler.push(frame).message).filter(Boolean);
  };
  const since = async (start) => {
    await clock.drain();
    return collect(frames.slice(start)).map(hexBytes);
  };
  const live = async () => parsePedalMessage((await ask('12 41'))[0]).preset;
  return { clock, pedal, frames, ask, since, live, hex: async (message) => (await ask(message)).map(hexBytes) };
}
const ACK = '14 08 00';
const DIRTY = '12 45 01';
const param = (module, parameter, value) => Uint8Array.from([0x11, 0x48, ...u32(module), ...u32(parameter), ...f32(value)]);
const effect = (module, id) => Uint8Array.from([0x11, 0x47, ...u32(module), ...u32(module), ...u32(id)]);

test('a new simulated pedal holds 100 presets, each user preset equal to the factory preset of the same number', () => {
  const { pedal } = bench();
  assert.equal(pedal.presets.length, 100);
  for (let i = 0; i < 50; i++) assert.deepEqual(pedal.presets[i], pedal.presets[i + 50]);
  assert.equal(pedal.current, 0);
  assert.equal(pedal.dirty, false);
  assert.equal(createFactoryState().presets.length, 100);
});

test('reads are answered with the data, in the sizes of this pedal, and without an acknowledgement', async () => {
  const { ask, pedal } = bench();
  const sizes = {};
  for (const request of ['12 43', '12 10', '12 40', '12 41', '12 4F 05 00 00 00', '12 20', '12 24']) {
    const answers = await ask(request);
    assert.equal(answers.length, 1, request);
    assert.deepEqual([...answers[0].subarray(0, 2)], [...fromHex(request).subarray(0, 2)]);
    sizes[request.slice(0, 5)] = answers[0].length;
    parsePedalMessage(answers[0]);
  }
  assert.deepEqual(sizes, { '12 43': 4, '12 10': 107, '12 40': 2002, '12 41': 476, '12 4F': 508, '12 20': 87, '12 24': 87 });
  assert.equal(pedal.dirty, false);
});

test('frames leave one per millisecond, in order: the live buffer takes 26 frames, the names 106', async () => {
  const { ask, frames } = bench();
  await ask('12 41');
  assert.equal(frames.length, 26);
  assert.deepEqual(frames.map((f) => f.frame.index), Array.from({ length: 26 }, (_, i) => i));
  assert.deepEqual(frames.map((f) => f.at), Array.from({ length: 26 }, (_, i) => i + 1));
  frames.length = 0;
  await ask('12 40');
  assert.equal(frames.length, 106);
  frames.length = 0;
  await ask('12 4F 00 00 00 00');
  assert.equal(frames.length, 27);
  frames.length = 0;
  await ask('12 10');
  assert.equal(frames.length, 6);
});

test('the first write to a clean preset sends 12 45 01 before the acknowledgement, later writes only the acknowledgement', async () => {
  const { hex, pedal, live } = bench();
  assert.deepEqual(await hex('11 49 00 00 00 00 00 00 00 00'), [DIRTY, ACK]);
  assert.equal(((await live()).enabledMask & 1), 0);
  assert.deepEqual(await hex('11 49 00 00 00 00 01 00 00 00'), [ACK]);
  assert.deepEqual(await hex('11 42 01 20 01 00 21'), [ACK]);
  assert.deepEqual(await hex('11 42 02 20 01 00 79 00'), [ACK]);
  assert.deepEqual(await hex('11 44 00 01 02 03 04 05 07 06 08 09'), [ACK]);
  assert.deepEqual(await hex('11 4D 00 00 01'), [ACK]);
  const buffer = await live();
  assert.deepEqual([buffer.volume, buffer.bpm, buffer.chain, buffer.footswitchMasks[0]], [0x21, 121, [0, 1, 2, 3, 4, 5, 7, 6, 8, 9], 5]);
  assert.equal(pedal.dirty, true);
  // undoing a change does not make the preset clean again
  assert.deepEqual(await hex('11 4D 00 00 00'), [ACK]);
});

test('a host write is not echoed as a report', async () => {
  const { hex } = bench();
  await hex('11 49 02 00 00 00 00 00 00 00');
  for (const write of ['11 49 02 00 00 00 01 00 00 00', hexBytes(param(M.DRV, 0, 33)), hexBytes(effect(M.DRV, 0x302)), '11 42 01 20 01 00 10']) {
    assert.deepEqual(await hex(write), [ACK], write);
  }
});

test('11 43 answers 12 1B 01, then 12 45 00 if the old preset had changes, then the acknowledgement', async () => {
  const { hex, pedal, live } = bench();
  assert.deepEqual(await hex('11 43 3C 00 00 00'), ['12 1B 01 00 00 00', ACK]);
  assert.deepEqual(await hex('12 43'), ['12 43 3C 00']);
  assert.deepEqual(await live(), (({ section4, ...rest }) => rest)(pedal.presets[60].preset));
  await hex('11 42 01 20 01 00 05');
  assert.deepEqual(await hex('11 43 3D 00 00 00'), ['12 1B 01 00 00 00', '12 45 00', ACK]);
  assert.equal(pedal.dirty, false);
});

test('selecting the current preset reloads it and drops unsaved changes', async () => {
  const { hex, live, pedal } = bench();
  const before = await live();
  await hex('11 42 01 20 01 00 05');
  await hex(param(M.AMP, 0, 99));
  assert.notDeepEqual(await live(), before);
  assert.deepEqual(await hex('11 43 00 00 00 00'), ['12 1B 01 00 00 00', '12 45 00', ACK]);
  assert.deepEqual(await live(), before);
  assert.deepEqual(pedal.presets[0], pedal.presets[50]);
});

test('11 47 sets the new effect to its defaults and leaves the slots it does not use', async () => {
  const { hex, live } = bench();
  await hex(effect(M.FX1, 0x202)); // "Squash": parameters 0, 1 and 4
  await hex(param(M.FX1, 4, 1));
  await hex(param(M.FX1, 0, 77));
  assert.deepEqual((await live()).values[M.FX1].slice(0, 5), [77, 50, 0, 0, 1]);
  assert.deepEqual(await hex(effect(M.FX1, 0x203)), [ACK]); // "Wobble": parameters 0, 1 and 3
  const after = await live();
  assert.equal(after.effects[M.FX1], 0x203);
  assert.deepEqual(after.values[M.FX1].slice(0, 5), [35, 2.5, 0, 0, 1]); // defaults in 0, 1, 3; slot 4 keeps its left-over
});

test('11 48 with a parameter number the effect does not have overwrites parameter 0 (specification 8.3)', async () => {
  const { hex, live, pedal } = bench();
  const before = (await live()).values[M.DLY].slice(); // preset 0 has "Echo One" in DLY: parameters 0 to 3
  assert.deepEqual(before.slice(0, 4), [20, 500, 30, 0]);
  for (const [number, value] of [[5, 77], [6, 66], [7, 55], [4, 33]]) {
    assert.deepEqual(await hex(param(M.DLY, number, value)), number === 5 ? [DIRTY, ACK] : [ACK]);
    assert.deepEqual((await live()).values[M.DLY], [value, ...before.slice(1)], `parameter ${number}`);
  }
  await hex(param(M.DLY, 7, 150)); // treated like a write to parameter 0: clamped to its range
  assert.equal((await live()).values[M.DLY][0], 100);
  assert.deepEqual(pedal.rejected, []);
});

test('by hand a parameter the effect does not have cannot be changed: the simulated pedal refuses the test\'s mistake', () => {
  const { pedal } = bench();
  assert.throws(() => pedal.hand.setParameter(M.DLY, 5, 1), /has no parameter 5/);
  assert.equal(pedal.dirty, false);
});

test('selecting the effect a module already has changes nothing', async () => {
  const { hex, live, pedal } = bench();
  await hex(param(M.FX1, 0, 77));
  const before = await live();
  assert.deepEqual(await hex(effect(M.FX1, 0x201)), [ACK]);
  assert.deepEqual(await live(), before);
  const clean = bench();
  assert.deepEqual(await clean.hex(effect(M.FX1, 0x201)), [ACK]);
  assert.equal(clean.pedal.dirty, false);
  assert.equal(pedal.dirty, true);
});

test('an effect number outside the catalogue is acknowledged, changes nothing and is noted', async () => {
  const { hex, live, pedal } = bench();
  const before = await live();
  assert.deepEqual(await hex(effect(M.FX1, 0x999)), [ACK]);
  assert.deepEqual(await live(), before);
  assert.equal(pedal.ignored.length, 1);
});

test('a value outside the range is acknowledged and clamped, at both ends, with Sync on or off', async () => {
  const { hex, live } = bench();
  assert.deepEqual(await hex(param(M.NR, 0, 250)), [DIRTY, ACK]);
  assert.equal((await live()).values[M.NR][0], 100);
  assert.deepEqual(await hex(param(M.NR, 0, -5)), [ACK]);
  assert.equal((await live()).values[M.NR][0], 0);
  for (const [written, read] of [[2000, 1000], [5, 20]]) { // delay time, Sync off
    await hex(param(M.DLY, 1, written));
    assert.equal((await live()).values[M.DLY][1], read);
  }
  await hex(param(M.DLY, 3, 1));
  for (const [written, read] of [[-1, 0], [20, 10]]) { // note division, Sync on
    await hex(param(M.DLY, 1, written));
    assert.equal((await live()).values[M.DLY][1], read);
  }
  await hex(param(M.NR, 0, 42.5));
  assert.equal((await live()).values[M.NR][0], 42.5);
});

test('a Sync switch: 12 42 05 30 01 00 01 before the acknowledgement, the time becomes division 4, values clamp to 0-10, off restores the default', async () => {
  const { hex, live } = bench();
  await hex(param(M.DLY, 1, 300));
  assert.deepEqual(await hex(param(M.DLY, 3, 1)), ['12 42 05 30 01 00 01', ACK]);
  assert.deepEqual((await live()).values[M.DLY].slice(0, 4), [20, 4, 30, 1]);
  for (const [written, read] of [[0, 0], [1, 1], [9, 9], [20, 10], [382, 10]]) {
    assert.deepEqual(await hex(param(M.DLY, 1, written)), [ACK]);
    assert.equal((await live()).values[M.DLY][1], read);
  }
  assert.deepEqual(await hex(param(M.DLY, 3, 0)), ['12 42 05 30 01 00 01', ACK]);
  assert.deepEqual((await live()).values[M.DLY].slice(0, 4), [20, 500, 30, 0]); // the default, not the 300 from before
  await hex(param(M.DLY, 1, 382));
  assert.equal((await live()).values[M.DLY][1], 382);
});

test('a Sync switch written with the state it already has: only the acknowledgement, and the governed slot keeps its value', async () => {
  const { hex, live, pedal } = bench();
  await hex(param(M.DLY, 3, 1));
  await hex(param(M.DLY, 1, 7));
  assert.deepEqual(await hex(param(M.DLY, 3, 1)), [ACK]); // on -> on
  assert.deepEqual((await live()).values[M.DLY].slice(0, 4), [20, 7, 30, 1]);
  await hex(param(M.DLY, 3, 0));
  await hex(param(M.DLY, 1, 300));
  assert.deepEqual(await hex(param(M.DLY, 3, 0)), [ACK]); // off -> off
  assert.deepEqual((await live()).values[M.DLY].slice(0, 4), [20, 300, 30, 0]);
  // on a clean preset (an assumption, see sim/pedal.js): acknowledged, no change mark
  const clean = bench();
  assert.deepEqual(await clean.hex(param(M.DLY, 3, 0)), [ACK]);
  assert.equal(clean.pedal.dirty, false);
  assert.equal(pedal.dirty, true);
  // by hand the knob report still comes, without the Sync report
  const mark = clean.frames.length;
  clean.pedal.hand.setParameter(M.DLY, 3, 0);
  assert.deepEqual(await clean.since(mark), ['12 48 07 00 00 00 03 00 00 00 00 00 00 00', DIRTY]);
});

test('on a clean preset a Sync switch write sends 12 45 01, then the Sync report, then the acknowledgement', async () => {
  const { hex } = bench();
  assert.deepEqual(await hex(param(M.DLY, 3, 1)), [DIRTY, '12 42 05 30 01 00 01', ACK]);
});

test('module 9 switches the AMP to Clone: bit 9 of the on/off bits', async () => {
  const { hex, live } = bench();
  const before = (await live()).enabledMask;
  await hex('11 49 09 00 00 00 01 00 00 00');
  assert.equal((await live()).enabledMask, before | 0x200);
  await hex('11 49 09 00 00 00 00 00 00 00');
  assert.equal((await live()).enabledMask, before & ~0x200);
});

test('global settings: acknowledged, in the next 12 10 answer, never reported, and no change mark', async () => {
  const { hex, ask, pedal } = bench();
  const settings = async () => parsePedalMessage((await ask('12 10'))[0]).settings.values;
  assert.deepEqual(await hex('11 11 03 02 00 00 01 00 00 00'), [ACK]);
  assert.deepEqual(await hex('11 11 02 04 00 00 ED FF FF FF'), [ACK]);
  assert.deepEqual(await hex('11 11 02 02 00 00 24 00 00 00'), [ACK]);
  assert.deepEqual(await hex('11 16 02 0B'), [ACK]);
  assert.deepEqual(await hex('11 16 04 05'), [ACK]);
  assert.deepEqual(await hex('11 17 01 03'), [ACK]);
  const values = await settings();
  assert.deepEqual([values.brightness, values.monitorLevel, values.masterVolume, values.footswitchTargets, values.expression], [1, -19, 36, [2, 11, 5], [0, 3]]);
  assert.equal(pedal.dirty, false);
  assert.equal(pedal.setting(0x0402), -19);
});

test('11 4A stores the live buffer under the name: 12 45 00 if there were changes, 12 1B 02, acknowledgement', async () => {
  const { hex, ask, pedal, live } = bench();
  await hex('11 42 01 20 01 00 3D');
  const buffer = await live();
  assert.deepEqual(await hex('11 4A 00 00 00 00 4E 65 77 00 00 00 00 00 00 00 00 00 00'), ['12 45 00', '12 1B 02 00 00 00', ACK]);
  const stored = parsePedalMessage((await ask('12 4F 00 00 00 00'))[0]);
  assert.equal(stored.name, 'New');
  assert.deepEqual((({ section4, ...rest }) => rest)(stored.preset), buffer);
  assert.equal(parsePedalMessage((await ask('12 40'))[0]).names[0], 'New');
  assert.equal(pedal.dirty, false);
  assert.deepEqual(await hex('11 4A 00 00 00 00 4E 65 77 00 00 00 00 00 00 00 00 00 00'), ['12 1B 02 00 00 00', ACK]);
  assert.notDeepEqual(pedal.presets[0], pedal.presets[50]);
});

test('11 4A is acknowledged before it is stored: a read 53 ms after the acknowledgement gets the old preset, 81 ms the new', async () => {
  // docs/editor-hardware-test.md, restore run 2: the stored read at +53 ms held the old P50, the one at +81 ms the new
  const { pedal, frames, clock } = bench();
  const old = pedal.presets[0].name;
  const reads = [];
  const read = (at) => clock.setTimeout(() => {
    reads.push({ at });
    pedal.send(encodeFrame({ count: 1, index: 0, data: fromHex('12 4F 00 00 00 00') }));
  }, at);
  pedal.send(encodeFrame({ count: 1, index: 0, data: fromHex('11 4A 00 00 00 00 4E 65 77 00 00 00 00 00 00 00 00 00 00') }));
  await clock.advance(5);
  const ackAt = frames.find(({ frame }) => hexBytes(frame.data) === ACK).at;
  read(ackAt + 53 - clock.time);
  await clock.advance(60);
  read(ackAt + 81 - clock.time);
  await clock.drain();
  const assembler = new Assembler();
  const names = frames.map(({ frame }) => assembler.push(frame).message).filter(Boolean).map(parsePedalMessage).filter((m) => m.type === 'stored').map((m) => m.name);
  assert.deepEqual(names, [old, 'New']);
  assert.equal(reads.length, 2);
  // configurable: 0 stores at once, as before the hardware showed otherwise
  const atOnce = bench({ storeDelay: { save: 0 } });
  atOnce.pedal.send(encodeFrame({ count: 1, index: 0, data: fromHex('11 4A 00 00 00 00 4E 65 77 00 00 00 00 00 00 00 00 00 00') }));
  assert.equal(atOnce.pedal.presets[0].name, 'New');
  // a rename is stored at once by default, later when asked
  const slow = bench({ storeDelay: { rename: 100 } });
  slow.pedal.send(encodeFrame({ count: 1, index: 0, data: fromHex('11 4C 03 00 00 00 52 65 6E 00 00 00 00 00 00 00') }));
  await slow.clock.advance(50);
  assert.equal(slow.pedal.presets[3].name, 'Sim 04');
  await slow.clock.drain();
  assert.equal(slow.pedal.presets[3].name, 'Ren');
});

test('11 4C renames and leaves the sound: 12 1B 02, acknowledgement', async () => {
  const { hex, ask, pedal } = bench();
  const before = JSON.stringify(pedal.presets[3].preset);
  assert.deepEqual(await hex('11 4C 03 00 00 00 52 65 6E 00 00 00 00 00 00 00'), ['12 1B 02 00 00 00', ACK]);
  assert.equal(parsePedalMessage((await ask('12 40'))[0]).names[3], 'Ren');
  assert.equal(parsePedalMessage((await ask('12 4F 03 00 00 00'))[0]).name, 'Ren');
  assert.equal(JSON.stringify(pedal.presets[3].preset), before);
});

test('a factory preset is not overwritten by save or rename', async () => {
  const { hex, pedal } = bench();
  const before = JSON.stringify(pedal.presets[50]);
  await hex('11 4A 32 00 00 00 4E 65 77 00 00 00 00 00 00 00 00 00 00');
  await hex('11 4C 32 00 00 00 52 65 6E 00 00 00 00 00 00 00');
  assert.equal(JSON.stringify(pedal.presets[50]), before);
  assert.equal(pedal.ignored.length, 2);
});

test('11 4B copies a stored preset onto a user preset, name included: the acknowledgement only, and the live buffer stays', async () => {
  const { hex, ask, pedal, live } = bench();
  await hex('11 43 53 00 00 00'); // F34 current, as in the test on the hardware
  const [buffer, current] = [await live(), pedal.current];
  assert.notDeepEqual(pedal.presets[49], pedal.presets[50]);
  // no 12 1B 02, although the name directory changes (specification section 9)
  assert.deepEqual(await hex('11 4B 31 00 32 00'), [ACK]);
  assert.deepEqual(pedal.presets[49], pedal.presets[50]);
  assert.deepEqual(await ask('12 4F 31 00 00 00'), await ask('12 4F 32 00 00 00'));
  assert.equal(parsePedalMessage((await ask('12 40'))[0]).names[49], 'Sim 01');
  assert.deepEqual([await live(), pedal.current, pedal.dirty], [buffer, current, false]);
  // a user preset as source, and the copy is a copy: changing one later leaves the other
  assert.deepEqual(await hex('11 4B 00 00 31 00'), [ACK]);
  pedal.presets[49].name = 'Other';
  assert.equal(pedal.presets[0].name, 'Sim 01');
  assert.deepEqual(pedal.rejected, []);
});

test('11 4B onto the current preset leaves the live buffer and the change mark as they are', async () => {
  const { hex, pedal, live } = bench();
  await hex('11 42 01 20 01 00 3D'); // an unsaved change on P01, the current preset
  const buffer = await live();
  assert.deepEqual(await hex('11 4B 00 00 3A 00'), [ACK]);
  assert.deepEqual(pedal.presets[0], pedal.presets[58]);
  assert.deepEqual([await live(), pedal.current, pedal.dirty], [buffer, 0, true]);
  // selecting the preset again loads what was copied
  await hex('11 43 00 00 00 00');
  assert.deepEqual(await live(), (({ section4, ...rest }) => rest)(pedal.presets[58].preset));
});

test('11 4B: a factory preset as destination is acknowledged and not overwritten; other shapes are rejected', async () => {
  const { hex, pedal } = bench();
  const before = JSON.stringify(pedal.presets);
  assert.deepEqual(await hex('11 4B 32 00 00 00'), [ACK]);
  assert.equal(pedal.ignored.length, 1);
  for (const text of ['11 4B 00 00 64 00', '11 4B 64 00 00 00', '11 4B 00 00 01', '11 4B 00 00 00 00 01 00 00 00']) assert.deepEqual(await hex(text), [], text);
  assert.equal(pedal.rejected.length, 4);
  assert.equal(JSON.stringify(pedal.presets), before);
});

test('edits by hand: the report first, then 12 45 01 on the first edit', async () => {
  const { pedal, since, frames } = bench();
  pedal.hand.setParameter(M.NR, 0, 16);
  assert.deepEqual(await since(0), ['12 48 00 00 00 00 00 00 00 00 00 00 80 41', DIRTY]);
  let mark = frames.length;
  pedal.hand.setModule(M.NR, false);
  pedal.hand.selectEffect(M.FX1, 0x202);
  pedal.hand.setChain([0, 2, 3, 4, 5, 1, 6, 7, 8, 9]);
  pedal.hand.assignFootswitch(0, M.NR, true);
  pedal.hand.setTempo(130);
  pedal.hand.setPresetVolume(99);
  assert.deepEqual(await since(mark), [
    '12 49 00 00 00 00 00 00 00 00', '12 47 01 00 00 00 02 02 00 00', '12 44 00 02 03 04 05 01 06 07 08 09', '12 4D 00 00 01',
    '12 42 02 20 04 00 82 00 00 00', '12 42 01 20 01 00 63',
  ]);
  mark = frames.length;
  pedal.hand.setParameter(M.DLY, 3, 1); // a Sync switch turned on at the pedal
  assert.deepEqual(await since(mark), ['12 48 07 00 00 00 03 00 00 00 00 00 80 3F', '12 42 05 30 01 00 01']);
  assert.equal(pedal.live.values[M.DLY][1], 4);
});

test('a footswitch press in stomp mode reports the on/off bits of all modules', async () => {
  const { pedal, since } = bench();
  const before = pedal.live.enabledMask;
  pedal.hand.pressFootswitch(0); // DRV is assigned to the left switch
  assert.equal(pedal.live.enabledMask, before ^ 4);
  assert.deepEqual(await since(0), [`12 4E ${hexBytes(u32(before ^ 4))}`, DIRTY]);
  pedal.hand.pressFootswitch(1);
  assert.equal(pedal.live.enabledMask, before ^ 4 ^ 0x180);
});

test('a preset selected by hand: 12 1B 01, 12 43 with 32 bits, then 12 45 00 if there were changes', async () => {
  const { pedal, since, frames } = bench();
  pedal.hand.selectPreset(84);
  assert.deepEqual(await since(0), ['12 1B 01 00 00 00', '12 43 54 00 00 00']);
  pedal.hand.setModule(0, false);
  await since(0);
  const mark = frames.length;
  pedal.hand.selectPreset(83);
  assert.deepEqual(await since(mark), ['12 1B 01 00 00 00', '12 43 53 00 00 00', '12 45 00']);
});

test('settings, drums, tuner and looper changed by hand send nothing', async () => {
  const { pedal, since, ask } = bench();
  pedal.hand.setSetting(0x0204, 0);
  pedal.hand.setSetting(0x0203, 9);
  pedal.hand.setDrums({ playing: true, rhythm: 3 });
  pedal.hand.setTuner(true);
  pedal.hand.setLooper(true);
  assert.deepEqual(await since(0), []);
  const { values } = parsePedalMessage((await ask('12 10'))[0]).settings;
  assert.deepEqual([values.eco, values.brightness], [0, 9]);
});

test('control changes: preset select and steps report like a change by hand; no acknowledgement', async () => {
  const { hex, pedal } = bench();
  assert.deepEqual(await hex('B0 01 32'), ['12 1B 01 00 00 00', '12 43 31 00 00 00']);
  assert.deepEqual(await hex('B0 01 54'), ['12 1B 01 00 00 00', '12 43 53 00 00 00']);
  assert.deepEqual(await hex('B0 19 7F'), ['12 1B 01 00 00 00', '12 43 54 00 00 00']);
  assert.deepEqual(await hex('B0 18 7F'), ['12 1B 01 00 00 00', '12 43 53 00 00 00']);
  assert.deepEqual(await hex('B0 17 7F'), ['12 1B 01 00 00 00', '12 43 5D 00 00 00']);
  assert.deepEqual(await hex('B0 16 7F'), ['12 1B 01 00 00 00', '12 43 53 00 00 00']);
  assert.equal(pedal.current, 83);
});

test('control changes: volumes, modules, tempo and tap', async () => {
  const { hex, pedal, clock } = bench();
  assert.deepEqual(await hex('B0 06 24'), []); // master volume: no report
  assert.equal(pedal.setting(0x0202), 36);
  assert.deepEqual(await hex('B0 07 63'), ['12 42 01 20 01 00 63', DIRTY]);
  assert.deepEqual(await hex('B0 07 64'), ['12 42 01 20 01 00 64']);
  assert.deepEqual(await hex('B0 32 00'), ['12 49 07 00 00 00 00 00 00 00']);
  assert.deepEqual(await hex('B0 32 00'), ['12 49 07 00 00 00 00 00 00 00']); // reported even when already off
  assert.deepEqual(await hex('B0 32 7F'), ['12 49 07 00 00 00 01 00 00 00']);
  assert.deepEqual(await hex('B0 44 01'), []); // nothing changes until 69 arrives
  assert.deepEqual(await hex('B0 45 02'), ['12 42 02 20 04 00 82 00 00 00']);
  assert.equal(pedal.live.bpm, 130);
  assert.deepEqual(await hex('B0 44 00'), []);
  assert.deepEqual(await hex('B0 45 78'), ['12 42 02 20 04 00 78 00 00 00']);
  assert.deepEqual(await hex('B0 46 7F'), []);
  await clock.advance(360);
  assert.deepEqual(await hex('B0 46 7F'), ['12 42 02 20 04 00 A7 00 00 00']); // 60000 / 360 = 167
  assert.equal(pedal.live.bpm, 167);
});

test('tap tempo on a clean preset: nothing on the first tap, the tempo and then 12 45 01 on the second, nothing for taps slower than 40', async () => {
  const { hex, pedal, clock } = bench();
  const before = pedal.live.bpm;
  assert.deepEqual(await hex('B0 46 7F'), []);
  assert.equal(pedal.dirty, false);
  await clock.advance(370);
  assert.deepEqual(await hex('B0 46 7F'), ['12 42 02 20 04 00 A2 00 00 00', DIRTY]); // 60000 / 370 = 162
  assert.equal(pedal.live.bpm, 162);
  const slow = bench();
  assert.deepEqual(await slow.hex('B0 46 7F'), []);
  await slow.clock.advance(2400);
  assert.deepEqual(await slow.hex('B0 46 7F'), []); // 25 BPM: no report and no change
  assert.deepEqual([slow.pedal.live.bpm, slow.pedal.dirty], [before, false]);
});

test('control changes: tuner, looper and drums change state silently', async () => {
  const { hex, pedal } = bench();
  for (const message of ['B0 3A 7F', 'B0 3B 7F', 'B0 5C 7F', 'B0 5D 7F', 'B0 5E 07', 'B0 5F 24']) assert.deepEqual(await hex(message), []);
  assert.deepEqual([pedal.tunerOpen, pedal.looperOpen, pedal.drums], [true, true, { editorOpen: true, playing: true, rhythm: 7, volume: 36 }]);
  for (const message of ['B0 3A 00', 'B0 3B 00', 'B0 5C 00', 'B0 5D 00']) await hex(message);
  assert.deepEqual([pedal.tunerOpen, pedal.looperOpen, pedal.drums.editorOpen, pedal.drums.playing], [false, false, false, false]);
  assert.equal(pedal.dirty, false);
});

test('drum rhythm and volume take effect with the drum editor closed and do not start the drums', async () => {
  const { hex, pedal } = bench();
  assert.deepEqual([pedal.drums.editorOpen, pedal.drums.playing], [false, false]);
  assert.deepEqual(await hex('B0 5E 07'), []);
  assert.deepEqual(await hex('B0 5F 28'), []);
  assert.deepEqual(pedal.drums, { editorOpen: false, playing: false, rhythm: 7, volume: 40 });
  assert.deepEqual(pedal.rejected, []);
});

test('the looper: record on an empty looper, play ends the recording, stop, delete; nothing is reported', async () => {
  const { hex, pedal, live } = bench();
  const buffer = await live();
  assert.deepEqual(pedal.looper, { state: 'empty', recordVolume: 80, playVolume: 80, placement: 'post' });
  const step = async (message, state) => {
    assert.deepEqual(await hex(message), [], message);
    assert.equal(pedal.looper.state, state, message);
  };
  await step('B0 3C 7F', 'recording');
  await step('B0 3E 7F', 'playing');
  await step('B0 3E 00', 'stopped');
  await step('B0 3E 7F', 'playing');
  await step('B0 3E 00', 'stopped');
  await step('B0 40 7F', 'empty');
  // nothing to play or stop on an empty looper
  await step('B0 3E 7F', 'empty');
  await step('B0 3E 00', 'empty');
  // record with a loop in it changes nothing here
  await step('B0 3C 7F', 'recording');
  await step('B0 3E 00', 'stopped');
  await step('B0 3C 7F', 'stopped');
  await step('B0 40 7F', 'empty');
  assert.deepEqual([await live(), pedal.dirty, pedal.rejected], [buffer, false, []]);
});

test('the looper: volumes 0 to 100 and the placement, silently; other values are recorded as unknown', async () => {
  const { hex, pedal } = bench();
  for (const message of ['B0 41 50', 'B0 42 5A', 'B0 43 7F']) assert.deepEqual(await hex(message), []);
  assert.deepEqual(pedal.looper, { state: 'empty', recordVolume: 80, playVolume: 90, placement: 'pre' });
  await hex('B0 41 00');
  await hex('B0 42 64');
  await hex('B0 43 00');
  assert.deepEqual(pedal.looper, { state: 'empty', recordVolume: 0, playVolume: 100, placement: 'post' });
  assert.deepEqual(pedal.rejected, []);
  const unknown = ['B0 3C 00', 'B0 3C 40', 'B0 3E 40', 'B0 40 00', 'B0 41 65', 'B0 42 7F', 'B0 43 40', 'B0 3D 7F', 'B0 3F 7F'];
  for (const message of unknown) await hex(message);
  assert.deepEqual(pedal.rejected.map((r) => r.reason), unknown.map(() => 'unknown'));
  assert.deepEqual(pedal.looper, { state: 'empty', recordVolume: 0, playVolume: 100, placement: 'post' });
  pedal.hand.setLooperState({ state: 'playing' });
  assert.equal(pedal.looper.state, 'playing');
});

test('the looper: a change of the placement empties it, the volumes and the same placement again do not', async () => {
  const { hex, pedal } = bench();
  for (const state of ['stopped', 'playing', 'recording']) {
    for (const [message, placement] of [['B0 43 7F', 'pre'], ['B0 43 00', 'post']]) {
      pedal.hand.setLooperState({ state });
      // as on the pedal: record volume, play volume and the placement it already has leave the loop
      for (const same of ['B0 41 50', 'B0 42 46', placement === 'pre' ? 'B0 43 00' : 'B0 43 7F']) assert.deepEqual(await hex(same), []);
      assert.equal(pedal.looper.state, state, `${state}, before ${placement}`);
      assert.deepEqual(await hex(message), []);
      assert.deepEqual([pedal.looper.state, pedal.looper.placement], ['empty', placement], `${state} to ${placement}`);
    }
  }
  assert.deepEqual(pedal.rejected, []);
});

test('opening the port on a fresh MIDI server brings 14 08 01 after 0.3 s', async () => {
  const { pedal, frames, clock } = bench();
  pedal.open();
  await clock.advance(299);
  assert.equal(frames.length, 0);
  await clock.advance(2);
  assert.deepEqual(frames.map((f) => hexBytes(f.frame.data)), ['14 08 01']);
  pedal.open({ freshMidiServer: false });
  await clock.drain();
  assert.equal(frames.length, 1);
});

test('fault: a held acknowledgement arrives with the answer to the next message', async () => {
  const { hex, pedal } = bench();
  pedal.faults.holdNextAck();
  assert.deepEqual(await hex('11 49 00 00 00 00 00 00 00 00'), [DIRTY]); // the report comes, the acknowledgement does not
  assert.equal(pedal.live.enabledMask & 1, 0, 'the write was carried out');
  assert.deepEqual(await hex('12 43'), [ACK, '12 43 00 00']);
  assert.deepEqual(await hex('11 49 00 00 00 00 01 00 00 00'), [ACK]);
  assert.deepEqual(pedal.faultLog, ['held acknowledgement']);
  assert.deepEqual(pedal.ruleBreaks, []);
  const after = bench({ heldAckPosition: 'after' });
  after.pedal.faults.holdNextAck();
  await after.hex('11 49 00 00 00 00 00 00 00 00');
  assert.deepEqual(await after.hex('12 43'), ['12 43 00 00', ACK]);
});

test('fault: a long answer loses its first two frames; short answers are not affected', async () => {
  const { pedal, frames, ask } = bench();
  pedal.faults.dropStartOfNextLongAnswer();
  assert.equal((await ask('12 10')).length, 1); // 6 frames: not long
  frames.length = 0;
  assert.deepEqual(await ask('12 41'), []);
  assert.equal(frames.length, LONG_ANSWER_FRAMES - 2);
  assert.deepEqual(frames.map((f) => f.frame.index), Array.from({ length: 24 }, (_, i) => i + 2));
  assert.equal((await ask('12 41')).length, 1); // complete the second time
  assert.deepEqual(pedal.faultLog, ['lost start']);
});

test('fault: a silent pedal answers nothing, reports nothing and carries nothing out, until it is woken', async () => {
  const { pedal, hex, since } = bench();
  pedal.faults.goSilent();
  assert.deepEqual(await hex('12 43'), []);
  assert.deepEqual(await hex('11 49 00 00 00 00 00 00 00 00'), []);
  assert.deepEqual(await hex('B0 07 10'), []);
  pedal.hand.setModule(1, true);
  assert.deepEqual(await since(0), []);
  assert.equal(pedal.received.length, 3);
  assert.equal(pedal.live.enabledMask & 1, 1);
  pedal.faults.wake();
  assert.deepEqual(await hex('12 43'), ['12 43 00 00']);
});

test('going silent also swallows frames that were already on their way', async () => {
  const { pedal, frames, clock } = bench();
  pedal.send(encodeFrame({ count: 1, index: 0, data: [0x12, 0x41] }));
  await clock.advance(10);
  pedal.faults.goSilent();
  await clock.drain();
  assert.equal(frames.length, 10);
});

test('the simulated pedal notes breaches of the client rules: a message sent into a running answer, a write repeated into a held acknowledgement', async () => {
  const { pedal, clock } = bench();
  const wire = (text) => encodeFrame({ count: 1, index: 0, data: fromHex(text) });
  pedal.send(wire('12 41'));
  await clock.advance(5);
  pedal.send(wire('12 43'));
  await clock.drain();
  assert.deepEqual(pedal.ruleBreaks, [{ rule: 1, bytes: [0x12, 0x43] }]);
  pedal.faults.holdNextAck();
  pedal.send(wire('11 42 01 20 01 00 10'));
  await clock.drain();
  pedal.send(wire('11 42 01 20 01 00 10'));
  await clock.drain();
  assert.equal(pedal.ruleBreaks.at(-1).rule, 3);
});

test('malformed, multi-part and unknown messages are rejected and recorded, with no answer', async () => {
  const { pedal, hex, clock, frames } = bench();
  for (const message of ['11 4F 01 00 00 00 00', '12 3A', '11 43 64 00 00 00', '12 4F 64 00 00 00', '11 49 00 00 00 00 02 00 00 00', '12 43 00', '11 42 09 20 01 00 01', '14 08 00']) {
    assert.deepEqual(await hex(message), [], message);
  }
  assert.deepEqual(pedal.rejected.map((r) => r.reason), Array(8).fill('unknown'));
  pedal.send(encodeFrame({ count: 2, index: 0, data: [0x11, 0x4f, 0, 0, 0, 0] }));
  const broken = encodeFrame({ count: 1, index: 0, data: [0x12, 0x43] });
  broken[1] ^= 1;
  pedal.send(broken);
  pedal.send([0x90, 60, 100]);
  pedal.send([0xb0, 61, 127]);
  await clock.drain();
  assert.deepEqual(pedal.rejected.slice(8).map((r) => r.reason), ['multi-part', 'malformed', 'unknown', 'unknown']);
  assert.equal(frames.length, 0);
  assert.deepEqual(pedal.dangerous, []);
});

test('without a catalogue the simulated pedal stores values as written and knows no defaults', async () => {
  const { hex, live } = bench({ catalog: undefined });
  await hex(param(M.NR, 0, 250));
  await hex(effect(M.NR, 0x12345));
  const buffer = await live();
  assert.equal(buffer.values[M.NR][0], 250);
  assert.equal(buffer.effects[M.NR], 0x12345);
});

// --- what restoring a preset relies on, and faults at a chosen step ---------------------------------------------------

test('fault: a late answer leaves after its delay, and asking again meanwhile breaks no rule', async () => {
  const { pedal, frames, clock } = bench();
  const wire = (text) => encodeFrame({ count: 1, index: 0, data: fromHex(text) });
  pedal.faults.delayNextAnswer(1500);
  pedal.send(wire('12 43'));
  await clock.advance(1400);
  assert.equal(frames.length, 0);
  pedal.send(wire('12 43'));
  await clock.advance(50);
  assert.equal(frames.length, 0, 'the pedal sends one message after the other: the second answer follows the late one');
  await clock.drain();
  assert.equal(frames.length, 2);
  assert.deepEqual(pedal.faultLog, ['late answer']);
  assert.deepEqual(pedal.ruleBreaks, []);
});

test('faults.when injects a fault at the nth message with an opcode: held, lost start, late, silent before and after', async () => {
  const { pedal, hex, ask, frames } = bench();
  pedal.faults.when(0x1149, 'holdAck', 2);
  assert.deepEqual(await hex('11 49 00 00 00 00 00 00 00 00'), [DIRTY, ACK]);
  assert.deepEqual(await hex('11 49 00 00 00 00 01 00 00 00'), []);
  assert.deepEqual(await hex('12 43'), [ACK, '12 43 00 00']);
  pedal.faults.when(0x124f, 'dropStart');
  frames.length = 0;
  assert.deepEqual(await ask('12 4F 03 00 00 00'), []);
  assert.equal(frames.length, 25);
  assert.equal((await ask('12 4F 03 00 00 00')).length, 1);
  assert.deepEqual(pedal.faults.pending(), { heldAcks: 0, lostStarts: 0, when: 0 });
  assert.throws(() => pedal.faults.when(0x1243, 'explode'), RangeError);

  // silent before: the copy is not carried out
  const before = bench();
  before.pedal.faults.when(0x114b, 'silent');
  before.pedal.presets[3].preset.volume = 1;
  assert.deepEqual(await before.hex('11 4B 03 00 35 00'), []);
  assert.equal(before.pedal.presets[3].preset.volume, 1);
  assert.deepEqual(await before.hex('12 43'), []);
  // silent after: carried out, never answered
  const after = bench();
  after.pedal.faults.when(0x114b, 'silentAfter');
  after.pedal.presets[3].preset.volume = 1;
  assert.deepEqual(await after.hex('11 4B 03 00 35 00'), []);
  assert.deepEqual(after.pedal.presets[3], after.pedal.presets[53]);
  assert.deepEqual(await after.hex('12 43'), []);
  assert.deepEqual(after.pedal.faultLog, ['silent after carrying the message out']);
});

test('restore: copy, save and select change exactly what they say; slots an effect does not use are kept, by assumption', async () => {
  const { pedal, hex } = bench();
  // a left-over value in a slot the effect of FX1 does not use
  pedal.presets[2].preset.values[1][6] = 77;
  await hex('11 43 02 00 00 00');
  assert.equal(pedal.live.values[1][6], 77, 'selecting loads the stored record as it is');
  const effects = inventedCatalog.modules[1].effects;
  const other = effects.find((e) => e.id !== pedal.live.effects[1]);
  await hex(build.setEffect(1, other.id));
  assert.equal(pedal.live.values[1][6], 77, 'ASSUMPTION: an effect select leaves the slots the new effect does not use');
  for (const p of other.params) assert.equal(pedal.live.values[1][p.id], p.default);
  await hex(build.savePreset(2, 'Kept', { confirm: true }));
  assert.equal(pedal.presets[2].preset.values[1][6], 77, 'ASSUMPTION: a save stores unused slots as the live buffer holds them');
  assert.deepEqual(pedal.presets[2].preset.section4, [1, 1]);
  // a user preset as the source of a copy
  await hex('11 4B 05 00 02 00');
  assert.deepEqual(pedal.presets[5], pedal.presets[2]);

  // the alternatives: both clear what the effect does not use
  const strict = bench({ assumptions: { saveKeepsUnusedSlots: false, effectSelectKeepsOtherSlots: false } });
  strict.pedal.presets[2].preset.values[1][6] = 77;
  await strict.hex('11 43 02 00 00 00');
  await strict.hex(build.savePreset(2, 'Cleared', { confirm: true }));
  assert.equal(strict.pedal.presets[2].preset.values[1][6], 0);
  strict.pedal.live.values[1][6] = 55;
  await strict.hex(build.setEffect(1, other.id));
  assert.equal(strict.pedal.live.values[1][6], 0);
});
