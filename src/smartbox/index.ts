// The module the board and the phone import (games/smartbox/assets/smartbox.js, built by scripts/build-assets.mjs):
// the protocol library (copied unchanged from smartbox-editor), its WebMIDI adapter, the public effect catalogue and
// what the game adds (game.ts). The simulated pedal and the test kit are not part of it.
export * from "./protocol/index.js";
export { connectWebMidi, DEFAULT_PORT_NAME } from "./protocol/webmidi.js";
export * from "./game.ts";
