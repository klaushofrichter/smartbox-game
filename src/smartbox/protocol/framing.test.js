import test from 'node:test';
import assert from 'node:assert/strict';
import {
  crc8, encodeFrame, encodeMessage, decodeFrame, assemble, Assembler, MidiSplitter, FramingError, wrapForBluetooth,
  MAX_FRAME_DATA,
} from './framing.js';
import { fromHex, hexBytes } from './bytes.js';

// Test-side encoder, written independently of the module under test; it can also make frames the module refuses.
function rawWire(count, index, data, { crc, length } = {}) {
  const body = [count, index, length ?? data.length, ...data];
  const frame = [crc ?? crc8(body), ...body];
  return Uint8Array.from([0xf0, ...frame.flatMap((b) => [b >> 4, b & 15]), 0xf7]);
}
const invented = (n, seed = 7) => Array.from({ length: n }, (_, i) => (i * 37 + seed) & 255);
const code = (c) => (error) => error instanceof FramingError && error.code === c;

test('crc8 is CRC-8 with polynomial 0x07, initial value 0: the standard check value', () => {
  assert.equal(crc8(new TextEncoder().encode('123456789')), 0xf4);
  assert.equal(crc8([]), 0);
});

test('the four basic read requests encode to the frames every public description gives', () => {
  const frames = {
    '12 43': 'F0 00 07 00 01 00 00 00 02 01 02 04 03 F7',
    '12 10': 'F0 0B 09 00 01 00 00 00 02 01 02 01 00 F7',
    '12 40': 'F0 00 0E 00 01 00 00 00 02 01 02 04 00 F7',
    '12 41': 'F0 00 09 00 01 00 00 00 02 01 02 04 01 F7',
  };
  for (const [message, wire] of Object.entries(frames)) {
    assert.equal(hexBytes(encodeFrame({ count: 1, index: 0, data: fromHex(message) })), wire);
    assert.deepEqual(decodeFrame(fromHex(wire)), { count: 1, index: 0, data: fromHex(message) });
  }
});

test('a frame round-trips for every data length from 1 to 19', () => {
  for (let n = 1; n <= MAX_FRAME_DATA; n++) {
    const data = Uint8Array.from([0x12, ...invented(n - 1, n)]);
    const wire = encodeFrame({ count: 3, index: 1, data });
    assert.equal(wire.length, 2 + 2 * (4 + n));
    assert.ok(wire.subarray(1, -1).every((b) => b < 16), 'only half-bytes between F0 and F7');
    assert.deepEqual(decodeFrame(wire), { count: 3, index: 1, data });
    assert.deepEqual(wire, rawWire(3, 1, [...data]));
  }
});

test('a full frame is 48 bytes on the wire', () => {
  assert.equal(encodeFrame({ count: 1, index: 0, data: [0x12, ...invented(18)] }).length, 48);
});

test('messages of 2 to 2100 bytes round-trip through frames of at most 19 bytes', () => {
  for (const size of [2, 18, 19, 20, 38, 39, 107, 476, 508, 2002, 2100]) {
    const message = Uint8Array.from([0x12, 0x41, ...invented(size - 2, size)]);
    const wires = encodeMessage(message);
    assert.equal(wires.length, Math.ceil(size / 19));
    const frames = wires.map(decodeFrame);
    frames.forEach((frame, i) => {
      assert.equal(frame.count, wires.length);
      assert.equal(frame.index, i);
      assert.equal(frame.data.length, i < wires.length - 1 ? 19 : size - 19 * (wires.length - 1));
    });
    assert.deepEqual(assemble(frames), [message]);
  }
});

test('encodeFrame refuses frames that break the format', () => {
  assert.throws(() => encodeFrame({ count: 1, index: 0, data: invented(20) }), code('length'));
  assert.throws(() => encodeFrame({ count: 1, index: 0, data: [] }), code('length'));
  assert.throws(() => encodeFrame({ count: 0, index: 0, data: [0x12, 0x43] }), code('count'));
  assert.throws(() => encodeFrame({ count: 2, index: 2, data: [1] }), code('index'));
  assert.throws(() => encodeFrame({ count: 1, index: -1, data: [1] }), code('index'));
  assert.throws(() => encodeFrame({ count: 1, index: 0, data: [0x12, 256] }), TypeError);
  assert.throws(() => encodeMessage([0x12]), code('length'));
});

test('encodeFrame cannot build a frame with count FF or a first frame with a never-send opcode', () => {
  assert.throws(() => encodeFrame({ count: 0xff, index: 0, data: [1, 2, 3] }), code('never-send'));
  assert.throws(() => encodeFrame({ count: 0xff, index: 7, data: [1, 2, 3] }), code('never-send'));
  for (const opcode of ['11 3F', '11 6F', '11 60', '11 61 01', '11 6E 6E 00', '11 65', '12 30']) {
    assert.throws(() => encodeFrame({ count: 1, index: 0, data: fromHex(opcode) }), code('never-send'), opcode);
    assert.throws(() => encodeMessage(fromHex(opcode)), code('never-send'), opcode);
  }
  // a message too long for 254 frames would need count FF or more
  assert.throws(() => encodeMessage([0x12, 0x41, ...invented(254 * 19)]), code('count'));
});

test('decodeFrame rejects every kind of corruption with a clear error', () => {
  const good = encodeFrame({ count: 1, index: 0, data: [0x12, 0x43, 0x05, 0x00] });
  assert.throws(() => decodeFrame(good.subarray(1)), code('start'));
  assert.throws(() => decodeFrame(good.subarray(0, -1)), code('end'));
  assert.throws(() => decodeFrame([]), code('start'));
  const notHalf = Uint8Array.from(good);
  notHalf[5] = 0x10;
  assert.throws(() => decodeFrame(notHalf), code('half-byte'));
  assert.throws(() => decodeFrame([0xf0, ...good.subarray(1, -2), 0xf7]), code('odd'));
  assert.throws(() => decodeFrame([0xf0, 0, 0, 0, 1, 0, 0, 0xf7]), code('header'));
  assert.throws(() => decodeFrame(rawWire(1, 0, [0x12, 0x43], { crc: 0x00 })), code('crc'));
  assert.throws(() => decodeFrame(rawWire(1, 0, [0x12, 0x43], { length: 3 })), code('length'));
  assert.throws(() => decodeFrame(rawWire(1, 0, [0x12, 0x43, ...invented(18)])), code('length'));
  assert.throws(() => decodeFrame(rawWire(1, 0, [])), code('length'));
  assert.throws(() => decodeFrame(rawWire(0, 0, [0x12, 0x43])), code('count'));
  assert.throws(() => decodeFrame(rawWire(2, 2, [0x12, 0x43])), code('index'));
  assert.throws(() => decodeFrame(rawWire(0xff, 3, [1, 2, 3])), code('never-send'));
});

test('every single flipped bit of a frame is detected', () => {
  const good = encodeFrame({ count: 2, index: 1, data: [0x12, 0x48, ...invented(12)] });
  for (let i = 1; i < good.length - 1; i++) {
    for (let bit = 0; bit < 4; bit++) {
      const bad = Uint8Array.from(good);
      bad[i] ^= 1 << bit;
      assert.throws(() => decodeFrame(bad), FramingError, `byte ${i} bit ${bit}`);
    }
  }
});

test('assemble joins parts and rejects missing, repeated, reordered parts, a changing count and an unfinished message', () => {
  const parts = encodeMessage([0x12, 0x41, ...invented(60)]).map(decodeFrame); // 4 parts
  const single = decodeFrame(encodeFrame({ count: 1, index: 0, data: [0x14, 0x08, 0x00] }));
  assert.deepEqual(assemble([single, ...parts, single]).map((m) => m.length), [3, 62, 3]);
  assert.throws(() => assemble([parts[0], parts[2]]), code('missing'));
  assert.throws(() => assemble([parts[0], parts[1], parts[1]]), code('repeated'));
  assert.throws(() => assemble([parts[1]]), code('missing-start'));
  assert.throws(() => assemble([parts[0], { ...parts[1], count: 5 }]), code('count-changed'));
  assert.throws(() => assemble([parts[0], parts[1]]), code('unfinished'));
  assert.throws(() => assemble([parts[0], single]), code('unfinished'));
});

test('Assembler reports a lost start once, says when the broken transfer has ended, and recovers', () => {
  const parts = encodeMessage([0x12, 0x41, ...invented(500)]).map(decodeFrame); // 27 parts
  const assembler = new Assembler();
  const results = parts.slice(2).map((frame) => assembler.push(frame));
  assert.equal(results.filter((r) => r.error).length, 1);
  assert.equal(results[0].error.code, 'missing-start');
  assert.ok(results.every((r) => r.message === null));
  assert.deepEqual(results.map((r) => r.ended).lastIndexOf(true), results.length - 1);
  assert.equal(results.filter((r) => r.ended).length, 1);
  // the next transfer is complete
  const again = parts.map((frame) => assembler.push(frame));
  assert.ok(again.every((r) => r.error === null));
  assert.equal(again.at(-1).message.length, 502);
});

test('Assembler drops an unfinished transfer when a new one begins, and keeps the new one', () => {
  const parts = encodeMessage([0x12, 0x41, ...invented(40)]).map(decodeFrame);
  const assembler = new Assembler();
  assert.equal(assembler.push(parts[0]).error, null);
  assert.deepEqual(assembler.progress, { received: 1, count: 3 });
  const restart = assembler.push(parts[0]);
  assert.equal(restart.error.code, 'unfinished');
  assert.equal(assembler.push(parts[1]).error, null);
  assert.equal(assembler.push(parts[2]).message.length, 42);
  assert.equal(assembler.progress, null);
});

test('MidiSplitter cuts a byte stream into SysEx and other messages, across chunk borders', () => {
  const a = encodeFrame({ count: 1, index: 0, data: [0x12, 0x43] });
  const b = encodeFrame({ count: 1, index: 0, data: [0x14, 0x08, 0x00] });
  const stream = [...a, 0xb0, 92, 127, ...b, 0xf8, 0xc0, 5];
  const whole = new MidiSplitter().push(stream);
  assert.deepEqual(whole.map((i) => i.type), ['sysex', 'midi', 'sysex', 'midi', 'midi']);
  assert.deepEqual(whole[0].bytes, a);
  assert.deepEqual([...whole[1].bytes], [0xb0, 92, 127]);
  assert.deepEqual([...whole[4].bytes], [0xc0, 5]);
  for (let cut = 1; cut < stream.length; cut++) {
    const splitter = new MidiSplitter();
    const items = [...splitter.push(stream.slice(0, cut)), ...splitter.push(stream.slice(cut))];
    assert.deepEqual(items.map((i) => hexBytes(i.bytes)), whole.map((i) => hexBytes(i.bytes)), `cut at ${cut}`);
  }
});

test('MidiSplitter reports bytes that are no message and a SysEx message cut short', () => {
  const splitter = new MidiSplitter();
  assert.deepEqual(splitter.push([0x01, 0x02, 0xb0, 1, 2]).map((i) => i.type), ['invalid', 'midi']);
  assert.deepEqual(splitter.push([0xf0, 0x01, 0x02, 0xb0, 1, 2]).map((i) => i.type), ['invalid', 'midi']);
  assert.deepEqual(splitter.push([0xb0, 1, 0xb0, 3, 4]).map((i) => i.type), ['invalid', 'midi']);
  assert.throws(() => splitter.push([300]), TypeError);
});

test('wrapForBluetooth is untested on hardware and needs the opt-in', () => {
  const wire = encodeFrame({ count: 1, index: 0, data: [0x12, 0x43] });
  assert.throws(() => wrapForBluetooth(wire), /untested on hardware/);
  assert.deepEqual([...wrapForBluetooth(wire, { untestedOnHardware: true })], [0x80, 0x80, ...wire]);
});
