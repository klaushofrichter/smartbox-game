// Smart Box's rules on games-service's own runtime: the board's pedal reports, commands from the phone carried out
// once (presets, configurations, drums, tuner, looper, a rename), configurations (captured, edited, the table's),
// the pedal's own preset changes, the click, Finish, exact replay and a player exchanged mid-game.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadGame, replaysExactly, seats, start } from "./harness.ts";
import { PRESET_COUNT, isValidName, presetLabel } from "../src/smartbox/protocol/constants.js";

const game = await loadGame("smartbox");
const one = () => ({ seats: seats(1) });
const names = Array.from({ length: PRESET_COUNT }, (_, i) => `Preset ${i + 1}`);
const snap = (on: boolean, effect: number, first = 50) => ({ on, effect, values: [first, 50, 0.5, 0, 0, 0, 0, 0] });
const modules = Array.from({ length: 10 }, (_, m) => snap(m % 2 === 0, 0x100 * (m + 1) + 1));
const chain = [0, 1, 2, 3, 4, 5, 6, 7, 8];
const config = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `Config ${id}`, slot: null, trigger: null, preset: null, modules: { "3": snap(true, 0x401, 77) }, clone: false, ...extra });
const wait = (clock: { setTimeout(fn: () => void, ms: number): unknown; advance(): boolean }, ms: number) => {
  clock.setTimeout(() => {}, ms);
  clock.advance();
};

function connected() {
  const g = start(game, 1, {}, 1, one());
  const r = g.rt.submit(0, { name: "pedal", payload: { connected: true, text: "Connected", firmware: "V1.0.5", current: 2, names, chain, modules, clone: false, volume: 60, bpm: 120, dirty: null } }, "board");
  expect(r).toEqual({ ok: true });
  return g;
}
const v = (rt: { boardView(): unknown }) => rt.boardView() as any;

describe("Smart Box", () => {
  it("starts without a pedal, the same view for the board and the phone", () => {
    const { rt } = start(game, 1, {}, 1, one());
    expect(rt.boardView()).toMatchObject({ seat: 0, done: false, pedal: { connected: false, current: null, dirty: null }, configs: [], commands: [] });
    expect(v(rt).controls).toEqual({ drumEditor: null, drumPlaying: null, drumRhythm: null, drumVolume: null, tuner: null, looperScreen: null, looper: null, looperRecordVolume: null, looperPlayVolume: null, looperPlacement: null });
    expect(rt.view(0)).toEqual(rt.boardView());
  });

  it("takes the board's reports about the pedal, field by field, and refuses broken ones", () => {
    const { rt } = connected();
    expect(v(rt)).toMatchObject({ pedal: { connected: true, current: 2, chain, volume: 60, bpm: 120, firmware: "V1.0.5" } });
    expect(v(rt).pedal.names[2]).toBe("Preset 3");
    expect(v(rt).pedal.modules[7]).toEqual(modules[7]);
    rt.submit(0, { name: "pedal", payload: { chain: [0, 1, 6, 2, 3, 4, 5, 7, 8], dirty: true, bpm: 98 } }, "board");
    expect(v(rt).pedal).toMatchObject({ chain: [0, 1, 6, 2, 3, 4, 5, 7, 8], dirty: true, bpm: 98, current: 2 });
    const before = JSON.stringify(rt.state);
    for (const payload of [
      { current: 100 }, { current: -1 }, { names: ["x"] }, { names: [...names, "one more"] }, { chain: [0, 1, 2] }, { chain: [0, 0, 1, 2, 3, 4, 5, 6, 7] },
      { modules: modules.slice(1) }, { modules: modules.map((m, i) => (i === 4 ? { ...m, values: [1, 2] } : m)) }, { modules: modules.map((m, i) => (i === 4 ? { ...m, values: [NaN, 0, 0, 0, 0, 0, 0, 0] } : m)) },
      { connected: "yes" }, { controls: "on" },
    ]) {
      const r = rt.submit(0, { name: "pedal", payload }, "board");
      expect(r.ok, JSON.stringify(payload)).toBe(false);
    }
    expect(JSON.stringify(rt.state)).toBe(before);
  });

  it("keeps what the board last sent for drums, tuner and looper, value by value", () => {
    const { rt } = connected();
    rt.submit(0, { name: "pedal", payload: { controls: { drumPlaying: true, drumRhythm: 3, tuner: false, looper: "record", looperPlacement: "pre" } } }, "board");
    expect(v(rt).controls).toMatchObject({ drumPlaying: true, drumRhythm: 3, tuner: false, looper: "record", looperPlacement: "pre", drumVolume: null });
    // a value out of range or of another kind keeps the one before
    rt.submit(0, { name: "pedal", payload: { controls: { drumRhythm: 10, looper: "dance", drumVolume: 40 } } }, "board");
    expect(v(rt).controls).toMatchObject({ drumRhythm: 3, looper: "record", drumVolume: 40 });
  });

  it("queues the phone's commands for the board, which acknowledges them once done", () => {
    const { rt } = connected();
    expect(rt.submit(0, { name: "select", payload: { step: 1 } }, "human")).toEqual({ ok: true });
    expect(rt.submit(0, { name: "select", payload: { step: -6 } }, "human")).toEqual({ ok: true });
    expect(rt.submit(0, { name: "select", payload: { index: 99 } }, "human")).toEqual({ ok: true });
    expect(v(rt).commands.map((c: any) => [c.n, c.index])).toEqual([[1, 3], [2, 97], [3, 99]]);
    expect(v(rt).pedal).toMatchObject({ current: 99, dirty: false });
    expect(rt.submit(0, { name: "done", payload: { n: 2 } }, "board")).toEqual({ ok: true });
    expect(v(rt).commands.map((c: any) => c.n)).toEqual([3]);
  });

  it("shows at once what the phone asked for: the next ▶ or + counts from it (E-021)", () => {
    const { rt } = connected();
    rt.submit(0, { name: "capture", payload: { config: config("a", { preset: 10 }) } }, "board");
    rt.submit(0, { name: "capture", payload: { config: config("b", { preset: 20, modules: {} }) } }, "board");
    rt.submit(0, { name: "apply", payload: { id: "a" } }, "human");
    expect(v(rt).pedal).toMatchObject({ current: 10, dirty: true });
    rt.submit(0, { name: "apply", payload: { id: "b" } }, "human");
    expect(v(rt).pedal).toMatchObject({ current: 20, dirty: false });
    rt.submit(0, { name: "select", payload: { step: 1 } }, "human");
    expect(v(rt).pedal.current).toBe(21);
    rt.submit(0, { name: "control", payload: { control: "tempo", value: 121 } }, "human");
    expect(v(rt).pedal).toMatchObject({ bpm: 121, dirty: true });
  });

  it("keeps every sentence the board says about the pedal whole (E-021)", () => {
    const board = readFileSync(join(import.meta.dirname, "../games/smartbox/board.js"), "utf8");
    const states = board.slice(board.indexOf("const STATES = {"), board.indexOf("const prefsOf"));
    const FIRMWARE = "V1.0.5", EDITOR_URL = "klaushofrichter.github.io/smartbox-editor";
    const said = Object.values(new Function("FIRMWARE", "EDITOR_URL", `${states}; return STATES;`)(FIRMWARE, EDITOR_URL) as Record<string, { title: string; text: string }>);
    expect(said.length).toBeGreaterThan(8);
    const { rt } = connected();
    for (const { title, text } of said) {
      const whole = [title, text].filter(Boolean).join(" — ");
      rt.submit(0, { name: "pedal", payload: { text: whole } }, "board");
      expect(v(rt).pedal.text).toBe(whole);
    }
  });

  it("wraps around the 100 presets", () => {
    const { rt } = connected();
    rt.submit(0, { name: "select", payload: { index: 99 } }, "human");
    rt.submit(0, { name: "select", payload: { step: 1 } }, "human");
    expect(v(rt).pedal.current).toBe(0);
    rt.submit(0, { name: "select", payload: { step: -1 } }, "human");
    expect(v(rt).pedal.current).toBe(99);
  });

  it("refuses commands while the pedal is not connected", () => {
    const { rt } = start(game, 1, {}, 1, one());
    for (const intent of [{ name: "select", payload: { step: 1 } }, { name: "control", payload: { control: "tuner", value: true } }, { name: "rename", payload: { index: 0, name: "X" } }]) {
      expect(rt.submit(0, intent, "human")).toEqual({ ok: false, reason: "The pedal is not connected" });
    }
  });

  it("queues the drums, tuner, looper and the preset's tempo, each checked (E-008, E-009)", () => {
    const { rt } = connected();
    const ok = [
      { control: "drumEditor", value: true }, { control: "drumPlaying", value: false }, { control: "drumRhythm", value: 9 }, { control: "drumVolume", value: 0 },
      { control: "tempo", value: 260 }, { control: "presetVolume", value: 100 }, { control: "tuner", value: true }, { control: "looperScreen", value: false },
      { control: "looperRecord" }, { control: "looperPlay" }, { control: "looperStop" }, { control: "looperDelete", confirmed: true },
      { control: "looperRecordVolume", value: 80 }, { control: "looperPlayVolume", value: 20 }, { control: "looperPlacement", value: "post", confirmed: true },
    ];
    for (const payload of ok) expect(rt.submit(0, { name: "control", payload }, "human"), JSON.stringify(payload)).toEqual({ ok: true });
    expect(v(rt).commands.map((c: any) => [c.kind, c.control, c.value])).toEqual(ok.slice(-16).map((p) => ["control", p.control, "value" in p ? p.value : null]));
    const before = JSON.stringify(rt.state);
    for (const payload of [
      { control: "drumRhythm", value: 10 }, { control: "drumVolume", value: 101 }, { control: "tempo", value: 39 }, { control: "tuner", value: 1 },
      // what the phone must ask first: without its yes, refused
      { control: "looperDelete" }, { control: "looperPlacement", value: "pre" }, { control: "looperPlacement", value: "mid", confirmed: true },
      // what the game never sends: settings, footswitch modes, anything else
      { control: "masterVolume", value: 50 }, { control: "factoryReset" }, { control: "__proto__" },
    ]) {
      const r = rt.submit(0, { name: "control", payload }, "human");
      expect(r.ok, JSON.stringify(payload)).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(/^[A-Z]/);
    }
    expect(JSON.stringify(rt.state)).toBe(before);
  });

  it("asks the board to rename only the user preset that plays, with a name the pedal takes (E-006)", () => {
    const { rt } = connected();
    expect(rt.submit(0, { name: "rename", payload: { index: 2, name: "Lead 2" } }, "human")).toEqual({ ok: true });
    expect(v(rt).commands.at(-1)).toMatchObject({ kind: "rename", index: 2, name: "Lead 2" });
    const before = JSON.stringify(rt.state);
    expect(rt.submit(0, { name: "rename", payload: { index: 3, name: "Lead" } }, "human")).toEqual({ ok: false, reason: "Only the preset that plays can be renamed" });
    for (const name of ["", "Eleven chrs", " Lead", "Lead?", "Läd", 7]) expect(rt.submit(0, { name: "rename", payload: { index: 2, name } }, "human").ok, String(name)).toBe(false);
    rt.submit(0, { name: "pedal", payload: { current: 60 } }, "board");
    expect(rt.submit(0, { name: "rename", payload: { index: 60, name: "Lead" } }, "human")).toEqual({ ok: false, reason: "Factory presets cannot be renamed" });
    expect(JSON.stringify((rt.state as any).commands)).toBe(JSON.stringify(JSON.parse(before).commands));
  });

  it("keeps the other screen from switching while one asks about unsaved changes", () => {
    const { rt } = connected();
    expect(rt.submit(0, { name: "confirm", payload: { from: "board", on: true } }, "board")).toEqual({ ok: true });
    expect(v(rt).confirming).toBe("board");
    expect(rt.view(0)).toEqual(rt.boardView());
    expect(rt.submit(0, { name: "select", payload: { step: 1 } }, "human")).toEqual({ ok: false, reason: "The board is asking about unsaved changes" });
    expect(rt.submit(0, { name: "confirm", payload: { from: "deck", on: true } }, "human")).toMatchObject({ ok: false });
    expect(rt.submit(0, { name: "confirm", payload: { from: "board", on: false } }, "board")).toEqual({ ok: true });
    // the phone asks, then answers "save and switch": the board saves first, then selects, and the question closes
    expect(rt.submit(0, { name: "confirm", payload: { from: "deck", on: true } }, "human")).toEqual({ ok: true });
    expect(rt.submit(0, { name: "confirm", payload: { from: "board", on: true } }, "board")).toMatchObject({ ok: false });
    expect(rt.submit(0, { name: "select", payload: { step: 1, save: true, saveIndex: 2 } }, "human")).toEqual({ ok: true });
    expect(v(rt).commands.map(({ n, ...c }: any) => c)).toEqual([{ kind: "save", index: 2 }, { kind: "select", index: 3 }]);
    expect(v(rt).confirming).toBe(null);
    // the pedal switching by itself makes an open question moot
    rt.submit(0, { name: "confirm", payload: { from: "deck", on: true } }, "human");
    rt.submit(0, { name: "switched", payload: { index: 9 } }, "board");
    expect(v(rt).confirming).toBe(null);
    expect(rt.submit(0, { name: "confirm", payload: { from: "nobody", on: true } }, "human")).toEqual({ ok: false, reason: "Unknown question" });
  });

  it("lets the board take over the question of a phone that is gone, and only then (E-023)", () => {
    const { rt } = connected();
    const view = () => rt.boardView() as any, confirm = (p: object, who: "human" | "board" = "board") => (rt.submit(0, { name: "confirm", payload: p }, who) as any).ok;
    expect(confirm({ from: "deck", on: true, wants: { index: 9 } }, "human")).toBe(true);
    expect(view()).toMatchObject({ confirming: "deck", wants: { index: 9 } });
    expect(confirm({ from: "board", on: true })).toBe(false);
    expect(confirm({ from: "board", on: true, takeOver: true })).toBe(true);
    expect(view()).toMatchObject({ confirming: "board", wants: null });
    expect(view().commands).toEqual([]); // nothing is saved or switched by that
    // the phone is back: it can neither answer nor close what the board asks now, nor take it over
    expect((rt.submit(0, { name: "select", payload: { index: 9, save: true, saveIndex: view().pedal.current } }, "human") as any).ok).toBe(false);
    expect(confirm({ from: "deck", on: true, takeOver: true }, "human")).toBe(false);
    confirm({ from: "deck", on: false }, "human");
    expect(view().confirming).toBe("board");
    expect(confirm({ from: "board", on: false })).toBe(true);
    // what the question is about: a preset or a configuration, nothing else
    for (const [wants, kept] of [[{ config: "c1" }, { config: "c1" }], [{ index: 9999 }, null], ["x", null], [undefined, null]] as const) {
      confirm({ from: "deck", on: true, wants }, "human");
      expect(view().wants).toEqual(kept);
      confirm({ from: "deck", on: false }, "human");
      expect(view()).toMatchObject({ confirming: null, wants: null });
    }
  });

  it("saves only the user preset the phone asked about; factory presets are never saved", () => {
    const { rt } = connected();
    rt.submit(0, { name: "confirm", payload: { from: "deck", on: true } }, "human");
    rt.submit(0, { name: "pedal", payload: { current: 6 } }, "board");
    const before = JSON.stringify(rt.state);
    expect(rt.submit(0, { name: "select", payload: { step: 1, save: true, saveIndex: 2 } }, "human")).toEqual({ ok: false, reason: "The question was about another preset: the pedal has switched" });
    expect(rt.submit(0, { name: "select", payload: { step: 1, save: true } }, "human")).toEqual({ ok: false, reason: "Which preset to save is missing" });
    expect(JSON.stringify(rt.state)).toBe(before);
    rt.submit(0, { name: "pedal", payload: { current: 55 } }, "board");
    expect(rt.submit(0, { name: "select", payload: { step: 1, save: true, saveIndex: 55 } }, "human")).toEqual({ ok: false, reason: "Factory presets cannot be saved" });
    // discarding on a factory preset is fine
    expect(rt.submit(0, { name: "select", payload: { step: 1, saveIndex: 55 } }, "human")).toEqual({ ok: true });
    expect(v(rt).commands.map(({ n, ...c }: any) => c)).toEqual([{ kind: "select", index: 56 }]);
  });

  it("keeps configurations: captured on the board, recalled from the phone, one per quick slot and trigger", () => {
    const { rt } = connected();
    expect(rt.submit(0, { name: "capture", payload: { config: config("a", { slot: 0, trigger: 5 }) } }, "board")).toEqual({ ok: true });
    expect(rt.submit(0, { name: "capture", payload: { config: config("b", { slot: 0 }) } }, "board")).toEqual({ ok: true });
    expect(v(rt).configs.map((c: any) => [c.id, c.slot, c.trigger])).toEqual([["a", null, 5], ["b", 0, null]]);
    expect(v(rt).configs[0].tags).toEqual(["Footswitch P06"]);
    expect(rt.submit(0, { name: "edit", payload: { id: "a", name: "Solo", slot: 1 } }, "human")).toEqual({ ok: true });
    expect(rt.submit(0, { name: "apply", payload: { id: "a" } }, "human")).toEqual({ ok: true });
    expect(v(rt).configs[0]).toMatchObject({ id: "a", name: "Solo", slot: 1, tags: ["Quick 2", "Footswitch P06"] });
    expect(v(rt).commands.at(-1)).toMatchObject({ kind: "apply", config: { id: "a", name: "Solo", clone: false } });
    expect(rt.submit(0, { name: "edit", payload: { id: "b", remove: true } }, "human")).toEqual({ ok: true });
    expect(v(rt).configs.map((c: any) => c.id)).toEqual(["a"]);
  });

  it("labels configurations with the pedal's preset names (P and F) for the board and the phone", () => {
    const { rt } = connected();
    rt.submit(0, { name: "capture", payload: { config: config("a", { slot: 2, trigger: 49, preset: 50 }) } }, "board");
    expect(v(rt).configs[0].tags).toEqual(["Quick 3", "Footswitch P50", "on F01"]);
    expect(rt.view(0)).toEqual(rt.boardView());
  });

  it("refuses malformed configurations and edits with words for people", () => {
    const { rt } = connected();
    for (const intent of [
      { name: "capture", payload: { config: { id: "../x", modules: {} } } },
      { name: "capture", payload: { config: config("c", { modules: { "10": snap(true, 1) } }) } },
      { name: "capture", payload: { config: config("c", { modules: { "1": { on: true, effect: 1, values: [1] } } }) } },
      { name: "capture", payload: { config: config("c", { modules: [] , preset: null }) } },
      { name: "capture", payload: { config: config("c", { slot: 8 }) } },
      { name: "capture", payload: { config: config("c", { trigger: 100 }) } },
      { name: "capture", payload: { config: config("c", { clone: "yes" }) } },
      { name: "edit", payload: { id: "nope" } },
      { name: "apply", payload: { id: "nope" } },
      { name: "click", payload: { bpm: 1000 } },
      { name: "dance", payload: null },
    ]) {
      const r = rt.submit(0, intent, "human");
      expect(r.ok, JSON.stringify(intent)).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(/^[A-Z]/);
    }
  });

  it("takes the table's configurations once, keeping the ones made before, and keeps them when the seat changes hands (E-012)", () => {
    const { rt } = connected();
    const ids = () => v(rt).configs.map((c: any) => [c.id, c.slot, c.trigger]);
    rt.submit(0, { name: "capture", payload: { config: config("new", { slot: 2 }) } }, "board");
    expect(rt.submit(0, { name: "configs", payload: { list: [config("table-a", { slot: 2, trigger: 7 }), config("new"), { bad: true }] } }, "board")).toEqual({ ok: true });
    expect(v(rt).synced).toBe(true);
    expect(ids()).toEqual([["new", 2, null], ["table-a", null, 7]]);
    rt.submit(0, { name: "configs", payload: { list: [config("late")] } }, "board");
    expect(ids()).toHaveLength(2);
    rt.submit(0, { name: "apply", payload: { id: "new" } }, "human");
    rt.seatChanged({ seat: 0, playerId: "p9", name: "Zoe", kind: "human", edge: "south" });
    const st = rt.state as any;
    expect(st).toMatchObject({ player: "Zoe", synced: true, commands: [], confirming: null, stats: { recalls: 0, applied: 0, switched: 0, captured: 0, controls: 0 } });
    expect(st.configs.map((c: any) => c.id)).toEqual(["new", "table-a"]);
    // numbering goes on (the board skips done ones)
    rt.submit(0, { name: "select", payload: { index: 7 } }, "human");
    expect(st.nextCommand).toBe(2);
    expect((rt.state as any).commands[0].n).toBe(2);
  });

  it("replaces every configuration with a file's, settling slots and footswitches, and refuses a file of nothing usable", () => {
    const { rt } = connected();
    rt.submit(0, { name: "capture", payload: { config: config("old", { slot: 0 }) } }, "board");
    const list = [config("a", { slot: 2, trigger: 5 }), config("b", { slot: 2 }), config("a"), { id: "bad id!" }];
    expect(rt.submit(0, { name: "configs", payload: { list, replace: true } }, "board")).toEqual({ ok: true });
    expect(v(rt).configs.map((c: any) => [c.id, c.slot, c.trigger])).toEqual([["a", null, 5], ["b", 2, null]]);
    const before = JSON.stringify(rt.state);
    expect(rt.submit(0, { name: "configs", payload: { list: [{ id: "x" }], replace: true } }, "board")).toEqual({ ok: false, reason: "The file holds no configurations this game can use" });
    expect(rt.submit(0, { name: "configs", payload: { list: [], replace: true } }, "board")).toEqual({ ok: false, reason: "The file holds no configurations" });
    for (const payload of [{ replace: true }, { list: "a", replace: true }]) {
      expect(rt.submit(0, { name: "configs", payload }, "board")).toEqual({ ok: false, reason: "That is not a list of configurations" });
    }
    expect(JSON.stringify(rt.state)).toBe(before);
  });

  it("counts the pedal's own preset changes and the configurations they applied", () => {
    const { rt } = connected();
    rt.submit(0, { name: "pedal", payload: { dirty: true } }, "board");
    rt.submit(0, { name: "capture", payload: { config: config("a", { trigger: 9 }) } }, "board");
    expect(rt.submit(0, { name: "switched", payload: { index: 9, config: "a" } }, "board")).toEqual({ ok: true });
    expect(rt.submit(0, { name: "switched", payload: { index: 10 } }, "board")).toEqual({ ok: true });
    expect(rt.submit(0, { name: "switched", payload: { index: 100 } }, "board")).toMatchObject({ ok: false });
    expect(v(rt).pedal).toMatchObject({ current: 10, dirty: false });
    expect((rt.state as any).stats).toMatchObject({ switched: 2, applied: 1 });
  });

  it("keeps the unsaved changes a configuration applied by the pedal's own switch leaves", () => {
    const { rt } = connected();
    rt.submit(0, { name: "capture", payload: { config: config("a", { trigger: 9 }) } }, "board");
    // the board applied the configuration, then says the preset has unsaved changes now
    expect(rt.submit(0, { name: "switched", payload: { index: 9, config: "a", dirty: true } }, "board")).toEqual({ ok: true });
    expect(v(rt).pedal).toMatchObject({ current: 9, dirty: true });
    // the phone sees them: its switch offers to save first, and only for P10
    rt.submit(0, { name: "confirm", payload: { from: "deck", on: true } }, "human");
    expect(rt.submit(0, { name: "select", payload: { step: 1, save: true, saveIndex: 9 } }, "human")).toEqual({ ok: true });
    expect(v(rt).commands.map(({ n, ...c }: any) => c)).toEqual([{ kind: "save", index: 9 }, { kind: "select", index: 10 }]);
    expect(rt.submit(0, { name: "switched", payload: { index: 12, dirty: false } }, "board")).toEqual({ ok: true });
    expect(v(rt).pedal.dirty).toBe(false);
    const before = JSON.stringify(rt.state);
    expect(rt.submit(0, { name: "switched", payload: { index: 13, dirty: "yes" } }, "board")).toEqual({ ok: false, reason: "Unknown state of unsaved changes" });
    expect(JSON.stringify(rt.state)).toBe(before);
  });

  it("gives a beat count out of range its own reason", () => {
    const { rt } = connected();
    const before = JSON.stringify(rt.state);
    for (const beats of [0, 13, 2.5, "4"]) expect(rt.submit(0, { name: "click", payload: { beats } }, "human")).toEqual({ ok: false, reason: "A bar has 1 to 12 beats" });
    expect(rt.submit(0, { name: "click", payload: { bpm: 20, beats: 4 } }, "human")).toEqual({ ok: false, reason: "That tempo is out of range (30 to 300 BPM)" });
    expect(JSON.stringify(rt.state)).toBe(before);
    expect(rt.submit(0, { name: "click", payload: { beats: 12 } }, "human")).toEqual({ ok: true });
    expect(v(rt).click.beats).toBe(12);
  });

  it("on an exchange keeps the board's open question, drops the phone's, and counts the new player's minutes from then", () => {
    const { rt, clock } = connected();
    rt.submit(0, { name: "confirm", payload: { from: "board", on: true } }, "board");
    wait(clock, 10 * 60_000);
    rt.seatChanged({ seat: 0, playerId: "p9", name: "Zoe", kind: "human", edge: "south" });
    // the board still asks: the new phone may not switch meanwhile
    expect(v(rt).confirming).toBe("board");
    expect(rt.submit(0, { name: "select", payload: { step: 1 } }, "human")).toEqual({ ok: false, reason: "The board is asking about unsaved changes" });
    rt.submit(0, { name: "confirm", payload: { from: "board", on: false } }, "board");
    // the last phone's question goes with it
    rt.submit(0, { name: "confirm", payload: { from: "deck", on: true } }, "human");
    rt.seatChanged({ seat: 0, playerId: "p8", name: "Yan", kind: "human", edge: "south" });
    expect(v(rt).confirming).toBe(null);
    wait(clock, 3 * 60_000);
    rt.submit(0, { name: "capture", payload: { config: config("t", { trigger: 4 }) } }, "board");
    rt.submit(0, { name: "switched", payload: { index: 4, config: "t", dirty: true } }, "board");
    rt.submit(0, { name: "switched", payload: { index: 5 } }, "board");
    expect(rt.submit(0, { name: "finish", payload: {} }, "human")).toEqual({ ok: true });
    const over = game.def.isOver(rt.state) as any;
    expect(over.text).toBe("Yan played for three minutes and had one configuration applied by the footswitches and saved one new configuration.");
    expect(over.highlights).toMatchObject({ minutes: 3, applied: 1, switched: 2 });
    // the footswitches' column counts the configurations they applied, as the text does
    expect(over.table).toEqual({ columns: ["Player", "Recalls", "Footswitch", "Minutes"], rows: [["Yan", 0, 1, 3]] });
    expect(replaysExactly(game, rt)).toBe(true);
  });

  it("gives board and phone the click's tempo: the preset's when following the pedal, else its own", () => {
    const { rt } = connected();
    rt.submit(0, { name: "click", payload: { bpm: 96, follow: true } }, "human");
    expect(v(rt).tempo).toBe(120);
    rt.submit(0, { name: "pedal", payload: { bpm: 250 } }, "board");
    expect(rt.submit(0, { name: "click", payload: { on: true } }, "human")).toEqual({ ok: true });
    expect(v(rt)).toMatchObject({ click: { on: true, follow: true, run: 1 }, tempo: 250 });
    rt.submit(0, { name: "click", payload: { follow: false } }, "human");
    expect(v(rt).tempo).toBe(96);
    expect(v(rt).quickSlots).toBe(8);
  });

  it("ends on Finish with a summary, stops the click, and replays exactly", () => {
    const { rt, clock } = connected();
    rt.submit(0, { name: "capture", payload: { config: config("a", { slot: 0 }) } }, "board");
    rt.submit(0, { name: "click", payload: { on: true } }, "human");
    rt.submit(0, { name: "control", payload: { control: "drumPlaying", value: true } }, "human");
    wait(clock, 4 * 60_000);
    rt.submit(0, { name: "apply", payload: { id: "a" } }, "human");
    rt.submit(0, { name: "apply", payload: { id: "a" } }, "human");
    wait(clock, 60_000);
    expect(rt.submit(0, { name: "finish", payload: {} }, "human")).toEqual({ ok: true });
    expect(rt.over).toBe(true);
    const over = game.def.isOver(rt.state) as any;
    expect(over.text).toBe("Ann played for five minutes and recalled two configurations from the phone and saved one new configuration.");
    expect(over.highlights).toMatchObject({ minutes: 5, recalls: 2, captured: 1, controls: 1 });
    expect(v(rt).click.on).toBe(false);
    expect(replaysExactly(game, rt)).toBe(true);
  });
});

describe("what the rules share with the protocol library", () => {
  it("labels presets and checks names as the library does (tables get only games/, E-022)", async () => {
    const rules = await import("../games/smartbox/assets/presets.js");
    for (let i = 0; i < PRESET_COUNT; i++) expect(rules.presetLabel(i)).toBe(presetLabel(i));
    const samples = ["A", "Lead 2", "0123456789", "01234567890", "", " x", "x ", "a\"b", "a$b", "a?b", "a^b", "a`b", "a|b", "a~b", "Läd", "a\tb", "{}[]<>"];
    for (let c = 0; c < 128; c++) samples.push(`a${String.fromCharCode(c)}`);
    for (const s of samples) expect(rules.isValidName(s), JSON.stringify(s)).toBe(isValidName(s));
    expect(rules.isValidName(5)).toBe(false);
  });
});
