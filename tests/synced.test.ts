// The protocol library and the effect catalogue in src/smartbox/ are copies from smartbox-editor (E-004): they must
// equal what src/smartbox/synced.json records, so a change made here instead of where they are made fails.
import { describe, expect, it } from "vitest";
import { checkSynced } from "../scripts/sync-protocol.mjs";

describe("the synced copies", () => {
  it("src/smartbox/protocol and the catalogue equal the copy scripts/sync-protocol.mjs recorded", () => {
    expect(checkSynced()).toEqual([]);
  });
});
