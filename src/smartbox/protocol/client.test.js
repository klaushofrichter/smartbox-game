import test from 'node:test';
import assert from 'node:assert/strict';
import { SmartBoxClient, PedalSilentError, ClientStoppedError, NotAcknowledgedError, VerifyError } from './client.js';
import { ProtocolError } from './messages.js';
import { GuardError } from './guard.js';
import { decodeFrame, encodeFrame, encodeMessage, MidiSplitter } from './framing.js';
import { hexBytes, fromHex } from './bytes.js';
import { createRig } from './testkit/rig.js';
import { FakeClock } from './testkit/clock.js';
import { M } from './testkit/fixtures.js';
import { encodeSettings, report } from './sim/encode.js';

/** What the client sent, as text: message data for SysEx, "CC n v" for control changes. */
const log = (sent, from = 0) => sent.slice(from).map((bytes) => (bytes[0] === 0xf0 ? hexBytes(decodeFrame(bytes).data) : `CC ${bytes[1]} ${bytes[2]}`));
const opcodes = (sent, from = 0) => log(sent, from).map((text) => text.slice(0, 5));
const wire = (text) => encodeFrame({ count: 1, index: 0, data: fromHex(text) });
const OK = { confirm: true };
const LIVE_READ = ['12 43', '12 41', '12 43'];
/** Asserts that the test never made the client break a rule or send anything dangerous. */
const clean = (rig) => {
  assert.deepEqual(rig.pedal.dangerous, []);
  assert.deepEqual(rig.pedal.rejected, []);
  assert.deepEqual(rig.pedal.ruleBreaks, []);
};

// --- reads ------------------------------------------------------------------------------------------------------

test('reads return what the pedal holds', async () => {
  const rig = createRig();
  const { client, pedal, run } = rig;
  assert.equal(await run(client.readCurrentPreset()), 0);
  assert.deepEqual(await run(client.readNames()), pedal.presets.map((p) => p.name));
  const settings = await run(client.readSettings());
  assert.equal(settings.values.masterVolume, 50);
  assert.equal(settings.firmwareText, 'V1.2.3');
  const { index, live } = await run(client.readLive());
  assert.equal(index, 0);
  assert.deepEqual(live, pedal.live);
  const stored = await run(client.readStored(77));
  assert.equal(stored.name, pedal.presets[77].name);
  assert.deepEqual(stored.preset, pedal.presets[77].preset);
  assert.deepEqual((await run(client.readIrNames())).names, pedal.irNames.names);
  assert.deepEqual((await run(client.readCloneNames())).flags, [1, 1, 1, 1, 1]);
  const all = await run(client.readAll());
  assert.deepEqual(Object.keys(all), ['index', 'live', 'settings', 'names']);
  assert.equal(client.state, 'ready');
  clean(rig);
});

test('the live buffer is read between two 12 43 and accepted only when both agree', async () => {
  const rig = createRig({ client: { follow: false } });
  const { client, pedal, run, sent, clock } = rig;
  const promise = client.readLive();
  await clock.advance(10); // 12 43 answered, 12 41 on its way
  pedal.hand.selectPreset(42); // somebody steps on a footswitch
  const { index, live } = await run(promise);
  assert.equal(index, 42);
  assert.deepEqual(live, pedal.live);
  assert.deepEqual(opcodes(sent), [...LIVE_READ, ...LIVE_READ]);
  clean(rig);
});

test('what a method returns is a copy: changing it does not change the shadow', async () => {
  const { client, run } = createRig();
  const { live } = await run(client.readLive());
  live.volume = 1;
  live.values[0][0] = 99;
  assert.notEqual(client.shadow.live.volume, 1);
  assert.notEqual(client.shadow.live.values[0][0], 99);
});

// --- rule 1: one message in flight ------------------------------------------------------------------------------

test('rule 1: calls made at the same time go out one after the other, each after the complete answer to the one before', async () => {
  const rig = createRig();
  const { client, pedal, sent, clock } = rig;
  const answersComplete = [];
  let inFlight = 0;
  let worst = 0;
  const originalSend = pedal.send.bind(pedal);
  pedal.send = (bytes) => { inFlight++; worst = Math.max(worst, inFlight); originalSend(bytes); };
  const splitter = new MidiSplitter();
  pedal.connect((bytes) => {
    for (const item of splitter.push(bytes)) {
      const frame = decodeFrame(item.bytes);
      if (frame.index === frame.count - 1 && !(frame.data[0] === 0x12 && frame.data[1] === 0x45)) { inFlight--; answersComplete.push(clock.time); }
    }
    client.receive(bytes);
  });
  const calls = [client.readNames(), client.readLive(), client.setModule(M.NR, false), client.readSettings(), client.setTempo(100), client.readStored(5), client.selectPreset(9)];
  assert.equal(client.state, 'busy');
  assert.equal(sent.length, 0, 'nothing leaves before the caller yields');
  await clock.drain();
  await Promise.all(calls);
  assert.equal(worst, 1);
  assert.equal(client.state, 'ready');
  assert.equal(sent.length, client.stats.sent);
  clean(rig);
});

test('a later call waits even when an earlier one fails', async () => {
  const rig = createRig();
  const { client, run } = rig;
  const failing = client.setEffect(M.FX1, 0x203, {}).then(() => client.readStored(1));
  const bad = client.setModule(M.NR, true).then(() => { throw new Error('application error'); });
  const good = client.readCurrentPreset();
  await assert.rejects(run(bad), /application error/);
  assert.equal(await run(good), 0);
  await run(failing);
  clean(rig);
});

// --- rule 2: ask a read once more ---------------------------------------------------------------------------------

test('rule 2: a long answer that lost its first two frames is asked for once more', async () => {
  for (const [read, opcode] of [[(c) => c.readStored(3), '12 4F'], [(c) => c.readNames(), '12 40']]) {
    const rig = createRig();
    const { client, pedal, run, sent } = rig;
    const errors = [];
    client.on('framingError', (e) => errors.push(e.code));
    pedal.faults.dropStartOfNextLongAnswer();
    await run(read(client));
    assert.deepEqual(opcodes(sent), [opcode, opcode]);
    assert.deepEqual(errors, ['missing-start']);
    assert.equal(client.stats.retriedReads, 1);
    assert.deepEqual(pedal.faultLog, ['lost start']);
    assert.equal(client.state, 'ready');
    clean(rig);
  }
});

test('rule 2: the second request waits for the rest of the broken answer and does not run into it', async () => {
  const rig = createRig();
  const { client, pedal, run, clock } = rig;
  pedal.faults.dropStartOfNextLongAnswer();
  const { live } = await run(client.readLive());
  assert.deepEqual(live, pedal.live);
  assert.ok(clock.time >= 26 + 500, 'asked again after the last frame of the broken answer and a pause');
  assert.ok(clock.time < 1000, 'without waiting for the full time limit');
  clean(rig);
});

test('rule 2: a frame with a wrong CRC, a repeated frame and a frame of another count each make the read ask again', async () => {
  const damage = {
    crc: (bytes) => { const bad = Uint8Array.from(bytes); bad[9] ^= 1; return [bad]; },
    repeated: (bytes) => [bytes, bytes],
    dropped: () => [],
    count: (bytes) => { const f = decodeFrame(bytes); return [encodeFrame({ count: f.count + 1, index: f.index, data: f.data })]; },
  };
  for (const [name, change] of Object.entries(damage)) {
    const rig = createRig();
    const { client, pedal, run, sent } = rig;
    let seen = 0;
    pedal.connect((bytes) => {
      const frame = decodeFrame(bytes);
      const list = frame.count === 26 && frame.index === 7 && seen++ === 0 ? change(bytes) : [bytes];
      for (const b of list) client.receive(b);
    });
    const answer = await run(client.readLive());
    assert.deepEqual(answer.live, pedal.live, name);
    assert.deepEqual(opcodes(sent), ['12 43', '12 41', '12 41', '12 43'], name);
    assert.equal(client.stats.retriedReads, 1, name);
    assert.ok(client.stats.framingErrors >= 1, name);
    clean(rig);
  }
});

test('rule 4: a read without an answer is asked twice, then the client stops and says so', async () => {
  const rig = createRig();
  const { client, pedal, run, sent, clock } = rig;
  const stopped = [];
  client.on('stopped', (info) => stopped.push(info));
  pedal.faults.goSilent();
  await assert.rejects(run(client.readSettings()), PedalSilentError);
  assert.deepEqual(log(sent), ['12 10', '12 10']);
  assert.equal(clock.time, 1000 + 500 + 1000);
  assert.equal(client.state, 'stopped');
  assert.match(client.stopReason, /12 10/);
  assert.equal(stopped.length, 1);
  clean(rig);
});

test('rule 4: a stopped client sends nothing more, whatever is called', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  pedal.faults.goSilent();
  const queued = [client.readSettings(), client.readNames(), client.setModule(0, true), client.setDrumPlaying(true)];
  await assert.rejects(run(queued[0]), PedalSilentError);
  for (const call of queued.slice(1)) await assert.rejects(run(call), ClientStoppedError);
  const before = sent.length;
  const later = [
    client.readLive(), client.readStored(1), client.selectPreset(1), client.setParameter(0, 0, 1), client.setTempo(100), client.setChain([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
    client.writeSetting('eco', 0, OK), client.savePreset(0, 'Name', OK), client.renamePreset(0, 'Name', OK), client.controlSelectPreset(3), client.tapTempo(),
    client.setTuner(true), client.controlMasterVolume(10), client.setSynced(M.DLY, 1, { sync: true }),
  ];
  for (const call of later) await assert.rejects(run(call), ClientStoppedError);
  pedal.hand.selectPreset(5); // nothing can trigger a read either (the pedal is silent anyway)
  client.receive(encodeMessage(report.presetSelected(5))[0]);
  await rig.clock.drain();
  assert.equal(sent.length, before);
  assert.equal(before, 2);
  clean(rig);
});

test('after the cause is dealt with, resume() lets the client work again', async () => {
  const rig = createRig();
  const { client, pedal, run } = rig;
  pedal.faults.goSilent();
  await assert.rejects(run(client.readCurrentPreset()), PedalSilentError);
  pedal.faults.wake();
  await assert.rejects(run(client.readCurrentPreset()), ClientStoppedError);
  client.resume();
  assert.equal(client.state, 'ready');
  assert.equal(await run(client.readCurrentPreset()), 0);
});

// --- rule 3: a missing acknowledgement ------------------------------------------------------------------------------

test('rule 3: after a missing acknowledgement the write is not repeated; 12 43 is sent and the held acknowledgement arrives with its answer', async () => {
  for (const heldAckPosition of ['before', 'after']) {
    const rig = createRig({ pedal: { heldAckPosition } });
    const { client, pedal, run, sent, clock } = rig;
    pedal.faults.holdNextAck();
    const live = await run(client.setTempo(100));
    assert.equal(live.bpm, 100);
    assert.deepEqual(log(sent), ['11 42 02 20 01 00 64 00', '12 43', ...LIVE_READ], heldAckPosition);
    assert.equal(client.stats.lateAcks, 1);
    assert.ok(clock.time >= 1000);
    assert.equal(client.state, 'ready');
    assert.deepEqual(pedal.faultLog, ['held acknowledgement']);
    clean(rig);
  }
});

test('rule 3: the same for a persistent write and for a write with reports before the acknowledgement', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  pedal.faults.holdNextAck(2);
  await run(client.writeSetting('brightness', 2, OK));
  assert.deepEqual(log(sent), ['11 11 03 02 00 00 02 00 00 00', '12 43', '12 10']);
  const from = sent.length;
  const { index } = await run(client.selectPreset(20));
  assert.equal(index, 20);
  assert.deepEqual(log(sent, from), ['11 43 14 00 00 00', '12 43', ...LIVE_READ]);
  assert.equal(client.stats.lateAcks, 2);
  clean(rig);
});

test('rule 4: no acknowledgement and no answer to 12 43, asked twice: the client stops after exactly three messages', async () => {
  const rig = createRig();
  const { client, pedal, run, sent, clock } = rig;
  await run(client.readLive());
  const from = sent.length;
  pedal.faults.goSilent();
  await assert.rejects(run(client.setModule(M.DRV, false)), PedalSilentError);
  // the 12 43 check is a read like any other: asked once more (rule 2), then the client stops
  assert.deepEqual(log(sent, from), ['11 49 02 00 00 00 00 00 00 00', '12 43', '12 43']);
  assert.equal(client.state, 'stopped');
  await clock.advance(10000);
  assert.equal(sent.length, from + 3, 'never keeps sending into silence');
  clean(rig);
});

test('a write that gets no acknowledgement although the pedal answers is reported as such, and the client stays usable', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  pedal.connect((bytes) => {
    if (hexBytes(decodeFrame(bytes).data) !== '14 08 00') client.receive(bytes); // the acknowledgement gets lost
  });
  await assert.rejects(run(client.setPresetVolume(10)), NotAcknowledgedError);
  assert.deepEqual(log(sent), ['11 42 01 20 01 00 0A', '12 43']);
  assert.equal(client.state, 'ready');
  assert.equal((await run(client.readLive())).live.volume, 10, 'a read-back shows that it was applied');
  clean(rig);
});

test('14 08 01 is never taken as the acknowledgement of a write', async () => {
  const rig = createRig();
  const { client, pedal, run, sent, clock } = rig;
  const strays = [];
  client.on('stray', (s) => strays.push(s.status));
  pedal.faults.holdNextAck();
  const promise = client.setPresetVolume(10, { readBack: false });
  await clock.advance(5);
  client.receive(wire('14 08 01'));
  await run(promise);
  assert.deepEqual(strays, [1]);
  assert.deepEqual(log(sent), ['11 42 01 20 01 00 0A', '12 43']);
  assert.equal(client.stats.lateAcks, 1);
});

// From a review of the code (not seen on the pedal): an acknowledgement says nothing about which write it answers.
test('a late acknowledgement of an earlier write does not complete the write now waiting', async () => {
  const rig = createRig();
  const { client, pedal, run, sent, clock } = rig;
  await run(client.readLive());
  const volume = client.shadow.live.volume;
  let dropAcks = true;
  pedal.connect((bytes) => {
    if (dropAcks && hexBytes(decodeFrame(bytes).data) === '14 08 00') return; // write A's acknowledgement is held up
    client.receive(bytes);
  });
  await assert.rejects(run(client.setPresetVolume(10, { readBack: false })), NotAcknowledgedError);
  // write B never reaches the pedal; while it waits, A's acknowledgement arrives after all
  const send = pedal.send.bind(pedal);
  pedal.send = (bytes) => { if (!(bytes[0] === 0xf0 && hexBytes(decodeFrame(bytes).data).startsWith('11 42'))) send(bytes); };
  dropAcks = false;
  const late = [];
  client.on('lateAnswer', (a) => late.push(a.kind));
  const shadow = [];
  client.on('presetVolume', () => shadow.push('report'));
  const mark = sent.length;
  const b = client.setPresetVolume(20, { readBack: false });
  await clock.advance(5);
  client.receive(wire('14 08 00'));
  await assert.rejects(run(b), NotAcknowledgedError, 'B was never applied and must not count as done');
  assert.deepEqual(late, ['ack']);
  assert.notEqual(client.shadow.live.volume, 20);
  assert.equal(pedal.live.volume, 10, 'A was applied, B not');
  assert.deepEqual(opcodes(sent, mark), ['11 42', '12 43']);
  // B's ack was taken for A's, so nothing more is owed: the next write is acknowledged normally
  pedal.send = send;
  await run(client.setPresetVolume(volume, { readBack: false }));
  assert.equal(client.stats.lateAnswers, 1);
  assert.deepEqual(shadow, []);
});

test('the 12 43 check after a missing acknowledgement is asked once more when its answer is lost, and does not stop the client', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  let answers = 0;
  pedal.connect((bytes) => {
    const text = hexBytes(decodeFrame(bytes).data);
    if (text === '14 08 00') return; // the acknowledgement is lost
    if (text.startsWith('12 43') && answers++ === 0) return; // and so is the first answer to the check
    client.receive(bytes);
  });
  await assert.rejects(run(client.setPresetVolume(10, { readBack: false })), NotAcknowledgedError);
  assert.deepEqual(log(sent), ['11 42 01 20 01 00 0A', '12 43', '12 43']);
  assert.equal(client.state, 'ready');
  assert.equal(client.stats.retriedReads, 1);
  // an answer to the check that does not fit: the pedal answers, so the write is unconfirmed, and nothing stops
  pedal.connect((bytes) => {
    const text = hexBytes(decodeFrame(bytes).data);
    if (text === '14 08 00') return;
    client.receive(text.startsWith('12 43') ? wire('12 43 00') : bytes);
  });
  await assert.rejects(run(client.setPresetVolume(11, { readBack: false })), (e) => e instanceof NotAcknowledgedError && /does not fit/.test(e.message));
  assert.equal(client.state, 'ready');
});

test('a framing error from other traffic does not turn the client’s own late answers into somebody else’s', async () => {
  // a read: its answer comes 1.5 s late, and a damaged frame of something else arrives while the client waits
  const rig = createRig();
  const { client, pedal, run, clock } = rig;
  const late = [];
  const reports = [];
  const strays = [];
  client.on('lateAnswer', (a) => late.push(a.kind));
  client.on('report', (r) => { if (r.type !== 'dirty') reports.push(r.type); }); // 12 45 01 is the pedal's own report
  client.on('stray', (s) => strays.push(s.status));
  const damaged = () => { const bad = Uint8Array.from(wire('12 45 01')); bad[9] ^= 1; client.receive(bad); };
  pedal.faults.when(0x1243, 'delay', 1, 1500);
  const read = client.readCurrentPreset();
  await clock.advance(10);
  damaged();
  assert.equal(await run(read), 0);
  await clock.drain();
  assert.equal(client.stats.framingErrors, 1);
  assert.deepEqual([late, reports, strays], [['read'], [], []]);

  // a write: its acknowledgement comes after the 12 43 check gave up on it
  let held = null;
  pedal.connect((bytes) => {
    if (held === null && hexBytes(decodeFrame(bytes).data) === '14 08 00') { held = bytes; return; }
    client.receive(bytes);
  });
  const write = client.setPresetVolume(10, { readBack: false });
  await clock.advance(10);
  damaged();
  await assert.rejects(run(write), NotAcknowledgedError);
  client.receive(held);
  assert.deepEqual([late, reports, strays], [['read', 'ack'], [], []], 'the own late acknowledgement, not another program writing');
});

// --- the stray message after port open -------------------------------------------------------------------------------

test('the stray 14 08 01 after the port is opened is ignored: idle, during a read and during a multi-frame answer', async () => {
  const rig = createRig();
  const { client, pedal, run, clock } = rig;
  const strays = [];
  client.on('stray', (s) => strays.push(s));
  pedal.open();
  await clock.advance(400);
  assert.deepEqual(strays, [{ status: 1 }]);
  assert.equal(client.state, 'ready');
  pedal.open();
  await clock.advance(295);
  const names = client.readNames(); // its 106 frames are under way when the stray message is due
  assert.deepEqual(await run(names), pedal.presets.map((p) => p.name));
  await clock.drain(); // the pedal sends whole messages one after the other: the stray one follows the answer
  assert.equal(strays.length, 2);
  assert.equal(client.stats.retriedReads, 0);
  assert.equal(client.stats.strays, 2);
  clean(rig);
});

test('an acknowledgement nobody waits for is reported as stray and changes nothing', async () => {
  const { client, run } = createRig();
  const strays = [];
  client.on('stray', (s) => strays.push(s.status));
  client.receive(wire('14 08 00'));
  client.receive(wire('14 08 05'));
  assert.deepEqual(strays, [0, 5]);
  assert.equal(await run(client.readCurrentPreset()), 0);
});

// --- receiving ----------------------------------------------------------------------------------------------------

test('receive() takes whole messages, several at once, or single bytes', async () => {
  for (const mode of ['bytes', 'joined']) {
    const rig = createRig();
    const { client, pedal, run, clock } = rig;
    let buffer = [];
    pedal.connect((bytes) => {
      if (mode === 'bytes') for (const b of bytes) client.receive([b]);
      else buffer.push(...bytes);
    });
    if (mode === 'joined') clock.setTimeout(function flush() { if (buffer.length) client.receive(buffer.splice(0)); clock.setTimeout(flush, 7); }, 7);
    const call = client.readLive();
    if (mode === 'joined') { await clock.advance(200); }
    assert.deepEqual((await (mode === 'joined' ? call : run(call))).live, pedal.live, mode);
  }
});

test('other MIDI traffic and bytes that are no frame do not disturb the client', async () => {
  const rig = createRig();
  const { client, pedal, run } = rig;
  const errors = [];
  client.on('framingError', (e) => errors.push(e.code));
  client.receive([0xf8, 0xb0, 7, 100, 0x90, 60, 100, 0xfe]);
  client.receive([0xf0, 0x7e, 0x00, 0x06, 0x02, 0xf7]);
  client.receive([0xf0, 0x0f, 0x0f, 0x0f, 0x0f, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0xf7]);
  assert.equal(errors.length, 2);
  assert.deepEqual((await run(client.readLive())).live, pedal.live);
});

test('an answer that does not fit the specification is refused with a ProtocolError, without a retry and without stopping', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  const seen = [];
  client.on('protocolError', (error) => seen.push(error.message));
  pedal.settings.set(0x0203, [1, 2]); // a record of another size than this pedal's
  await assert.rejects(run(client.readSettings()), (e) => e instanceof ProtocolError && /tag 0203 has 2 bytes/.test(e.message));
  assert.deepEqual(log(sent), ['12 10']);
  assert.equal(client.state, 'ready');
  assert.equal(seen.length, 1);
  // an unknown tag, as a newer firmware might send
  pedal.settings.set(0x0203, [1]);
  pedal.connect((bytes) => client.receive(bytes));
  client.receive(encodeMessage(encodeSettings([{ tag: 0x0777, bytes: [1] }]))[0]);
  assert.match(seen[1], /unknown tag 0777/);
  assert.equal(await run(client.readCurrentPreset()), 0);
});

test('an unknown message from the pedal is reported and otherwise ignored', async () => {
  const { client, run } = createRig();
  const seen = [];
  client.on('protocolError', (error, bytes) => seen.push([error.message, hexBytes(bytes)]));
  client.receive(wire('12 46 01 02'));
  client.receive(wire('11 30 05 00'));
  assert.equal(seen.length, 2);
  assert.match(seen[0][0], /unknown opcode 12 46/);
  assert.equal(await run(client.readCurrentPreset()), 0);
});

test('a listener that throws does not break the conversation', async () => {
  const { client, pedal, run, clock } = createRig();
  const errors = [];
  client.on('report', () => { throw new Error('listener bug'); });
  client.on('listenerError', (e) => errors.push(e.message));
  pedal.hand.setModule(0, false);
  await clock.drain();
  assert.deepEqual(errors, ['listener bug', 'listener bug']);
  assert.equal(await run(client.readCurrentPreset()), 0);
  const off = client.on('shadow', () => assert.fail('removed'));
  off();
  await run(client.readLive());
});

test('a transport that throws makes the call fail and leaves the client ready', async () => {
  let broken = true;
  const rig = createRig();
  const { pedal, clock } = rig;
  const client = new SmartBoxClient({ send: (bytes) => { if (broken) throw new Error('port closed'); pedal.send(bytes); }, timers: clock });
  pedal.connect((bytes) => client.receive(bytes));
  await assert.rejects(clock.settle(client.readCurrentPreset()), /port closed/);
  await assert.rejects(clock.settle(client.setTempo(100)), /port closed/);
  await assert.rejects(clock.settle(client.setTuner(true)), /port closed/);
  assert.equal(client.shadow.tunerOpen, null);
  assert.equal(client.state, 'ready');
  broken = false;
  assert.equal(await clock.settle(client.readCurrentPreset()), 0);
});

// --- live writes and read-back --------------------------------------------------------------------------------------

test('every live write is followed by a read of the live buffer that shows the change', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  const step = async (call, message, check) => {
    const from = sent.length;
    const live = await run(call());
    assert.deepEqual(log(sent, from), [message, ...LIVE_READ], message);
    assert.deepEqual(live, pedal.live);
    assert.deepEqual(client.shadow.live, pedal.live);
    check(live);
  };
  await step(() => client.setModule(M.NR, false), '11 49 00 00 00 00 00 00 00 00', (l) => assert.equal(l.enabledMask & 1, 0));
  await step(() => client.setModule(M.NR, true), '11 49 00 00 00 00 01 00 00 00', (l) => assert.equal(l.enabledMask & 1, 1));
  await step(() => client.setAmpMode(true), '11 49 09 00 00 00 01 00 00 00', (l) => assert.equal(l.enabledMask & 0x200, 0x200));
  await step(() => client.setAmpMode(false), '11 49 09 00 00 00 00 00 00 00', (l) => assert.equal(l.enabledMask & 0x200, 0));
  await step(() => client.setEffect(M.FX1, 0x202), '11 47 01 00 00 00 01 00 00 00 02 02 00 00', (l) => assert.deepEqual(l.values[M.FX1].slice(0, 2), [40, 50]));
  await step(() => client.setChain([0, 6, 1, 2, 3, 4, 5, 7, 8, 9]), '11 44 00 06 01 02 03 04 05 07 08 09', (l) => assert.deepEqual(l.chain, [0, 6, 1, 2, 3, 4, 5, 7, 8, 9]));
  await step(() => client.setPresetVolume(33), '11 42 01 20 01 00 21', (l) => assert.equal(l.volume, 33));
  await step(() => client.setTempo(260), '11 42 02 20 01 00 04 01', (l) => assert.equal(l.bpm, 260));
  await step(() => client.assignFootswitch(1, M.NR, true), '11 4D 01 00 01', (l) => assert.equal(l.footswitchMasks[1] & 1, 1));
  await step(() => client.assignFootswitch(1, M.NR, false), '11 4D 01 00 00', (l) => assert.equal(l.footswitchMasks[1] & 1, 0));
  assert.equal(client.shadow.dirty, true);
  clean(rig);
});

test('selectPreset reads which preset is current and its live buffer; selecting the current one drops the changes', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  const first = await run(client.selectPreset(84));
  assert.equal(first.index, 84);
  assert.deepEqual(first.live, pedal.live);
  assert.deepEqual(log(sent), ['11 43 54 00 00 00', ...LIVE_READ]);
  await run(client.setPresetVolume(1));
  assert.equal(client.shadow.dirty, true);
  const again = await run(client.selectPreset(84));
  assert.deepEqual(again.live, first.live);
  assert.equal(client.shadow.dirty, false);
  assert.equal(client.shadow.currentPreset, 84);
  clean(rig);
});

test('setParameter reads the value back and says when the pedal clamped it', async () => {
  const rig = createRig();
  const { client, run, sent } = rig;
  await run(client.readLive());
  const from = sent.length;
  const result = await run(client.setParameter(M.NR, 0, 64));
  assert.deepEqual([result.requested, result.applied, result.clamped], [64, 64, false]);
  assert.deepEqual(log(sent, from), ['11 48 00 00 00 00 00 00 00 00 00 00 80 42', ...LIVE_READ]);
  const fraction = await run(client.setParameter(M.FX2, 1, 0.9));
  assert.deepEqual([fraction.applied, fraction.clamped], [Math.fround(0.9), false]);
  clean(rig);
  // the pedal clamps what is outside its own range: a client whose catalogue is wider than the pedal's sees it
  const wide = structuredClone(rig.pedal.catalog.catalog);
  wide.modules[M.NR].effects[0].params[0].max = 300;
  const other = createRig({ client: { catalog: wide } });
  const high = await other.run(other.client.setParameter(M.NR, 0, 250));
  assert.deepEqual([high.requested, high.applied, high.clamped], [250, 100, true]);
  assert.equal(other.client.shadow.live.values[M.NR][0], 100);
  clean(other);
});

test('setParameter checks the catalogue first: the range, and that the current effect has the parameter', async () => {
  const rig = createRig();
  const { client, run, sent } = rig;
  await assert.rejects(run(client.setParameter(M.NR, 0, 101)), /outside 0 to 100; nothing was sent, because the pedal would clamp it/);
  await assert.rejects(run(client.setParameter(M.NR, 0, -1)), RangeError);
  assert.throws(() => client.setParameter(M.NR, 0, NaN), RangeError);
  await assert.rejects(run(client.setParameter(M.NR, 2, 10)), /has no parameter 2 in the catalogue; nothing was sent, because the pedal would overwrite parameter 0/);
  await assert.rejects(run(client.setParameter(M.IR, 0, -13)), RangeError);
  assert.throws(() => client.setParameter(M.NR, 9, 1), RangeError);
  assert.throws(() => client.setParameter(M.NR, 0, 10001), RangeError);
  assert.deepEqual(opcodes(sent), LIVE_READ, 'only the live buffer was read, to learn the current effects; nothing was written');
  clean(rig);
});

test('setParameter has no opt-in: a parameter the effect lacks and a value outside the range are refused whatever is passed', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  const before = JSON.stringify(pedal.live);
  for (const options of [{ untestedOnHardware: true }, { untestedOnHardware: true, readBack: false }, { force: true }]) {
    await assert.rejects(run(client.setParameter(M.NR, 2, 10, options)), /has no parameter 2/);
    await assert.rejects(run(client.setParameter(M.DLY, 7, 42, options)), /has no parameter 7/);
    await assert.rejects(run(client.setParameter(M.NR, 0, 250, options)), /outside 0 to 100/);
    await assert.rejects(run(client.setParameter(M.NR, 0, -5, options)), /outside 0 to 100/);
  }
  assert.ok(opcodes(sent).every((opcode) => opcode.startsWith('12')), 'reads only');
  assert.equal(JSON.stringify(pedal.live), before);
  // the check follows the effect the module has now, also after a change made on the pedal
  pedal.hand.selectEffect(M.NR, 0x102); // "Hush Two" has parameter 2
  await rig.clock.drain();
  assert.equal((await run(client.setParameter(M.NR, 2, 10))).applied, 10);
  pedal.hand.selectEffect(M.NR, 0x101);
  await rig.clock.drain();
  await assert.rejects(run(client.setParameter(M.NR, 2, 10)), /has no parameter 2/);
  assert.equal(pedal.live.values[M.NR][0], 20, 'parameter 0 was not overwritten');
  clean(rig);
});

test('without a catalogue, parameters are refused altogether and effects need the explicit opt-in', async () => {
  const rig = createRig({ catalog: false });
  const { client, run, sent } = rig;
  await assert.rejects(run(client.setParameter(0, 0, 5)), /setParameter needs a catalogue/);
  await assert.rejects(run(client.setParameter(0, 0, 5, { untestedOnHardware: true })), /setParameter needs a catalogue/);
  await assert.rejects(run(client.setEffect(1, 0x202)), /without a catalogue.*untestedOnHardware/);
  await assert.rejects(run(client.setSynced(7, 1, { sync: true })), /needs a catalogue/);
  assert.equal(sent.length, 0);
  assert.equal((await run(client.setEffect(1, 0x202, { untestedOnHardware: true }))).effects[1], 0x202);
  clean(rig);
});

test('setEffect refuses an effect number the catalogue does not list for that module, and notices one the pedal did not take', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  await assert.rejects(run(client.setEffect(M.FX1, 0x701)), /not in the catalogue for module 1; what the pedal does with a number it does not know is not established, pass \{ untestedOnHardware: true \}/);
  assert.equal(sent.length, 0);
  await assert.rejects(run(client.setEffect(M.FX1, 0x999, { untestedOnHardware: true })), VerifyError);
  assert.equal(pedal.live.effects[M.FX1], 0x201);
  assert.equal(client.state, 'ready');
  assert.deepEqual(pedal.dangerous, []);
});

test('readBack: false skips the read and applies the change to the shadow', async () => {
  const rig = createRig();
  const { client, run, sent } = rig;
  await run(client.readLive());
  const from = sent.length;
  assert.equal(await run(client.setPresetVolume(12, { readBack: false })), null);
  assert.equal(await run(client.setModule(M.NR, false, { readBack: false })), null);
  const result = await run(client.setParameter(M.NR, 0, 31, { readBack: false }));
  assert.deepEqual([result.applied, result.live], [null, null]);
  assert.deepEqual(opcodes(sent, from), ['11 42', '11 49', '11 48']);
  assert.deepEqual([client.shadow.live.volume, client.shadow.live.enabledMask & 1, client.shadow.live.values[M.NR][0]], [12, 0, 31]);
  assert.equal(client.shadow.dirty, true);
  assert.deepEqual((await run(client.readLive())).live, client.shadow.live);
  clean(rig);
});

// --- Sync ---------------------------------------------------------------------------------------------------------

test('Sync: the switch is written first, then the value, then the live buffer is read', async () => {
  const rig = createRig();
  const { client, run, sent } = rig;
  const on = await run(client.setSynced(M.DLY, 1, { sync: true, value: 7 }));
  assert.deepEqual([on.sync, on.applied], [true, 7]);
  assert.deepEqual(log(sent), [
    ...LIVE_READ, '11 48 07 00 00 00 03 00 00 00 00 00 80 3F', '11 48 07 00 00 00 01 00 00 00 00 00 E0 40', ...LIVE_READ,
  ]);
  assert.deepEqual(on.live.values[M.DLY].slice(0, 4), [20, 7, 30, 1]);
  const from = sent.length;
  const off = await run(client.setSynced(M.DLY, 1, { sync: false, value: 250 }));
  assert.deepEqual([off.sync, off.applied], [false, 250]);
  assert.deepEqual(opcodes(sent, from), [...LIVE_READ, '11 48', '11 48', ...LIVE_READ]);
  clean(rig);
});

test('Sync: without a value the slot comes up as division 4 when switched on and as the default when switched off', async () => {
  const rig = createRig();
  const { client, run } = rig;
  await run(client.setParameter(M.DLY, 1, 300));
  assert.equal((await run(client.setSynced(M.DLY, 1, { sync: true }))).applied, 4);
  assert.equal((await run(client.setSynced(M.DLY, 1, { sync: false }))).applied, 500);
  assert.equal((await run(client.setSynced(M.FX2, 1, { sync: true }))).applied, 4);
  clean(rig);
});

test('Sync: a switch that already has the state is not written, and the value stays', async () => {
  const rig = createRig();
  const { client, run, sent } = rig;
  await run(client.setSynced(M.DLY, 1, { sync: true, value: 7 }));
  let from = sent.length;
  const again = await run(client.setSynced(M.DLY, 1, { sync: true }));
  assert.deepEqual([again.sync, again.applied], [true, 7]);
  assert.deepEqual(opcodes(sent, from), LIVE_READ, 'nothing to write');
  from = sent.length;
  const value = await run(client.setSynced(M.DLY, 1, { sync: true, value: 9 }));
  assert.equal(value.applied, 9);
  assert.deepEqual(log(sent, from), [...LIVE_READ, '11 48 07 00 00 00 01 00 00 00 00 00 10 41', ...LIVE_READ], 'the value only, not the switch');
  await run(client.setSynced(M.DLY, 1, { sync: false, value: 300 }));
  assert.equal((await run(client.setSynced(M.DLY, 1, { sync: false }))).applied, 300);
  // written with setParameter, the switch is only acknowledged by the pedal: the read-back shows the kept value
  const same = await run(client.setParameter(M.DLY, 3, 0));
  assert.deepEqual([same.applied, same.live.values[M.DLY][1]], [0, 300]);
  clean(rig);
});

test('Sync: the range of the value depends on the switch, in setSynced and in setParameter', async () => {
  const rig = createRig();
  const { client, run } = rig;
  await assert.rejects(run(client.setSynced(M.DLY, 1, { sync: true, value: 11 })), /outside 0 to 10/);
  await assert.rejects(run(client.setSynced(M.DLY, 1, { sync: false, value: 5 })), /outside 20 to 1000/);
  await assert.rejects(run(client.setSynced(M.DLY, 0, { sync: true })), /has no Sync switch/);
  await assert.rejects(run(client.setSynced(M.DLY, 1, { sync: 1 })), TypeError);
  await run(client.setSynced(M.DLY, 1, { sync: true }));
  await assert.rejects(run(client.setParameter(M.DLY, 1, 300)), /outside 0 to 10 \(note divisions, Sync is on\)/);
  assert.equal((await run(client.setParameter(M.DLY, 1, 10))).applied, 10);
  await assert.rejects(run(client.setParameter(M.DLY, 1, 382, { untestedOnHardware: true })), /outside 0 to 10/);
  await assert.rejects(run(client.setParameter(M.DLY, 1, -1)), /outside 0 to 10/);
  await run(client.setSynced(M.DLY, 1, { sync: false }));
  await assert.rejects(run(client.setParameter(M.DLY, 1, 10)), /outside 20 to 1000/);
  clean(rig);
});

test('Sync: writing a switch with setParameter always reads the live buffer, even with readBack: false', async () => {
  const rig = createRig();
  const { client, run, sent } = rig;
  await run(client.readLive());
  const from = sent.length;
  const result = await run(client.setParameter(M.DLY, 3, 1, { readBack: false }));
  assert.deepEqual(opcodes(sent, from), ['11 48', ...LIVE_READ]);
  assert.equal(result.live.values[M.DLY][1], 4);
  assert.equal(client.shadow.live.values[M.DLY][1], 4);
  clean(rig);
});

test('the shadow takes a parameter only into a slot that exists: no other key is ever written', async () => {
  const rig = createRig();
  const { client, run } = rig;
  await run(client.readLive());
  const before = JSON.stringify(client.shadow.live);
  for (const [module, parameter] of [['__proto__', 0], [0, '__proto__'], ['constructor', 'prototype'], [10, 0], [0, 8], [-1, 0], [0.5, 0], ['0', 0]]) {
    client._onReport({ type: 'parameter', module, parameter, value: 1 }, { duringWrite: false });
  }
  assert.equal(JSON.stringify(client.shadow.live), before);
  assert.equal(Object.prototype[0], undefined);
  assert.equal(Array.prototype[0], undefined);
  client._onReport({ type: 'parameter', module: 9, parameter: 7, value: 3 }, { duringWrite: false });
  assert.equal(client.shadow.live.values[9][7], 3);
});

// --- reports from the pedal ---------------------------------------------------------------------------------------

test('edits made on the pedal arrive as events and keep the shadow current', async () => {
  const rig = createRig();
  const { client, pedal, run, clock, sent } = rig;
  await run(client.readLive());
  const events = [];
  client.on('report', (r, context) => { assert.equal(context.duringWrite, false); events.push(r.type); });
  const typed = [];
  for (const type of ['parameter', 'module', 'moduleMask', 'chain', 'footswitch', 'tempo', 'presetVolume', 'dirty']) client.on(type, (r) => typed.push(r));
  const from = sent.length;
  pedal.hand.setParameter(M.AMP, 0, 81);
  pedal.hand.setModule(M.FX1, true);
  pedal.hand.pressFootswitch(0);
  pedal.hand.setChain([1, 0, 2, 3, 4, 5, 6, 7, 8, 9]);
  pedal.hand.assignFootswitch(1, M.EQ, true);
  pedal.hand.setTempo(77);
  pedal.hand.setPresetVolume(12);
  await clock.drain();
  assert.deepEqual(events, ['parameter', 'dirty', 'module', 'moduleMask', 'chain', 'footswitch', 'tempo', 'presetVolume']);
  assert.deepEqual(typed[0], { type: 'parameter', module: M.AMP, parameter: 0, value: 81 });
  assert.equal(typed.length, 8);
  assert.deepEqual(client.shadow.live, pedal.live);
  assert.equal(client.shadow.dirty, true);
  assert.equal(sent.length, from, 'these reports carry the value: nothing has to be read');
  clean(rig);
});

test('after an effect change on the pedal the client reads the live buffer, because the report carries no values', async () => {
  const rig = createRig();
  const { client, pedal, run, clock, sent } = rig;
  await run(client.readLive());
  const from = sent.length;
  pedal.hand.selectEffect(M.RVB, 0x902);
  await clock.advance(3);
  assert.equal(client.shadow.liveStale, true);
  await clock.drain();
  assert.deepEqual(opcodes(sent, from), LIVE_READ);
  assert.equal(client.shadow.liveStale, false);
  assert.deepEqual(client.shadow.live, pedal.live);
  assert.deepEqual(client.shadow.live.values[M.RVB].slice(0, 7), [35, 0, 80, 0, 30, 0, 20]);
  clean(rig);
});

test('after a preset change on the pedal, by hand or by control change, the client follows', async () => {
  const rig = createRig();
  const { client, pedal, run, clock, sent } = rig;
  await run(client.readLive());
  const selected = [];
  client.on('presetSelected', (r) => selected.push(r.index));
  let from = sent.length;
  pedal.hand.selectPreset(66);
  await clock.drain();
  assert.deepEqual(selected, [66]);
  assert.deepEqual(opcodes(sent, from), LIVE_READ, 'one read for the pair 12 1B and 12 43');
  assert.equal(client.shadow.currentPreset, 66);
  assert.deepEqual(client.shadow.live, pedal.live);
  from = sent.length;
  await run(client.controlSelectPreset(12));
  await clock.drain();
  assert.deepEqual(log(sent, from), ['CC 1 13', ...LIVE_READ]);
  assert.equal(client.shadow.currentPreset, 12);
  for (const [call, expected] of [[() => client.controlPresetStep(1), 13], [() => client.controlPresetStep(-1), 12], [() => client.controlBankStep(1), 22], [() => client.controlBankStep(-1), 12]]) {
    await run(call());
    await clock.drain();
    assert.equal(client.shadow.currentPreset, expected);
    assert.equal(pedal.current, expected);
    assert.deepEqual(client.shadow.live, pedal.live);
  }
  assert.deepEqual(selected, [66, 12, 13, 12, 22, 12]);
  clean(rig);
});

test('a Sync switch turned on at the pedal makes the client read the live buffer', async () => {
  const rig = createRig();
  const { client, pedal, run, clock, sent } = rig;
  await run(client.readLive());
  const from = sent.length;
  pedal.hand.setParameter(M.DLY, 3, 1);
  await clock.drain();
  assert.deepEqual(opcodes(sent, from), LIVE_READ);
  assert.equal(client.shadow.live.values[M.DLY][1], 4);
  clean(rig);
});

test('reports that arrive while a call is under way are not lost: the read follows when the call is done', async () => {
  const rig = createRig();
  const { client, pedal, run, clock, sent } = rig;
  await run(client.readLive());
  const from = sent.length;
  const names = client.readNames();
  await clock.advance(20);
  pedal.hand.selectEffect(M.FX1, 0x203);
  await run(names);
  await clock.drain();
  assert.deepEqual(opcodes(sent, from), ['12 40', ...LIVE_READ]);
  assert.deepEqual(client.shadow.live, pedal.live);
  clean(rig);
});

test('a save or rename made elsewhere (12 1B 02) makes the client read the names again', async () => {
  const rig = createRig();
  const { client, pedal, run, clock, sent } = rig;
  await run(client.readNames());
  const from = sent.length;
  pedal.presets[4].name = 'Elsewhere';
  client.receive(encodeMessage(report.changed(2))[0]);
  await clock.drain();
  assert.deepEqual(opcodes(sent, from), ['12 40']);
  assert.equal(client.shadow.names[4], 'Elsewhere');
});

test('with follow: false the client reads nothing on its own and marks the live buffer as stale', async () => {
  const rig = createRig({ client: { follow: false } });
  const { client, pedal, run, clock, sent } = rig;
  await run(client.readLive());
  const from = sent.length;
  pedal.hand.selectEffect(M.FX1, 0x203);
  pedal.hand.selectPreset(3);
  await clock.drain();
  assert.equal(sent.length, from);
  assert.equal(client.shadow.liveStale, true);
  assert.equal(client.shadow.currentPreset, 3);
});

test('reports caused by the client\'s own write are marked and do not start a second read', async () => {
  const rig = createRig();
  const { client, run, sent } = rig;
  const seen = [];
  client.on('report', (r, context) => seen.push([r.type, context.duringWrite]));
  await run(client.setPresetVolume(3));
  await run(client.selectPreset(0));
  await rig.clock.drain();
  assert.deepEqual(seen, [['dirty', true], ['changed', true], ['dirty', true]]);
  assert.deepEqual(opcodes(sent), ['11 42', ...LIVE_READ, '11 43', ...LIVE_READ]);
});

test('a live buffer pushed by the pedal without a request is taken into the shadow', async () => {
  const { client, pedal } = createRig();
  const pushed = [];
  client.on('live', (r) => pushed.push(r.preset.volume));
  for (const bytes of encodeMessage(Uint8Array.from([0x12, 0x41, ...(await import('./sim/encode.js')).encodePresetBody(pedal.live)]))) client.receive(bytes);
  assert.deepEqual(pushed, [pedal.live.volume]);
  assert.deepEqual(client.shadow.live, pedal.live);
});

// --- persistent writes ------------------------------------------------------------------------------------------------

test('persistent writes without confirm: true send nothing at all', async () => {
  const rig = createRig();
  const { client, run, sent } = rig;
  for (const options of [undefined, {}, { confirm: false }, { confirm: 'true' }, { untestedOnHardware: true }]) {
    await assert.rejects(run(client.writeSetting('brightness', 1, options)), /confirm: true/);
    await assert.rejects(run(client.setFootswitchTarget(0, 3, options)), /confirm: true/);
    await assert.rejects(run(client.setExpressionTarget(1, options)), /confirm: true/);
    await assert.rejects(run(client.savePreset(0, 'Name', options)), /confirm: true/);
    await assert.rejects(run(client.renamePreset(0, 'Name', options)), /confirm: true/);
  }
  assert.equal(sent.length, 0);
  // and the lowest layer refuses the bytes too
  const saveWire = encodeFrame({ count: 1, index: 0, data: fromHex('11 4A 00 00 00 00 41 00 00 00 00 00 00 00 00 00 00 00 00') });
  assert.throws(() => client._send(saveWire), (e) => e instanceof GuardError && e.code === 'needs-confirm');
  assert.equal(sent.length, 0);
});

test('writeSetting writes, reads the settings back and checks; the pedal reports nothing', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  const reports = [];
  client.on('report', (r) => reports.push(r));
  const settings = await run(client.writeSetting('monitorLevel', -19, OK));
  assert.equal(settings.values.monitorLevel, -19);
  assert.equal(pedal.setting(0x0402), -19);
  assert.deepEqual(log(sent), ['11 11 02 04 00 00 ED FF FF FF', '12 10']);
  await run(client.writeSetting(0x0202, 36, OK));
  assert.equal(client.shadow.masterVolume, 36);
  assert.equal(client.shadow.settings.values.masterVolume, 36);
  assert.deepEqual(reports, []);
  await assert.rejects(run(client.writeSetting('brightness', 11, OK)), RangeError);
  await assert.rejects(run(client.writeSetting('firmware', 1, OK)), /no verified write/);
  clean(rig);
});

test('writeSetting notices when the pedal did not take the value', async () => {
  const rig = createRig();
  const { client, pedal, run } = rig;
  const original = pedal.settings.set.bind(pedal.settings);
  pedal.settings.set = (tag, bytes) => original(tag, tag === 0x0203 ? [3] : bytes);
  await assert.rejects(run(client.writeSetting('brightness', 7, OK)), (e) => e instanceof VerifyError && /written as 7, but reads 3/.test(e.message));
  assert.equal(client.state, 'ready');
});

test('EXP/FS targets: written only when the jack type matches, unless the untested case is opted into', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  // jack type 0: expression pedal
  assert.deepEqual((await run(client.setExpressionTarget(3, OK))).values.expression, [0, 3]);
  assert.deepEqual(log(sent), ['12 10', '11 17 01 03', '12 10']);
  let from = sent.length;
  await assert.rejects(run(client.setFootswitchTarget(0, 5, OK)), /verified only with the EXP\/FS jack type set to match \(1\); it is 0\. Untested on hardware/);
  await assert.rejects(run(client.setFootswitchTarget(2, 5, OK)), /Untested on hardware/);
  assert.deepEqual(log(sent, from), ['12 10', '12 10'], 'only reads');
  await run(client.writeSetting('jackType', 1, OK));
  assert.deepEqual((await run(client.setFootswitchTarget(0, 5, OK))).values.footswitchTargets, [5, 12, 13]);
  await assert.rejects(run(client.setFootswitchTarget(4, 5, OK)), /Untested on hardware/);
  await assert.rejects(run(client.setExpressionTarget(2, OK)), /Untested on hardware/);
  await run(client.writeSetting('jackType', 2, OK));
  assert.deepEqual((await run(client.setFootswitchTarget(2, 0, OK))).values.footswitchTargets, [5, 0, 13]);
  assert.deepEqual((await run(client.setFootswitchTarget(4, 17, OK))).values.footswitchTargets, [5, 0, 17]);
  from = sent.length;
  assert.deepEqual((await run(client.setExpressionTarget(7, { confirm: true, untestedOnHardware: true }))).values.expression, [0, 7]);
  assert.deepEqual(log(sent, from), ['12 10', '11 17 01 07', '12 10']);
  assert.deepEqual(pedal.setting(0x0408), [5, 0, 17]);
  clean(rig);
});

test('savePreset stores the live buffer in the current preset, waits, and checks the stored preset and the name directory', async () => {
  const rig = createRig();
  const { client, pedal, run, sent, clock } = rig;
  await run(client.selectPreset(49));
  await run(client.setPresetVolume(61));
  const factory = JSON.stringify(pedal.presets[99]);
  const from = sent.length;
  const started = clock.time;
  const result = await run(client.savePreset(49, 'Mine', OK));
  assert.deepEqual(log(sent, from), ['12 43', ...LIVE_READ, '11 4A 31 00 00 00 4D 69 6E 65 00 00 00 00 00 00 00 00 00', '12 4F 31 00 00 00', '12 40']);
  const acknowledged = pedal._answerUntil;
  const elapsed = clock.time - started;
  assert.ok(elapsed >= 150 && elapsed < 500, `the read-back follows 150 ms after the acknowledgement, not a second later (${elapsed} ms)`);
  assert.ok(acknowledged > started);
  assert.deepEqual([result.index, result.name, result.preset.volume, result.reads], [49, 'Mine', 61, 1]);
  assert.equal(pedal.presets[49].name, 'Mine');
  assert.equal(pedal.presets[49].preset.volume, 61);
  assert.equal(client.shadow.names[49], 'Mine');
  assert.equal(client.shadow.dirty, false);
  assert.equal(JSON.stringify(pedal.presets[99]), factory);
  clean(rig);
});

test('savePreset to a preset that is not current is untested on hardware and needs the opt-in', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  const before = JSON.stringify(pedal.presets);
  await assert.rejects(run(client.savePreset(7, 'Other', OK)), /verified only for the current preset \(0\), not for another one \(7\)\. Untested on hardware/);
  await assert.rejects(run(client.renamePreset(7, 'Other', OK)), /Untested on hardware/);
  assert.deepEqual(log(sent), ['12 43', '12 43'], 'only the check which preset is current');
  assert.equal(JSON.stringify(pedal.presets), before);
  await run(client.savePreset(7, 'Other', { confirm: true, untestedOnHardware: true }));
  assert.equal(pedal.presets[7].name, 'Other');
  await run(client.renamePreset(8, 'Renamed', { confirm: true, untestedOnHardware: true }));
  assert.equal(pedal.presets[8].name, 'Renamed');
  clean(rig);
});

test('savePreset and renamePreset refuse factory presets and invalid names before anything is sent', async () => {
  const rig = createRig();
  const { client, run, sent } = rig;
  for (const call of [
    () => client.savePreset(50, 'Name', OK), () => client.savePreset(99, 'Name', OK), () => client.renamePreset(50, 'Name', OK),
    () => client.savePreset(0, '', OK), () => client.savePreset(0, 'much too long', OK), () => client.renamePreset(0, 'a|b', OK),
  ]) await assert.rejects(run(call()), RangeError);
  assert.equal(sent.length, 0);
});

test('savePreset notices a stored preset that differs from the live buffer, after reading it twice', async () => {
  const rig = createRig({ pedal: { storeDelay: { save: 0 } } });
  const { client, pedal, run, sent } = rig;
  const send = pedal.send.bind(pedal);
  pedal.send = (bytes) => {
    send(bytes);
    if (bytes[0] === 0xf0 && decodeFrame(bytes).data[1] === 0x4a) pedal.presets[0].preset.volume = 1; // the store went wrong
  };
  await assert.rejects(run(client.savePreset(0, 'Broken', OK)), (e) => e instanceof VerifyError && /differs from the live buffer \(2 reads\)/.test(e.message));
  assert.equal(opcodes(sent).filter((op) => op === '12 4F').length, 2);
});

// The hardware acknowledges a save before it stores it: a stored read 53 ms after the acknowledgement still held
// the old preset, one at 81 ms the new one (docs/editor-hardware-test.md, restore run 2). The simulated pedal
// stores 80 ms after the acknowledgement by default.
test('the acknowledgement of a save comes before the store: 50 ms after it is too early, the default wait is not', async () => {
  // the timing before the hardware showed it: one read 50 ms after the acknowledgement finds the old preset
  const early = createRig({ client: { timeouts: { storeSettle: 50 } } });
  await early.run(early.client.setPresetVolume(61));
  const mark = early.sent.length;
  const result = await early.run(early.client.savePreset(0, 'Early', OK));
  assert.equal(result.reads, 2, 'the first read held the old preset');
  assert.deepEqual(opcodes(early.sent, mark).filter((op) => op === '12 4F'), ['12 4F', '12 4F']);
  clean(early);
  // the defaults: one read, and it already holds the save
  const rig = createRig();
  await rig.run(rig.client.setPresetVolume(61));
  assert.equal((await rig.run(rig.client.savePreset(0, 'Mine', OK))).reads, 1);
  clean(rig);
});

test('savePreset reads the stored preset once more when the first read does not show the save yet, and reports two reads', async () => {
  const rig = createRig({ pedal: { storeDelay: { save: 200 } } });
  const { client, pedal, run, sent, clock } = rig;
  await run(client.setPresetVolume(61));
  const mark = sent.length;
  const started = clock.time;
  const result = await run(client.savePreset(0, 'Slow', OK));
  assert.deepEqual(log(sent, mark).slice(-3), ['12 4F 00 00 00 00', '12 4F 00 00 00 00', '12 40']);
  assert.ok(clock.time - started >= 300, 'the second read follows 150 ms after the first');
  assert.deepEqual([result.reads, result.name, result.preset.volume, pedal.presets[0].name], [2, 'Slow', 61, 'Slow']);
  clean(rig);
});

test('savePreset fails when the second read still holds the old preset, and says it read twice', async () => {
  const rig = createRig({ pedal: { storeDelay: { save: 1000 } } });
  const { client, run, sent } = rig;
  await run(client.setPresetVolume(61));
  const mark = sent.length;
  await assert.rejects(run(client.savePreset(0, 'Late', OK)), (e) => e instanceof VerifyError && /stored name reads "Sim 01" \(2 reads\)/.test(e.message));
  assert.deepEqual(opcodes(sent, mark).filter((op) => op === '12 4F').length, 2, 'not more than two stored reads');
  assert.equal(opcodes(sent, mark).includes('11 4A'), true);
  assert.equal(opcodes(sent, mark).filter((op) => op === '11 4A').length, 1, 'the save is never repeated');
});

test('renamePreset renames the current preset and checks the name directory', async () => {
  const rig = createRig();
  const { client, pedal, run, sent, clock } = rig;
  const sound = JSON.stringify(pedal.presets[0].preset);
  const started = clock.time;
  const result = await run(client.renamePreset(0, 'New Name', OK));
  assert.deepEqual(log(sent), ['12 43', '11 4C 00 00 00 00 4E 65 77 20 4E 61 6D 65 00 00', '12 40']);
  assert.ok(clock.time - started >= 150 && clock.time - started < 500, 'no settle second before the read-back');
  assert.equal(result.names[0], 'New Name');
  assert.equal(result.reads, 1);
  assert.equal(pedal.presets[0].name, 'New Name');
  assert.equal(JSON.stringify(pedal.presets[0].preset), sound);
  clean(rig);
});

test('renamePreset reads the name directory once more when the new name is not there yet, and fails only after the second read', async () => {
  const slow = createRig({ pedal: { storeDelay: { rename: 200 } } });
  const result = await slow.run(slow.client.renamePreset(0, 'Slow', OK));
  assert.deepEqual(log(slow.sent), ['12 43', '11 4C 00 00 00 00 53 6C 6F 77 00 00 00 00 00 00', '12 40', '12 40']);
  assert.deepEqual([result.reads, result.names[0]], [2, 'Slow']);
  clean(slow);
  const never = createRig({ pedal: { storeDelay: { rename: 1000 } } });
  await assert.rejects(never.run(never.client.renamePreset(0, 'Never', OK)), (e) => e instanceof VerifyError && /name directory reads "Sim 01" \(2 reads\)/.test(e.message));
  assert.equal(opcodes(never.sent).filter((op) => op === '12 40').length, 2);
});

test('copyPreset keeps its 50 ms: a copy is stored when it is acknowledged', async () => {
  const rig = createRig();
  const { client, pedal, run, sent, clock } = rig;
  const mark = sent.length;
  const started = clock.time;
  let readAt = null;
  const send = pedal.send.bind(pedal);
  pedal.send = (bytes) => {
    if (readAt === null && bytes[0] === 0xf0 && hexBytes(decodeFrame(bytes).data).startsWith('12 4F')) readAt = clock.time;
    send(bytes);
  };
  await run(client.copyPreset(49, 50, OK));
  assert.ok(readAt - started >= 50 && readAt - started < 150, `the first stored read follows about 50 ms after the copy (${readAt - started} ms)`);
  assert.equal(opcodes(sent, mark).filter((op) => op === '12 4F').length, 2, 'source and destination, no extra read');
  clean(rig);
});

test('copyPreset copies a stored preset onto a user preset, waits for the acknowledgement, checks the stored preset and reads the names again', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  await run(client.selectPreset(83));
  await run(client.readNames());
  const live = JSON.stringify(client.shadow.live);
  const names = [];
  client.on('changed', () => assert.fail('the pedal sends no 12 1B 02 for a copy'));
  client.on('shadow', (shadow) => names.push(shadow.names?.[49]));
  const mark = sent.length;
  const result = await run(client.copyPreset(49, 50, OK));
  // the write, then only reads: both stored presets, the names (the pedal does not say they changed), which preset is current
  assert.deepEqual(log(sent, mark), ['11 4B 31 00 32 00', '12 4F 32 00 00 00', '12 4F 31 00 00 00', '12 40', '12 43']);
  assert.deepEqual([result.destination, result.source, result.name, result.destinationIsCurrent, result.live, result.liveEqualsStored], [49, 50, 'Sim 01', false, null, null]);
  assert.equal(result.names[49], 'Sim 01');
  assert.equal(client.shadow.names[49], 'Sim 01');
  assert.equal(names.at(-1), 'Sim 01');
  assert.deepEqual(pedal.presets[49], pedal.presets[50]);
  // nothing about the live sound changed, on the pedal or in the shadow
  assert.deepEqual([client.shadow.currentPreset, client.shadow.dirty, JSON.stringify(client.shadow.live), pedal.current], [83, false, live, 83]);
  // a user preset as source
  assert.equal((await run(client.copyPreset(0, 49, OK))).name, 'Sim 01');
  clean(rig);
});

test('copyPreset onto the current preset says so, reads the live buffer instead of assuming, and selects nothing', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  await run(client.selectPreset(3));
  await run(client.setPresetVolume(11)); // an unsaved change
  const live = JSON.stringify(client.shadow.live);
  const mark = sent.length;
  const result = await run(client.copyPreset(3, 60, OK));
  assert.deepEqual(log(sent, mark), ['11 4B 03 00 3C 00', '12 4F 3C 00 00 00', '12 4F 03 00 00 00', '12 40', '12 43', ...LIVE_READ]);
  assert.equal(opcodes(sent, mark).includes('11 43'), false);
  assert.deepEqual([result.destinationIsCurrent, result.liveEqualsStored, JSON.stringify(result.live)], [true, false, live]);
  // the pedal still plays the old sound with its unsaved change, and the shadow says the same
  assert.deepEqual([pedal.live.volume, client.shadow.live.volume, client.shadow.dirty, client.shadow.currentPreset], [11, 11, true, 3]);
  assert.equal(pedal.presets[3].name, 'Sim 11');
  // selecting the preset again is the application's step; then the live buffer is the copy
  const selected = await run(client.selectPreset(3));
  assert.equal(selected.live.volume, pedal.presets[60].preset.volume);
  clean(rig);
});

test('copyPreset sends nothing without confirm: true, onto a factory preset, onto itself or with a source that does not exist', async () => {
  const rig = createRig();
  const { client, pedal, sent } = rig;
  const before = JSON.stringify(pedal.presets);
  for (const options of [undefined, {}, { confirm: false }, { confirm: 1 }, { confirm: 'true' }]) await assert.rejects(client.copyPreset(49, 50, options), /confirm: true/);
  for (const [destination, source] of [[50, 0], [99, 0], [-1, 0], [0, 100], [0, -1], [7, 7], [1.5, 2]]) {
    await assert.rejects(client.copyPreset(destination, source, OK), RangeError, `${destination} <- ${source}`);
  }
  // and the send path itself refuses the finished bytes without the confirmation
  assert.throws(() => client._send(wire('11 4B 31 00 32 00')), GuardError);
  assert.throws(() => client._send(wire('11 4B 32 00 00 00'), OK), GuardError);
  assert.deepEqual(sent, []);
  assert.equal(JSON.stringify(pedal.presets), before);
  clean(rig);
});

test('copyPreset notices a destination that does not hold the source afterwards, and a pedal that does not acknowledge', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  // a pedal that acknowledges and stores nothing: the simulated pedal does that for a factory destination, so
  // make it believe the destination is one by restoring the record under the client's read
  const original = JSON.parse(JSON.stringify(pedal.presets[5]));
  const send = pedal.send.bind(pedal);
  pedal.send = (bytes) => {
    send(bytes);
    if (bytes[0] === 0xf0 && hexBytes(decodeFrame(bytes).data).startsWith('11 4B')) pedal.presets[5] = JSON.parse(JSON.stringify(original));
  };
  await assert.rejects(run(client.copyPreset(5, 70, OK)), VerifyError);
  pedal.send = send;
  // no acknowledgement: the copy is not repeated (rule 3); the held acknowledgement arrives with the 12 43 answer
  pedal.faults.holdNextAck();
  const mark = sent.length;
  const result = await run(client.copyPreset(5, 70, OK));
  assert.equal(log(sent, mark).filter((text) => text.startsWith('11 4B')).length, 1);
  assert.deepEqual(opcodes(sent, mark).slice(0, 2), ['11 4B', '12 43']);
  assert.equal(result.name, pedal.presets[70].name);
  assert.equal(client.stats.lateAcks, 1);
  clean(rig);
});

// --- control changes and the shadow -----------------------------------------------------------------------------------

test('what the pedal never reports is kept in the shadow: drums, tuner, looper screen, master volume', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  assert.deepEqual(client.shadow.drums, { editorOpen: null, playing: null, rhythm: null, volume: null });
  assert.deepEqual([client.shadow.tunerOpen, client.shadow.looperOpen, client.shadow.masterVolume], [null, null, null]);
  await run(client.setDrumEditor(true));
  await run(client.setDrumRhythm(7));
  await run(client.setDrumVolume(36));
  await run(client.setDrumPlaying(true));
  await run(client.setTuner(true));
  await run(client.setLooperScreen(true));
  await run(client.controlMasterVolume(36));
  assert.deepEqual(log(sent), ['CC 92 127', 'CC 94 7', 'CC 95 36', 'CC 93 127', 'CC 58 127', 'CC 59 127', 'CC 6 36']);
  assert.deepEqual(client.shadow.drums, { editorOpen: true, playing: true, rhythm: 7, volume: 36 });
  assert.deepEqual(client.shadow.drums, pedal.drums);
  assert.deepEqual([client.shadow.tunerOpen, client.shadow.looperOpen, client.shadow.masterVolume], [true, true, 36]);
  assert.equal((await run(client.readSettings())).values.masterVolume, 36);
  await run(client.controlMasterVolume(35));
  assert.equal(client.shadow.settings.values.masterVolume, 35);
  await run(client.setDrumPlaying(false));
  await run(client.setDrumEditor(false));
  await run(client.setTuner(false));
  await run(client.setLooperScreen(false));
  assert.deepEqual([client.shadow.drums.playing, client.shadow.drums.editorOpen, client.shadow.tunerOpen, client.shadow.looperOpen], [false, false, false, false]);
  assert.deepEqual([pedal.drums.playing, pedal.tunerOpen, pedal.looperOpen], [false, false, false]);
  clean(rig);
});

test('drum rhythm and volume are sent without the drum editor being opened first', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  await run(client.setDrumRhythm(7));
  await run(client.setDrumVolume(40));
  assert.deepEqual(log(sent), ['CC 94 7', 'CC 95 40']);
  assert.deepEqual(client.shadow.drums, { editorOpen: null, playing: null, rhythm: 7, volume: 40 });
  assert.deepEqual(pedal.drums, { editorOpen: false, playing: false, rhythm: 7, volume: 40 });
  clean(rig);
});

test('the looper: what was last sent is kept in the shadow, as the pedal reports nothing and no read shows it', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  assert.deepEqual(client.shadow.looper, { lastSent: null, recordVolume: null, playVolume: null, placement: null });
  client.on('report', () => assert.fail('the pedal reports nothing for the looper'));
  await run(client.setLooperRecordVolume(80));
  await run(client.setLooperPlayVolume(90));
  await run(client.setLooperPlacement('pre', OK));
  assert.deepEqual(client.shadow.looper, { lastSent: null, recordVolume: 80, playVolume: 90, placement: 'pre' });
  await run(client.looperRecord());
  assert.deepEqual([client.shadow.looper.lastSent, pedal.looper.state], ['record', 'recording']);
  await run(client.looperPlay());
  assert.deepEqual([client.shadow.looper.lastSent, pedal.looper.state], ['play', 'playing']);
  await run(client.looperStop());
  assert.deepEqual([client.shadow.looper.lastSent, pedal.looper.state], ['stop', 'stopped']);
  await run(client.looperDelete(OK));
  assert.deepEqual([client.shadow.looper.lastSent, pedal.looper.state], ['delete', 'empty']);
  await run(client.setLooperPlacement('post', OK));
  assert.deepEqual(log(sent), ['CC 65 80', 'CC 66 90', 'CC 67 127', 'CC 60 127', 'CC 62 127', 'CC 62 0', 'CC 64 127', 'CC 67 0']);
  assert.deepEqual(pedal.looper, { state: 'empty', recordVolume: 80, playVolume: 90, placement: 'post' });
  // the shadow is what was sent, not the looper's state: a loop recorded on the pedal itself stays unseen
  pedal.hand.setLooperState({ state: 'playing', playVolume: 12 });
  await rig.clock.advance(1000);
  assert.deepEqual(client.shadow.looper, { lastSent: 'delete', recordVolume: 80, playVolume: 90, placement: 'post' });
  assert.deepEqual([client.shadow.dirty, pedal.dirty], [null, false]);
  clean(rig);
});

test('the looper: delete sends nothing without confirm: true, and values outside the verified ones are refused', async () => {
  const rig = createRig();
  const { client, pedal, run, sent } = rig;
  await run(client.looperRecord());
  await run(client.looperPlay());
  const mark = sent.length;
  for (const options of [undefined, {}, { confirm: false }, { confirm: 1 }]) await assert.rejects(client.looperDelete(options), /confirm: true/);
  assert.throws(() => client._send([0xb0, 64, 127]), GuardError);
  for (const attempt of [
    () => client.setLooperRecordVolume(101), () => client.setLooperPlayVolume(-1), () => client.setLooperPlayVolume(1.5),
    () => client.setLooperPlacement('middle', OK), () => client.setLooperPlacement(127, OK), () => client.setLooperPlacement('middle'),
  ]) assert.throws(attempt, RangeError);
  for (const bytes of [[0xb0, 60, 0], [0xb0, 64, 0], [0xb0, 62, 64], [0xb0, 61, 127], [0xb0, 63, 127], [0xb0, 67, 1]]) assert.throws(() => client._send(bytes, OK), GuardError);
  assert.equal(sent.length, mark);
  assert.deepEqual([pedal.looper.state, client.shadow.looper.lastSent], ['playing', 'play']);
  // the placement empties the looper: nothing is sent without confirm: true either, and the shadow keeps "not known"
  for (const options of [undefined, {}, { confirm: false }, { confirm: 1 }]) await assert.rejects(client.setLooperPlacement('pre', options), /confirm: true/);
  for (const value of [0, 127]) assert.throws(() => client._send([0xb0, 67, value]), GuardError);
  assert.equal(sent.length, mark);
  assert.deepEqual([pedal.looper.state, pedal.looper.placement, client.shadow.looper.placement], ['playing', 'post', null]);
  // with it, the loop is gone, as on the pedal; the last transport command sent stays what it was
  await run(client.setLooperPlacement('pre', OK));
  assert.deepEqual([pedal.looper.state, pedal.looper.placement, client.shadow.looper.placement, client.shadow.looper.lastSent], ['empty', 'pre', 'pre', 'play']);
  clean(rig);
});

test('control changes that the pedal reports are followed through its reports: volume, modules, tempo, tap', async () => {
  const rig = createRig();
  const { client, pedal, run, clock, sent } = rig;
  await run(client.readLive());
  const from = sent.length;
  await run(client.controlPresetVolume(99));
  await run(client.controlModule(M.DLY, false));
  await run(client.controlModule(M.DLY, true));
  await run(client.controlTempo(130));
  assert.deepEqual(log(sent, from), ['CC 7 99', 'CC 50 0', 'CC 50 127', 'CC 68 1', 'CC 69 2']);
  assert.deepEqual([client.shadow.live.volume, client.shadow.live.bpm, client.shadow.dirty], [99, 130, true]);
  assert.deepEqual(client.shadow.live, pedal.live);
  const tempos = [];
  client.on('tempo', (r) => tempos.push(r.bpm));
  await run(client.tapTempo());
  await clock.advance(500);
  await run(client.tapTempo());
  await clock.advance(500);
  await run(client.tapTempo());
  await clock.drain();
  assert.deepEqual(tempos, [120, 120]);
  assert.equal(client.shadow.live.bpm, 120);
  await assert.rejects(run(client.controlPresetStep(2)), RangeError);
  await assert.rejects(run(client.controlBankStep(0)), RangeError);
  assert.throws(() => client.controlModule(9, true), RangeError);
  assert.throws(() => client.setDrumRhythm(10), RangeError);
  clean(rig);
});

// --- everything together -----------------------------------------------------------------------------------------------

test('a long mixed session with faults: nothing dangerous is ever emitted and no rule is broken', async () => {
  const rig = createRig();
  const { client, pedal, run, clock, sent } = rig;
  let seed = 12345;
  let refused = 0;
  const random = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const actions = [
    () => client.readLive(), () => client.readSettings(), () => client.readNames(), () => client.readStored(random(100)), () => client.readIrNames(),
    () => client.selectPreset(random(100)), () => client.setModule(random(9), random(2) === 1), () => client.setAmpMode(random(2) === 1),
    () => client.setPresetVolume(random(101)), () => client.setTempo(40 + random(221)), () => client.assignFootswitch(random(2), random(9), random(2) === 1),
    // refused by the client when the effect lacks the parameter or the value is outside its range
    () => client.setParameter(random(10), random(8), random(200) - 50).catch((error) => { assert.ok(error instanceof RangeError, String(error)); refused++; }),
    () => client.setEffect(M.FX1, [0x201, 0x202, 0x203][random(3)]), () => client.setSynced(M.DLY, 1, { sync: random(2) === 1 }),
    () => client.writeSetting('brightness', random(11), OK), () => client.savePreset(random(50), `S${random(1000)}`, { confirm: true, untestedOnHardware: true }),
    () => client.renamePreset(random(50), `R${random(1000)}`, { confirm: true, untestedOnHardware: true }),
    () => client.controlSelectPreset(random(100)), () => client.controlModule(random(9), random(2) === 1), () => client.controlTempo(40 + random(221)),
    () => client.setDrumPlaying(random(2) === 1), () => client.controlMasterVolume(random(101)), () => client.tapTempo(),
    async () => { pedal.hand.selectPreset(random(100)); }, async () => { pedal.hand.selectEffect(M.RVB, [0x901, 0x902][random(2)]); },
    async () => {
      const module = random(10);
      const params = pedal.catalog.effect(module, pedal.live.effects[module]).params;
      pedal.hand.setParameter(module, params[random(params.length)].id, random(100));
    }, async () => { pedal.hand.pressFootswitch(random(2)); },
  ];
  for (let i = 0; i < 400; i++) {
    // one fault of a kind at a time: two lost starts in a row would rightly stop the client (rule 4)
    if (random(10) === 0 && pedal.faults.pending().heldAcks === 0) pedal.faults.holdNextAck();
    if (random(10) === 0 && pedal.faults.pending().lostStarts === 0) pedal.faults.dropStartOfNextLongAnswer();
    await run(actions[random(actions.length)]());
    if (random(3) === 0) await clock.drain();
  }
  await clock.drain();
  const final = await run(client.readLive());
  assert.deepEqual(final.live, pedal.live);
  assert.equal(final.index, pedal.current);
  assert.ok(client.stats.lateAcks > 5 && client.stats.retriedReads > 5, JSON.stringify(client.stats));
  assert.ok(sent.length > 1000, String(sent.length));
  assert.ok(refused > 3, `refusals: ${refused}`);
  assert.equal(client.state, 'ready');
  assert.equal(pedal.received.length, sent.length);
  clean(rig);
  // every message that left was a single frame with an opcode of the allow-list, or a verified control change
  const seen = new Set(opcodes(sent).map((o) => (o.startsWith('CC') ? 'CC' : o)));
  for (const opcode of seen) assert.match(opcode, /^(CC|12 (43|10|40|41|4F|20)|11 (43|49|47|48|42|4D|11|4A|4C))$/);
});

test('the fake clock runs timers in order and settles promises', async () => {
  const clock = new FakeClock();
  const order = [];
  clock.setTimeout(() => order.push('b'), 10);
  clock.setTimeout(() => order.push('a'), 5);
  const cancelled = clock.setTimeout(() => order.push('never'), 7);
  clock.clearTimeout(cancelled);
  clock.setTimeout(() => order.push('c'), 10);
  await clock.advance(9);
  assert.deepEqual(order, ['a']);
  assert.equal(await clock.settle(new Promise((resolve) => { clock.setTimeout(() => resolve('done'), 100); })), 'done');
  assert.deepEqual(order, ['a', 'b', 'c']);
  await assert.rejects(clock.settle(new Promise(() => {})), /no timer is left/);
});

// --- late answers (section 4.1) ------------------------------------------------------------------------------------

test('a late answer to a read the client asked again is its own: noted as lateAnswer, not as somebody else\'s traffic', async () => {
  const rig = createRig();
  const { client, pedal, run, sent, clock } = rig;
  const seen = { late: [], reports: [], strays: [] };
  client.on('lateAnswer', (a) => seen.late.push(a));
  client.on('report', (r) => seen.reports.push(r.type));
  client.on('stray', (s) => seen.strays.push(s));
  pedal.faults.delayNextAnswer(1700); // later than the time limit and the pause before asking again
  assert.equal(await run(client.readCurrentPreset()), 0);
  await clock.drain();
  assert.deepEqual(opcodes(sent), ['12 43', '12 43'], 'asked once more, as rule 2 says');
  assert.deepEqual(seen.late, [{ kind: 'read', opcode: 0x1243, type: 'currentPreset' }]);
  assert.deepEqual(seen.reports, []);
  assert.deepEqual(seen.strays, []);
  assert.deepEqual([client.stats.retriedReads, client.stats.lateAnswers], [1, 1]);
  assert.deepEqual(pedal.faultLog, ['late answer']);
  clean(rig);
});

test('a late answer that lands in the pause before the second request, or on a later read, is still the client\'s own', async () => {
  const rig = createRig();
  const { client, pedal, run, clock } = rig;
  const seen = { late: [], reports: [] };
  client.on('lateAnswer', (a) => seen.late.push(a.type));
  client.on('report', (r) => seen.reports.push(r.type));
  pedal.faults.delayNextAnswer(1200); // arrives while the client pauses before it asks again
  assert.equal(await run(client.readCurrentPreset()), 0);
  await clock.drain();
  assert.deepEqual(seen, { late: ['currentPreset'], reports: [] });
  // the live buffer between two 12 43: the late first answer is taken by a later read of the same kind, and the
  // answer that was meant for that one arrives with nobody waiting
  pedal.faults.delayNextAnswer(1700);
  const { index, live } = await run(client.readLive());
  await clock.drain();
  assert.equal(index, 0);
  assert.deepEqual(live, pedal.live);
  assert.deepEqual(seen, { late: ['currentPreset', 'currentPreset'], reports: [] });
  // a late live buffer is not taken for one the pedal pushed: the shadow keeps the newer answer
  pedal.faults.when(0x1241, 'delay', 1, 1700);
  await run(client.readLive());
  pedal.hand.setPresetVolume(7);
  await clock.drain();
  assert.equal(client.shadow.live.volume, 7);
  assert.deepEqual(seen.late, ['currentPreset', 'currentPreset', 'live']);
  clean(rig);
});

test('answers to reads this client never sent, and acknowledgements without a write, stay somebody else\'s traffic', async () => {
  const rig = createRig();
  const { client, pedal, run, clock } = rig;
  const seen = { late: [], reports: [], strays: [] };
  client.on('lateAnswer', (a) => seen.late.push(a.type));
  client.on('report', (r) => seen.reports.push(r.type));
  client.on('stray', (s) => seen.strays.push(s.status));
  client.receive(wire('12 43 05 00'));
  client.receive(wire('14 08 00'));
  assert.deepEqual(seen, { late: [], reports: ['currentPreset'], strays: [0] });
  // one late answer is excused per unanswered question, not more: a second one of the same kind is foreign
  pedal.faults.delayNextAnswer(1700);
  await run(client.readCurrentPreset());
  await clock.drain();
  client.receive(wire('12 43 05 00'));
  assert.deepEqual(seen, { late: ['currentPreset'], reports: ['currentPreset', 'currentPreset'], strays: [0] });
  // and only for a while: an answer that comes after `timeouts.lateAnswer` is nobody's
  pedal.faults.goSilent();
  await assert.rejects(run(client.readCurrentPreset()), PedalSilentError);
  await clock.advance(client.timeouts.lateAnswer + 1);
  client.receive(wire('12 43 00 00'));
  assert.deepEqual(seen.late, ['currentPreset']);
  assert.equal(seen.reports.length, 3);
  // the pedal's own report of a preset change shares the opcode and is never taken for a late answer
  client.resume();
  pedal.faults.wake();
  pedal.faults.delayNextAnswer(1700);
  const reading = client.readCurrentPreset();
  await clock.advance(1100);
  client.receive(wire('12 43 09 00 00 00'));
  await run(reading);
  assert.equal(seen.reports.at(-1), 'presetSelected');
  await clock.drain();
  assert.equal(seen.late.length, 2);
});

test('an acknowledgement that arrives after the client gave the write up is a late answer, once', async () => {
  const rig = createRig();
  const { client, pedal, run, clock } = rig;
  const seen = { late: [], strays: [] };
  client.on('lateAnswer', (a) => seen.late.push(a.kind));
  client.on('stray', (s) => seen.strays.push(s.status));
  // a write whose acknowledgement does not come with the 12 43 check either
  pedal.faults.holdNextAck();
  const writing = client.setPresetVolume(10, { readBack: false });
  await clock.advance(5);
  pedal._held.length = 0; // the pedal keeps it for longer than the check
  await assert.rejects(run(writing), NotAcknowledgedError);
  client.receive(wire('14 08 00'));
  client.receive(wire('14 08 00'));
  assert.deepEqual(seen, { late: ['ack'], strays: [0] });
  assert.equal(client.stats.lateAnswers, 1);
  // a held acknowledgement that does arrive with the check leaves nothing owed
  pedal.faults.holdNextAck();
  await run(client.setPresetVolume(11, { readBack: false }));
  client.receive(wire('14 08 00'));
  assert.deepEqual(seen, { late: ['ack'], strays: [0, 0] });
});
