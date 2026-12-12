// A simulated Smart Box behind a simulated WebMIDI, for the browser checks and the Node tests (E-010). The pedal is
// the protocol library's own SimulatedPedal (src/smartbox/protocol/sim/pedal.js, which answers as the specification
// describes the hardware) with the game's catalogue; this file only puts MIDI ports in front of it, as Chrome shows
// a USB MIDI device: one input and one output named "SMART BOX", System Exclusive delivered one message per event.
// Nothing here ships to tables.
//
//   installFakeMidi(window, options)   replaces navigator.requestMIDIAccess and the "midi" permission
//   options: { absent, firmware: "other", permission: "granted" | "prompt" | "denied", noMidi }
//   window.__pedal.pedal     the SimulatedPedal (its `received`, `rejected`, `dangerous`, `hand`, `drums`, `looper`)
//   window.__pedal.sent(op)  how many messages with this opcode (0x1143) or control change (cc: 93) it received
//   window.__pedal.unplug(), plug()   the USB cable
//   window.__pedal.press(i)  a footswitch selecting preset i on the pedal (it reports it)
//
// scripts/e2e/build_fake.mjs bundles this file for the browser (an init script); tests/pedal.test.ts imports it.
import catalog from "../../src/smartbox/catalog/public-catalog.json" with { type: "json" };
import { SimulatedPedal, createFactoryState } from "../../src/smartbox/protocol/sim/pedal.js";
import { settingBytes } from "../../src/smartbox/protocol/sim/encode.js";

const PORT_NAME = "SMART BOX";

/** The pedal's content: user presets "User 01".., factory presets "Sim 01".., P03 current, firmware V1.0.5. */
export function fakeState({ firmware } = {}) {
  const state = createFactoryState({ catalog });
  state.presets.forEach((p, i) => {
    if (i < 50) p.name = `User ${String(i + 1).padStart(2, "0")}`;
  });
  state.current = 2;
  // firmware record: last number first (V1.0.5); another firmware for the "not supported" check
  state.settings.set(0x0101, settingBytes(0x0101, firmware === "other" ? [6, 0, 1, 1] : [5, 0, 1, 1]));
  return state;
}

class Port extends EventTarget {
  constructor(type) {
    super();
    this.id = `${type}-smartbox`;
    this.name = PORT_NAME;
    this.manufacturer = "";
    this.type = type;
    this.state = "connected";
    this.connection = "closed";
  }
  async open() {
    this.connection = "open";
    return this;
  }
  async close() {
    this.connection = "closed";
    return this;
  }
}

export function installFakeMidi(win, options = {}) {
  // A frame is delivered no earlier than the pedal's own clock says it leaves: a browser's or Node's timer can fire a
  // millisecond early against Date.now(), and the pedal would then count the host's next message as sent into its
  // answer (rule 1 of the client rules), which no host could avoid.
  const timers = { setTimeout: (f, ms) => setTimeout(f, ms + 1), clearTimeout: (id) => clearTimeout(id), now: () => Date.now() };
  const pedal = new SimulatedPedal({ catalog, state: fakeState(options), timers });
  const input = new Port("input");
  const output = new Port("output");
  let plugged = !options.absent;
  let permission = options.permission ?? "granted";
  output.send = (bytes) => {
    if (!plugged) throw new DOMException("The port is disconnected.", "InvalidStateError");
    pedal.send(Uint8Array.from(bytes));
  };
  pedal.connect((bytes) => {
    if (!plugged || input.connection !== "open") return;
    const ev = new Event("midimessage");
    Object.defineProperty(ev, "data", { value: Uint8Array.from(bytes) });
    input.dispatchEvent(ev);
  });
  const access = new EventTarget();
  Object.defineProperty(access, "inputs", { get: () => new Map(plugged ? [[input.id, input]] : []) });
  Object.defineProperty(access, "outputs", { get: () => new Map(plugged ? [[output.id, output]] : []) });
  access.sysexEnabled = true;
  const statechange = (port) => {
    const ev = new Event("statechange");
    Object.defineProperty(ev, "port", { value: port });
    access.dispatchEvent(ev);
  };
  const nav = win.navigator;
  if (!options.noMidi) {
    Object.defineProperty(nav, "requestMIDIAccess", {
      configurable: true,
      value: async (o = {}) => {
        if (permission === "denied") throw new DOMException("Permission denied.", "NotAllowedError");
        if (!o.sysex) throw new DOMException("The game must ask for System Exclusive.", "NotAllowedError");
        permission = "granted"; // (a prompt answered with Allow)
        return access;
      },
    });
  } else {
    try {
      Object.defineProperty(nav, "requestMIDIAccess", { configurable: true, value: undefined });
    } catch {
      // (no such property to hide)
    }
  }
  const query = nav.permissions?.query?.bind(nav.permissions);
  if (nav.permissions) {
    Object.defineProperty(nav.permissions, "query", {
      configurable: true,
      value: async (d) => (d?.name === "midi" ? { state: options.noMidi ? "denied" : permission } : query(d)),
    });
  } else {
    Object.defineProperty(nav, "permissions", { configurable: true, value: { query: async (d) => ({ state: d?.name === "midi" ? permission : "prompt" }) } });
  }

  const opcode = (bytes) => (bytes[0] << 8) | bytes[1];
  const api = {
    pedal,
    /** Messages (an opcode such as 0x1143) or control changes ({ cc: 93 }) the pedal received. */
    sent: (what) =>
      pedal.received.filter((r) => (typeof what === "number" ? r.kind === "message" && opcode(r.bytes) === what : r.kind === "control-change" && r.bytes[1] === what.cc)).length,
    /** The control changes it received, as [number, value]. */
    controls: () => pedal.received.filter((r) => r.kind === "control-change").map((r) => [r.bytes[1], r.bytes[2]]),
    unplug() {
      plugged = false;
      input.state = output.state = "disconnected";
      input.connection = output.connection = "closed";
      statechange(input);
      statechange(output);
    },
    plug() {
      plugged = true;
      input.state = output.state = "connected";
      statechange(input);
      statechange(output);
    },
    press: (i) => pedal.hand.selectPreset(i),
    get permission() {
      return permission;
    },
  };
  win.__pedal = api;
  return api;
}
