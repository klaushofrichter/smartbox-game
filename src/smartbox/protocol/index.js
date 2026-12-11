// Protocol library for the SONICAKE QME-20 Smart Box: framing, messages, the send guard and a client.
// The simulated pedal is a separate entry point (sim/pedal.js), the WebMIDI adapter another (webmidi.js).

export * from './constants.js';
export { hex, hexBytes, fromHex } from './bytes.js';
export {
  crc8, encodeFrame, encodeMessage, decodeFrame, assemble, Assembler, MidiSplitter, FramingError, wrapForBluetooth,
  MAX_FRAME_DATA, MAX_FRAMES,
} from './framing.js';
export { NEVER_SEND_OPCODES, FORBIDDEN_COUNT, neverSendReason } from './never.js';
export {
  GuardError, ALLOWED_OPCODES, PARAMETER_LIMIT, PARAMETER_SLOTS, classifyMessage, classifyControlChange,
  assertMessageAllowed, assertWireAllowed, encodeHostMessage, guardedSender,
} from './guard.js';
export { build, cc, parsePedalMessage, decodeSettings, decodePreset, decodeRecords, ProtocolError, CHANGED_DOMAINS } from './messages.js';
export { indexCatalog } from './catalog.js';
export {
  SmartBoxClient, PedalSilentError, ClientStoppedError, NotAcknowledgedError, VerifyError, DEFAULT_TIMEOUTS,
} from './client.js';
