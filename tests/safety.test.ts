// The pedal's safety, as the game uses the library (E-005): the board and the phone build no bytes and reach the
// pedal only through the library's guarded client; the library's confirm flag is passed only where the board has
// asked (Save preset…, a rename) or the phone has (deleting the loop); nothing untested on hardware is opted into;
// and the bundle the board loads refuses the never-send list whatever asks for it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ROOT } from "./harness.ts";

const read = (f: string) => readFileSync(`${ROOT}/games/smartbox/${f}`, "utf8");
const board = read("board.js");
const deck = read("deck.js");

describe("what reaches the pedal", () => {
  it("the board and the phone build no bytes and never touch a MIDI port's send", () => {
    for (const [name, src] of [["board.js", board], ["deck.js", deck]]) {
      for (const bad of [/\boutput\.send\b/, /\.send\(\s*(new Uint8Array|Uint8Array|\[)/, /\bencode(Host)?Message\b/, /\bencodeFrame\b/, /\bbuild\./, /\bcc\./, /\bwrapForBluetooth\b/, /0x1[12]/, /\bsysex:\s*true[^}]*\}\)\.then/]) {
        expect(src, `${name}: ${bad}`).not.toMatch(bad);
      }
    }
    // the phone has no pedal at all: it only sends intents
    expect(deck).not.toMatch(/requestMIDIAccess|connectWebMidi|SmartBoxClient/);
  });

  it("nothing is opted into what was not tried on a pedal", () => {
    expect(board + deck).not.toMatch(/untestedOnHardware/);
  });

  it("the library's confirm is passed only for Save preset…, a rename, deleting the loop and Pre/Post, each asked first", () => {
    const lines = board.split("\n").filter((l) => /confirm:\s*true/.test(l));
    expect(lines.map((l) => l.match(/(savePreset|renamePreset|looperDelete|setLooperPlacement)\(/)?.[1]).sort()).toEqual(["looperDelete", "renamePreset", "savePreset", "setLooperPlacement"]);
    // and never anything the game leaves out in this version: settings, copy, footswitch targets, the expression pedal
    expect(board).not.toMatch(/\b(writeSetting|copyPreset|setFootswitchTarget|setExpressionTarget|assignFootswitch|controlMasterVolume)\(/);
  });

  it("the bundle's guarded sender refuses a factory reset, a firmware update and a session start", async () => {
    const lib = await import("../games/smartbox/assets/smartbox.js" as string);
    const sent: number[][] = [];
    const send = lib.guardedSender((b: Uint8Array) => sent.push([...b]));
    /** A frame made by hand, as the library's encoder would make it if it did not refuse (section 3: CRC-8, half-bytes). */
    const wire = (data: number[]) => {
      const frame = [0, 1, 0, data.length, ...data];
      frame[0] = lib.crc8(Uint8Array.from(frame.slice(1)));
      return Uint8Array.from([0xf0, ...frame.flatMap((b) => [b >> 4, b & 15]), 0xf7]);
    };
    for (const data of [[0x11, 0x3f], [0x11, 0x6f], [0x11, 0x60, 0, 0], [0x11, 0x6e], [0x12, 0x30], [0x11, 0x99], [0x11, 0x4a, 0, 0, 0, 0]]) {
      expect(() => send(wire(data)), JSON.stringify(data)).toThrow();
    }
    // a read the game uses passes
    send(wire([0x12, 0x43]));
    expect(sent).toHaveLength(1);
  });
});
