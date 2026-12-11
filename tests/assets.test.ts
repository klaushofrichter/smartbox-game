// The protocol library the board and phone import (games/smartbox/assets/smartbox.js) is the bundle of src/smartbox/ as it
// is now: run `npm run build:assets` and commit the result after changing the library or its catalogue.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bundle } from "../scripts/build-assets.mjs";
import { ROOT } from "./harness.ts";

describe("assets", () => {
  it("assets/smartbox.js is the current build of src/smartbox/", async () => {
    const committed = readFileSync(`${ROOT}/games/smartbox/assets/smartbox.js`, "utf8");
    expect(committed === (await bundle()), "run npm run build:assets and commit games/smartbox/assets/smartbox.js").toBe(true);
  });

  it("the bundle is a plain browser module: no imports left, the library's API exported", async () => {
    const js = readFileSync(`${ROOT}/games/smartbox/assets/smartbox.js`, "utf8");
    expect(js).not.toMatch(/^\s*import\s/m);
    for (const name of ["SmartBoxClient", "connectWebMidi", "catalog", "presetLabel", "formatParam", "applyModules", "moveInChain", "guardedSender", "SUPPORTED_FIRMWARE"]) expect(js).toMatch(new RegExp(`\\b${name}\\b`));
  });
});
