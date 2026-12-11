// The never-send list (specification section 10, docs/plan.md). This module has no imports on purpose: it is the
// bottom of the library, and the frame encoder, the send guard and the simulated pedal each consult it.
//
//   11 3F  factory reset
//   11 6F  reboot into the firmware updater
//   11 60, 11 61, 11 6E  firmware update (begin, begin section, end section / end)
//   count FF  streamed firmware data
//   12 30  "session start": changes the pedal's state in an unknown way (specification section 4)
//
// The whole 11 6x family is treated as forbidden, not only the four opcodes named above.

/** The frame count that marks streamed firmware data. */
export const FORBIDDEN_COUNT = 0xff;

/** Opcodes named in the never-send list, as [first, second, why]. */
export const NEVER_SEND_OPCODES = Object.freeze([
  Object.freeze([0x11, 0x3f, 'factory reset']),
  Object.freeze([0x11, 0x6f, 'reboot into the firmware updater']),
  Object.freeze([0x11, 0x60, 'firmware update: begin']),
  Object.freeze([0x11, 0x61, 'firmware update: begin section']),
  Object.freeze([0x11, 0x6e, 'firmware update: end section']),
  Object.freeze([0x12, 0x30, 'session start, not a plain read']),
]);

/**
 * Why a message (the joined data, starting with its opcode) must never be sent, or null.
 * @param {ArrayLike<number>} data
 * @returns {string | null}
 */
export function neverSendReason(data) {
  if (data.length < 2) return null;
  const [a, b] = [data[0], data[1]];
  for (const [x, y, why] of NEVER_SEND_OPCODES) if (a === x && b === y) return why;
  if (a === 0x11 && (b & 0xf0) === 0x60) return 'firmware update family 11 6x';
  return null;
}
