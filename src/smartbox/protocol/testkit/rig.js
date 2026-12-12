// A client wired to a simulated pedal on a fake clock: the usual set-up of the client tests, and a starting point
// for an application's own tests.

import { SmartBoxClient } from '../client.js';
import { SimulatedPedal } from '../sim/pedal.js';
import { FakeClock } from './clock.js';
import { inventedCatalog } from './fixtures.js';

/**
 * @param {object} [options]
 * @param {boolean} [options.catalog] give both sides the invented catalogue (default true)
 * @param {object} [options.client] more options for the client
 * @param {object} [options.pedal] more options for the simulated pedal
 */
export function createRig({ catalog = true, client: clientOptions = {}, pedal: pedalOptions = {} } = {}) {
  const clock = new FakeClock();
  const sent = [];
  const pedal = new SimulatedPedal({ catalog: catalog ? inventedCatalog : undefined, timers: clock, ...pedalOptions });
  const client = new SmartBoxClient({
    send: (bytes) => {
      sent.push(Array.from(bytes));
      pedal.send(bytes);
    },
    catalog: catalog ? inventedCatalog : undefined,
    timers: clock,
    ...clientOptions,
  });
  pedal.connect((bytes) => client.receive(bytes));
  /** Runs the clock until the promise settles. */
  const run = (promise) => clock.settle(promise);
  return { clock, pedal, client, sent, run };
}
