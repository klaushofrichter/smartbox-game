// WebMIDI adapter: finds the pedal's MIDI ports in a browser and wires them to a client. Thin on purpose; the
// protocol lives in client.js. Needs a browser with WebMIDI and the user's permission for System Exclusive.

import { SmartBoxClient } from './client.js';

/** The pedal's port name as the operating system shows it contains this text. */
export const DEFAULT_PORT_NAME = /smart ?box/i;

/**
 * @typedef {object} WebMidiConnection
 * @property {SmartBoxClient} client
 * @property {any} input the MIDIInput in use
 * @property {any} output the MIDIOutput in use
 * @property {() => Promise<void>} close stops listening and closes both ports
 */

/**
 * Asks for MIDI access with System Exclusive, finds the one input and the one output whose name matches, and
 * returns a client connected to them.
 *
 * After the ports are open the adapter listens for `settle` milliseconds before the client may send: a stray
 * `14 08 01` can arrive about 0.3 s after a port is opened (specification section 4.1), and the client ignores
 * it in any case.
 * @param {object} [options]
 * @param {RegExp | string} [options.name] matches the port name
 * @param {object} [options.client] options for the SmartBoxClient (catalog, timeouts, follow)
 * @param {number} [options.settle] milliseconds to listen before the first message (default 1500)
 * @param {{ requestMIDIAccess: Function }} [options.navigator] for tests; default: the browser's
 * @returns {Promise<WebMidiConnection>}
 */
export async function connectWebMidi({ name = DEFAULT_PORT_NAME, client: clientOptions = {}, settle = 1500, navigator: nav } = {}) {
  const host = nav ?? globalThis.navigator;
  if (!host || typeof host.requestMIDIAccess !== 'function') throw new Error('this browser has no WebMIDI (navigator.requestMIDIAccess)');
  const access = await host.requestMIDIAccess({ sysex: true });
  const matches = (port) => (typeof name === 'string' ? String(port.name ?? '').toLowerCase().includes(name.toLowerCase()) : name.test(String(port.name ?? '')));
  const inputs = Array.from(access.inputs.values()).filter(matches);
  const outputs = Array.from(access.outputs.values()).filter(matches);
  if (inputs.length !== 1 || outputs.length !== 1) {
    throw new Error(`need exactly one MIDI input and one output matching ${name}; found ${inputs.length} and ${outputs.length}`);
  }
  const [input] = inputs;
  const [output] = outputs;
  // The client's send guard sits between its callers and this function: only checked bytes arrive here.
  const client = new SmartBoxClient({ ...clientOptions, send: (bytes) => output.send(bytes) });
  const onMessage = (event) => { if (event.data) client.receive(event.data); };
  input.addEventListener('midimessage', onMessage);
  await Promise.all([input.open?.(), output.open?.()]);
  if (settle > 0) await new Promise((resolve) => { setTimeout(resolve, settle); });
  return {
    client,
    input,
    output,
    close: async () => {
      input.removeEventListener('midimessage', onMessage);
      await Promise.all([input.close?.(), output.close?.()]);
    },
  };
}
