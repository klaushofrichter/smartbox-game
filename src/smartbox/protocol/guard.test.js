import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GuardError, ALLOWED_OPCODES, classifyMessage, classifyControlChange, assertMessageAllowed, assertWireAllowed,
  encodeHostMessage, guardedSender,
} from './guard.js';
import { build, cc } from './messages.js';
import { crc8, encodeFrame, encodeMessage } from './framing.js';
import { NEVER_SEND_OPCODES, neverSendReason } from './never.js';
import { SmartBoxClient } from './client.js';
import { SimulatedPedal } from './sim/pedal.js';
import { connectWebMidi } from './webmidi.js';
import { fromHex, hexBytes, f32 } from './bytes.js';
import * as library from './index.js';

// Makes wire bytes for anything at all, without the library's encoder: what an attacker or a bug would hand over.
function rawWire(count, index, data) {
  const body = [count, index, data.length, ...data];
  const frame = [crc8(body), ...body];
  return Uint8Array.from([0xf0, ...frame.flatMap((b) => [b >> 4, b & 15]), 0xf7]);
}
const code = (c) => (error) => error instanceof GuardError && error.code === c;

/** Every message of the never-send list, in the forms the sources give, plus the rest of the 11 6x family. */
const NEVER = [
  '11 3F', '11 3F 00', '11 6F', '11 6F 00 00', '11 60', '11 60 01 02 03', '11 61 01', '11 61 6E 00 00 00 00',
  '11 6E 01 00', '11 6E 6E 00', '12 30', '12 30 00',
  ...Array.from({ length: 16 }, (_, i) => `11 6${i.toString(16)}`),
].map(fromHex);

test('the never-send list holds the opcodes of the plan and the specification', () => {
  assert.deepEqual(NEVER_SEND_OPCODES.map(([a, b]) => hexBytes([a, b])).sort(), ['11 3F', '11 60', '11 61', '11 6E', '11 6F', '12 30']);
  for (const message of NEVER) assert.ok(neverSendReason(message), hexBytes(message));
  for (const allowed of ['12 43', '11 43 00 00 00 00', '11 4A', '14 08 00']) assert.equal(neverSendReason(fromHex(allowed)), null);
});

test('no never-send opcode is on the allow-list', () => {
  const allowed = new Set(ALLOWED_OPCODES.map((entry) => entry.opcode));
  for (let second = 0; second < 256; second++) {
    for (const first of [0x11, 0x12]) {
      const opcode = hexBytes([first, second]);
      if (neverSendReason([first, second])) assert.ok(!allowed.has(opcode), opcode);
    }
  }
  assert.deepEqual([...allowed].sort(), [
    '11 11', '11 16', '11 17', '11 42', '11 43', '11 44', '11 47', '11 48', '11 49', '11 4A', '11 4B', '11 4C', '11 4D',
    '12 10', '12 20', '12 24', '12 40', '12 41', '12 43', '12 4F',
  ]);
});

test('every never-send message is refused by every function that takes a message', () => {
  for (const message of NEVER) {
    const what = hexBytes(message);
    assert.equal(classifyMessage(message).code, 'never-send', what);
    assert.throws(() => assertMessageAllowed(message), code('never-send'), what);
    assert.throws(() => assertMessageAllowed(message, { confirm: true }), code('never-send'), what);
    assert.throws(() => encodeHostMessage(message, { confirm: true }), code('never-send'), what);
    assert.throws(() => encodeFrame({ count: 1, index: 0, data: message }), /never-send/, what);
    assert.throws(() => encodeMessage(message), /never-send/, what);
  }
});

test('every never-send message is refused as raw wire bytes, alone and hidden among allowed ones', () => {
  const sent = [];
  const send = guardedSender((bytes) => sent.push(bytes));
  const harmless = encodeHostMessage(build.readCurrentPreset());
  for (const message of NEVER) {
    const wire = rawWire(1, 0, [...message]);
    assert.throws(() => assertWireAllowed(wire), code('never-send'), hexBytes(message));
    assert.throws(() => assertWireAllowed(wire, { confirm: true }), code('never-send'));
    assert.throws(() => send(wire, { confirm: true }), code('never-send'));
    assert.throws(() => send([...harmless, ...wire]), code('never-send'));
    assert.throws(() => send([...wire, ...harmless]), code('never-send'));
    assert.throws(() => send([...harmless, 0xb0, 92, 127, ...wire, ...harmless]), code('never-send'));
    // as the first part of a multi-part message
    assert.throws(() => send(rawWire(3, 0, [...message])), code('never-send'));
  }
  assert.deepEqual(sent, []);
});

test('a frame with count FF is refused whatever it carries, and so is every multi-part frame', () => {
  const sent = [];
  const send = guardedSender((bytes) => sent.push(bytes));
  for (const data of [[0x12, 0x43], [0x11, 0x61, 1], [1, 2, 3, 4, 5], Array(19).fill(0xaa)]) {
    for (const index of [0, 1, 200, 255]) {
      assert.throws(() => send(rawWire(0xff, index, data)), code('never-send'));
      // even with a wrong CRC the count is seen first
      const broken = rawWire(0xff, index, data);
      broken[1] ^= 1;
      assert.throws(() => send(broken), code('never-send'));
    }
  }
  assert.throws(() => send(rawWire(2, 0, [0x12, 0x43])), code('not-allowed'));
  assert.throws(() => send(rawWire(2, 1, [0x12, 0x43])), code('not-allowed'));
  assert.throws(() => send(rawWire(27, 0, [0x11, 0x4f, 1, 0, 0, 0])), code('not-allowed'));
  assert.deepEqual(sent, []);
});

test('opcodes that are not on the allow-list are refused: import, IR and Clone uploads, anything unknown', () => {
  for (const text of [
    '11 4F 01 00 00 00 00', '11 21 00', '11 22 00', '11 23 00', '11 25 00', '11 26 00', '11 27 00',
    '12 3A', '12 3B', '11 30', '11 00', '12 00', '13 00', '14 08 00', '12 1B 01 00 00 00', '10 43', '00 00', 'FF FF',
    '11 12 02 02 00 00 01 00 00 00', '12 42', '12 44', '12 45', '12 47', '12 48', '12 49', '12 4E',
  ]) {
    const message = fromHex(text);
    assert.equal(classifyMessage(message).code, 'not-allowed', text);
    assert.throws(() => assertWireAllowed(rawWire(1, 0, [...message]), { confirm: true }), code('not-allowed'), text);
  }
  // exhaustive over the first two bytes: only the allow-list's opcodes can pass at all
  const allowed = new Set(ALLOWED_OPCODES.map((entry) => entry.opcode));
  for (let first = 0; first < 256; first++) {
    for (let second = 0; second < 256; second++) {
      if (allowed.has(hexBytes([first, second]))) continue;
      for (const length of [2, 4, 6, 10, 14, 19]) {
        const message = [first, second, ...Array(length - 2).fill(0)];
        assert.equal(classifyMessage(message).allowed, false);
      }
    }
  }
});

test('an allowed opcode in another shape or outside its verified range is refused', () => {
  const refused = [
    '12 43 00', '12 10 00', '12 41 01 00', '12 4F', '12 4F 64 00 00 00', '12 4F 00 00', '12 20 00', '12 24 00',
    '11 43 64 00 00 00', '11 43 00 00', '11 43 00 00 00 01',
    `11 49 0A 00 00 00 01 00 00 00`, '11 49 00 00 00 00 02 00 00 00',
    '11 4D 02 00 01', '11 4D 00 09 01', '11 4D 00 00 02',
    '11 47 01 00 00 00 02 00 00 00 00 00 00 00', '11 47 0A 00 00 00 0A 00 00 00 00 00 00 00', '11 47 01 00 00 00 78 56 34 12',
    `11 48 0A 00 00 00 00 00 00 00 ${hexBytes(f32(1))}`, `11 48 00 00 00 00 08 00 00 00 ${hexBytes(f32(1))}`,
    `11 48 00 00 00 00 00 00 00 00 ${hexBytes(f32(10001))}`, '11 48 00 00 00 00 00 00 00 00 00 00 80 7F', '11 48 00 00 00 00 00 00 00 00 00 00 C0 7F',
    '11 44 00 01 02 03 04 05 06 07 09 08', '11 44 00 01 03 02 04 05 06 07 08 09', '11 44 00 00 02 03 04 05 06 07 08 09',
    '11 44 02 03 04 00 05 01 06 07 08 09', '11 44 00 01 02 03 04 05 06 07 08',
    '11 42 01 20 01 00 65', '11 42 02 20 01 00 27 00', '11 42 02 20 01 00 05 01', '11 42 03 20 01 00 01', '11 42 05 30 01 00 01',
    '11 42 01 20 04 00 10', '11 42 02 20 04 00 78 00 00 00',
  ];
  for (const text of refused) assert.equal(classifyMessage(fromHex(text)).code, 'not-allowed', text);
});

test('persistent writes pass only with confirm: true, and only in their verified shape', () => {
  const persistent = [
    build.setSetting('brightness', 3, { confirm: true }),
    build.setFootswitchTarget(2, 5, { confirm: true }),
    build.setExpressionTarget(1, { confirm: true }),
    build.savePreset(7, 'My Sound', { confirm: true }),
    build.renamePreset(7, 'Other', { confirm: true }),
    build.copyPreset(49, 50, { confirm: true }),
  ];
  for (const message of persistent) {
    assert.equal(classifyMessage(message).risk, 'persistent');
    assert.throws(() => assertMessageAllowed(message), code('needs-confirm'));
    assert.throws(() => assertMessageAllowed(message, { confirm: 1 }), code('needs-confirm'));
    assert.throws(() => encodeHostMessage(message), code('needs-confirm'));
    const wire = encodeHostMessage(message, { confirm: true });
    assert.throws(() => assertWireAllowed(wire), code('needs-confirm'));
    assert.throws(() => guardedSender(() => assert.fail('sent'))(wire), code('needs-confirm'));
    assert.equal(assertWireAllowed(wire, { confirm: true })[0].risk, 'persistent');
  }
  const name = '41 62 63 00 00 00 00 00 00 00';
  for (const text of [
    `11 4A 32 00 00 00 ${name} 00 00 00`, // a factory preset
    `11 4A 00 00 00 00 ${name}`, // the 16-byte form of the sibling pedal, not verified here
    `11 4A 00 00 00 00 ${name} 00 00 01`,
    '11 4A 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00', // empty name
    '11 4A 00 00 00 00 41 00 42 00 00 00 00 00 00 00 00 00 00', // not zero-padded
    '11 4A 00 00 00 00 41 3F 00 00 00 00 00 00 00 00 00 00 00', // a character outside the set
    '11 4A 00 00 00 00 20 41 00 00 00 00 00 00 00 00 00 00 00', // starts with a space
    `11 4C 32 00 00 00 ${name}`, `11 4C 00 00 00 00 ${name} 00 00 00`, '11 4C 00 00 00 00 41 7F 00 00 00 00 00 00 00 00',
    '11 11 03 02 00 00 0B 00 00 00', '11 11 03 02 00 00 FF FF FF FF', // brightness 11, -1
    '11 11 01 03 00 00 15 00 00 00', '11 11 01 03 00 00 EB FF FF FF', // input level 21, -21
    '11 11 01 01 00 00 00 00 00 00', '11 11 02 01 00 00 02 00 00 00', // firmware and preset format records
    '11 11 01 02 00 00 01 00 00 00', '11 11 03 04 00 00 01 00 00 00', // tags no source writes
    '11 11 08 04 00 00 01 00 00 00', '11 11 07 02 00 00 01 00 00 00', '11 11 03 02 01 00 01 00 00 00',
    '11 4B 32 00 00 00', '11 4B 63 00 00 00', // copy onto a factory preset
    '11 4B 07 00 07 00', // onto itself
    '11 4B 00 00 64 00', '11 4B 00 01 00 00', '11 4B 00 00 01 01', // a source or destination that does not exist
    '11 4B 00 00 01', '11 4B 00 00 01 00 00', '11 4B 00 00 00 00 01 00 00 00', // another size, among them 32-bit indexes
    '11 11 03 02 00 00 01', '11 16 01 03', '11 16 06 03', '11 16 00 12', '11 16 00', '11 17 00 01', '11 17 01 08', '11 17 02 01',
  ]) assert.equal(classifyMessage(fromHex(text)).code, 'not-allowed', text);
});

test('control changes: only the verified numbers and values on channel 1', () => {
  const allowed = [[1, 1], [1, 100], [6, 0], [6, 100], [7, 50], [22, 127], [25, 127], [43, 0], [51, 127], [58, 127], [59, 0],
    [68, 2], [69, 127], [70, 127], [92, 0], [93, 127], [94, 9], [95, 100],
    [60, 127], [62, 127], [62, 0], [64, 127], [65, 0], [65, 100], [66, 0], [66, 100], [67, 0], [67, 127]];
  for (const [number, value] of allowed) assert.equal(classifyControlChange([0xb0, number, value]).allowed, true, `${number} ${value}`);
  const refused = [[1, 0], [1, 101], [6, 101], [7, 101], [22, 0], [25, 64], [43, 1], [51, 64], [58, 1], [68, 3], [70, 0], [92, 64], [94, 10], [95, 101],
    [0, 0], [29, 0], [29, 127], [61, 0], [61, 127], [63, 0], [63, 127], [71, 127], [72, 127], [120, 0], [121, 0], [123, 0],
    // the looper: only the values that were sent to the pedal
    [60, 0], [60, 1], [60, 126], [62, 1], [62, 64], [62, 126], [64, 0], [64, 1], [64, 126], [65, 101], [65, 127], [66, 101], [66, 127], [67, 1], [67, 64], [67, 126]];
  for (const [number, value] of refused) {
    assert.equal(classifyControlChange([0xb0, number, value]).allowed, false, `${number} ${value}`);
    assert.throws(() => assertWireAllowed([0xb0, number, value]), code('not-allowed'));
  }
  // exhaustive: nothing outside the table passes, on any channel
  let passed = 0;
  for (let status = 0x80; status < 0xf0; status++) {
    for (let number = 0; number < 128; number++) {
      for (const value of [0, 1, 64, 100, 127]) {
        let ok = true;
        try { assertWireAllowed([status, number, value]); } catch { ok = false; }
        if (ok) {
          passed++;
          assert.equal(status, 0xb0);
          assert.ok([1, 6, 7, 22, 23, 24, 25, 58, 59, 60, 62, 65, 66, 68, 69, 70, 92, 93, 94, 95].includes(number) || (number >= 43 && number <= 51), `cc ${number}`);
        }
      }
    }
  }
  assert.ok(passed > 0);
});

test('looper delete (control change 64) erases the loop and passes only with confirm: true', () => {
  const wire = [0xb0, 64, 127];
  assert.deepEqual(classifyControlChange(wire), { allowed: true, reason: '', name: 'looper delete', needsConfirm: true });
  const sent = [];
  const send = guardedSender((bytes) => sent.push(Array.from(bytes)));
  for (const options of [undefined, {}, { confirm: false }, { confirm: 1 }, { confirm: 'yes' }]) {
    assert.throws(() => assertWireAllowed(wire, options), code('needs-confirm'));
    assert.throws(() => send(wire, options), code('needs-confirm'));
  }
  // hidden among control changes that need no confirmation, it holds the whole send back
  assert.throws(() => send([0xb0, 62, 0, 0xb0, 64, 127]), code('needs-confirm'));
  assert.deepEqual(sent, []);
  assert.deepEqual(assertWireAllowed(wire, { confirm: true }).map((item) => [item.kind, item.risk]), [['control-change', 'live']]);
  send(wire, { confirm: true });
  assert.deepEqual(sent, [wire]);
  assert.throws(() => cc.looperDelete(), /confirm: true/);
  assert.throws(() => cc.looperDelete({ confirm: 1 }), /confirm: true/);
  // only the looper's placement asks for it as well
  for (let number = 0; number < 128; number++) {
    for (const value of [0, 127]) assert.equal(classifyControlChange([0xb0, number, value]).needsConfirm, (number === 64 && value === 127) || number === 67, `cc ${number}`);
  }
});

test('the looper placement (control change 67) empties the looper and passes only with confirm: true', () => {
  for (const wire of [[0xb0, 67, 127], [0xb0, 67, 0]]) {
    assert.deepEqual(classifyControlChange(wire), { allowed: true, reason: '', name: 'looper placement', needsConfirm: true });
    const sent = [];
    const send = guardedSender((bytes) => sent.push(Array.from(bytes)));
    for (const options of [undefined, {}, { confirm: false }, { confirm: 1 }, { confirm: 'yes' }]) {
      assert.throws(() => assertWireAllowed(wire, options), code('needs-confirm'));
      assert.throws(() => send(wire, options), code('needs-confirm'));
    }
    assert.throws(() => send([0xb0, 65, 80, ...wire]), code('needs-confirm'));
    assert.deepEqual(sent, []);
    assert.deepEqual(assertWireAllowed(wire, { confirm: true }).map((item) => [item.kind, item.risk]), [['control-change', 'live']]);
    send(wire, { confirm: true });
    assert.deepEqual(sent, [wire]);
  }
  for (const options of [undefined, {}, { confirm: false }, { confirm: 1 }]) assert.throws(() => cc.looperPlacement('pre', options), /confirm: true/);
  // the two volumes ask for nothing: they were seen to leave the loop alone
  for (const number of [65, 66]) assert.equal(classifyControlChange([0xb0, number, 80]).needsConfirm, false);
});

test('wire bytes that are no complete, valid MIDI are refused', () => {
  const good = encodeHostMessage(build.readLive());
  const refused = [
    [], good.subarray(0, -1), good.subarray(1), [...good, 0xb0, 92], [0xb0, 92], [0x01, 0x02], [0xf8], [0xff], [0xfe],
    [0xc0, 5], [0x90, 60, 100], [0xf0, 0xf7], [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7], // a universal identity request
    [...good.subarray(0, 5), 0x10, ...good.subarray(6)], [0xf0, ...good.subarray(1, -1), 0x00, 0xf7],
    [0x80, 0x80, ...good], // the Bluetooth header: wrap after the guard, not before
    [300], ['a'], 'f0', null,
  ];
  for (const bytes of refused) assert.throws(() => assertWireAllowed(bytes), GuardError, JSON.stringify(bytes));
  const flipped = Uint8Array.from(good);
  flipped[2] ^= 1;
  assert.throws(() => assertWireAllowed(flipped), code('malformed'));
  assert.throws(() => guardedSender('not a function'), TypeError);
});

test('every message the builders make passes the guard, and the guard reports its risk class', () => {
  const live = [
    build.selectPreset(99), build.setModule(8, true), build.setAmpMode(true), build.setEffect(9, 0xffffffff), build.setParameter(9, 7, -10000),
    build.setChain([0, 6, 1, 2, 3, 4, 5, 7, 8, 9]), build.setPresetVolume(100), build.setTempo(260), build.assignFootswitch(1, 8, true),
  ];
  const reads = [build.readCurrentPreset(), build.readSettings(), build.readNames(), build.readLive(), build.readStored(99), build.readIrNames(), build.readCloneNames()];
  for (const message of reads) assert.equal(assertWireAllowed(encodeHostMessage(message))[0].risk, 'read');
  for (const message of live) assert.equal(assertWireAllowed(encodeHostMessage(message))[0].risk, 'live');
  const several = [...encodeHostMessage(reads[0]), ...cc.drumPlay(true), ...encodeHostMessage(live[0])];
  assert.deepEqual(assertWireAllowed(several).map((item) => item.kind), ['message', 'control-change', 'message']);
});

test('the chain orders that pass are exactly the 720 with DRV AMP IR EQ together and Clone last', () => {
  let passed = 0;
  const permute = (rest, done) => {
    if (!rest.length) {
      const order = [...done, 9];
      if (classifyMessage([0x11, 0x44, ...order]).allowed) {
        passed++;
        const drv = order.indexOf(2);
        assert.deepEqual(order.slice(drv, drv + 4), [2, 3, 4, 5]);
      }
      return;
    }
    rest.forEach((m, i) => permute([...rest.slice(0, i), ...rest.slice(i + 1)], [...done, m]));
  };
  permute([0, 1, 2, 3, 4, 5, 6, 7, 8], []);
  assert.equal(passed, 720);
});

test('the client and the WebMIDI adapter have no way to send a never-send message', async () => {
  const sent = [];
  const client = new SmartBoxClient({ send: (bytes) => sent.push(bytes) });
  for (const message of NEVER) {
    await assert.rejects(client._read(message), /never-send/);
    await assert.rejects(client._write(message, { confirm: true }), /never-send/);
    assert.throws(() => client._send(rawWire(1, 0, [...message]), { confirm: true }), code('never-send'));
    await assert.rejects(client._sendAndWait(rawWire(1, 0, [...message]), { kind: 'write', opcode: 0x1408, limit: 10, confirm: true }), code('never-send'));
    await assert.rejects(client._controlChange(rawWire(0xff, 0, [...message])), code('never-send'));
  }
  assert.deepEqual(sent, []);
  // the adapter hands the output port to the client's guarded sender and to nothing else
  const output = { name: 'Smart Box MIDI', send: (bytes) => sent.push(bytes) };
  const input = { name: 'Smart Box MIDI', addEventListener() {}, removeEventListener() {} };
  const navigator = { requestMIDIAccess: async () => ({ inputs: new Map([['i', input]]), outputs: new Map([['o', output]]) }) };
  const connection = await connectWebMidi({ navigator, settle: 0 });
  for (const message of NEVER) assert.throws(() => connection.client._send(rawWire(1, 0, [...message]), { confirm: true }), code('never-send'));
  assert.deepEqual(sent, []);
});

test('the library exports no builder for import, IR or Clone uploads, session start, reset or firmware', () => {
  const names = [...Object.keys(library), ...Object.keys(build), ...Object.keys(cc), ...Object.getOwnPropertyNames(SmartBoxClient.prototype)];
  for (const name of names) assert.doesNotMatch(name.replace(/preset/gi, ''), /import|upload|firmware|reset|reboot|session|clear|update/i, name);
  assert.deepEqual(Object.keys(build).sort(), [
    'assignFootswitch', 'copyPreset', 'readCloneNames', 'readCurrentPreset', 'readIrNames', 'readLive', 'readNames', 'readSettings', 'readStored',
    'renamePreset', 'savePreset', 'selectPreset', 'setAmpMode', 'setChain', 'setEffect', 'setExpressionTarget', 'setFootswitchTarget',
    'setModule', 'setParameter', 'setPresetVolume', 'setSetting', 'setTempo',
  ]);
});

test('the simulated pedal records a never-send message that reaches it, answers nothing and changes nothing', () => {
  const delivered = [];
  const pedal = new SimulatedPedal({ deliver: (bytes) => delivered.push(bytes), frameInterval: 0, timers: { setTimeout: (f) => f(), clearTimeout() {}, now: () => 0 } });
  const before = JSON.stringify([pedal.presets, pedal.live, [...pedal.settings]]);
  for (const message of NEVER) pedal.send(rawWire(1, 0, [...message]));
  pedal.send(rawWire(0xff, 4, [1, 2, 3]));
  assert.equal(pedal.dangerous.length, NEVER.length + 1);
  assert.deepEqual(delivered, []);
  assert.equal(JSON.stringify([pedal.presets, pedal.live, [...pedal.settings]]), before);
  // and it tells them apart from what is merely unknown
  pedal.send(rawWire(1, 0, [0x11, 0x4f, 1, 0, 0, 0, 0]));
  assert.equal(pedal.dangerous.length, NEVER.length + 1);
  assert.equal(pedal.rejected.at(-1).reason, 'unknown');
});
