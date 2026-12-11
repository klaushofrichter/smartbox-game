import test from 'node:test';
import assert from 'node:assert/strict';
import { connectWebMidi, DEFAULT_PORT_NAME } from './webmidi.js';
import { SimulatedPedal } from './sim/pedal.js';

/** A stand-in for the browser's MIDI access, with a simulated pedal behind one pair of ports. */
function fakeBrowser({ ports = ['Smart Box MIDI'] } = {}) {
  const pedal = new SimulatedPedal({ frameInterval: 0 });
  const requests = [];
  const listeners = new Set();
  const state = { opened: 0, closed: 0 };
  pedal.connect((bytes) => { for (const listener of listeners) listener({ data: bytes }); });
  const input = (name) => ({
    name,
    addEventListener: (type, listener) => { assert.equal(type, 'midimessage'); listeners.add(listener); },
    removeEventListener: (type, listener) => listeners.delete(listener),
    open: async () => { state.opened++; },
    close: async () => { state.closed++; },
  });
  const output = (name) => ({ name, send: (bytes) => pedal.send(bytes), open: async () => { state.opened++; }, close: async () => { state.closed++; } });
  const navigator = {
    requestMIDIAccess: async (options) => {
      requests.push(options);
      return {
        inputs: new Map([['x', input('Some Keyboard')], ...ports.map((name, i) => [`i${i}`, input(name)])]),
        outputs: new Map([['y', output('Some Keyboard')], ...ports.map((name, i) => [`o${i}`, output(name)])]),
      };
    },
  };
  return { navigator, pedal, requests, listeners, state };
}

test('connectWebMidi asks for SysEx access, finds the pedal by name and returns a working client', async () => {
  const browser = fakeBrowser();
  const connection = await connectWebMidi({ navigator: browser.navigator, settle: 0 });
  assert.deepEqual(browser.requests, [{ sysex: true }]);
  assert.equal(connection.input.name, 'Smart Box MIDI');
  assert.equal(connection.output.name, 'Smart Box MIDI');
  assert.equal(browser.state.opened, 2);
  assert.equal(await connection.client.readCurrentPreset(), 0);
  assert.equal((await connection.client.readNames()).length, 100);
  assert.equal((await connection.client.setPresetVolume(40)).volume, 40);
  await connection.close();
  assert.equal(browser.listeners.size, 0);
  assert.equal(browser.state.closed, 2);
  assert.deepEqual(browser.pedal.rejected, []);
});

test('connectWebMidi listens for a moment before the client is handed over', async () => {
  const browser = fakeBrowser();
  const started = Date.now();
  const connection = await connectWebMidi({ navigator: browser.navigator, settle: 40 });
  assert.ok(Date.now() - started >= 35);
  await connection.close();
});

test('connectWebMidi refuses when the pedal is missing, when there are two, and without WebMIDI', async () => {
  await assert.rejects(connectWebMidi({ navigator: fakeBrowser({ ports: [] }).navigator, settle: 0 }), /found 0 and 0/);
  await assert.rejects(connectWebMidi({ navigator: fakeBrowser({ ports: ['Smart Box', 'SmartBox 2'] }).navigator, settle: 0 }), /found 2 and 2/);
  await assert.rejects(connectWebMidi({ navigator: {}, settle: 0 }), /no WebMIDI/);
  const byText = await connectWebMidi({ navigator: fakeBrowser({ ports: ['My Pedal'] }).navigator, name: 'my pedal', settle: 0 });
  assert.equal(byText.output.name, 'My Pedal');
  assert.ok(DEFAULT_PORT_NAME.test('SMART BOX') && DEFAULT_PORT_NAME.test('SmartBox'));
});

test('client options pass through, except send', async () => {
  const browser = fakeBrowser();
  const connection = await connectWebMidi({ navigator: browser.navigator, settle: 0, client: { follow: false, timeouts: { read: 123 }, send: () => assert.fail('must not replace the port') } });
  assert.equal(connection.client.follow, false);
  assert.equal(connection.client.timeouts.read, 123);
  assert.equal(await connection.client.readCurrentPreset(), 0);
});
