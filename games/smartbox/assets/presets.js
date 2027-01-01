// What the rules, the board and the phone share about presets and do not need the library for (E-022): the numbers, the
// labels, the names the pedal takes, and the question before a switch. tests/smartbox.test.ts holds the label and the
// name check equal to the library's (src/smartbox/protocol/constants.js).
export const PRESETS = 100;
/** P01 to P50 are the player's own; F01 to F50 are the factory's and cannot be written. */
export const USER_PRESETS = 50;
/** Volumes as the phone sends them and the settings offer them: fixed values (E-008). */
export const LEVELS = [0, 20, 40, 60, 80, 100];

/** "P03" for preset 2, "F01" for 50. */
export const presetLabel = (index) => `${index < USER_PRESETS ? "P" : "F"}${String((index % USER_PRESETS) + 1).padStart(2, "0")}`;

/** A preset name the pedal takes: 1 to 10 characters of printable ASCII without " $ ? ^ ` |, not starting with a space. */
export const isValidName = (name) => typeof name === "string" && /^(?! )[\x20-\x7e]{1,10}$/.test(name) && !/["$?^`|]/.test(name);

/** What a screen asks before it leaves preset `from` ("name") with unsaved changes for `to`. */
export function switchQuestion(from, to, name) {
  const factory = from >= USER_PRESETS, here = presetLabel(from), there = presetLabel(to);
  return {
    factory,
    title: `${factory ? "Discard" : "Save"} the changes to ${here}?`,
    text: `"${name || here}" has unsaved changes. ${to === from ? `Selecting ${there} again reloads it and` : `Switching to ${there}`} discards them${factory ? " (a factory preset cannot be saved)" : `, unless you save them to ${here} first`}.`,
  };
}
