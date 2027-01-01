// The protocol library (src/smartbox/, as the board uses it through assets/smartbox.js) against the simulated pedal
// of the browser checks (scripts/e2e/fake_midi.mjs: the library's own SimulatedPedal behind fake WebMIDI ports), in
// Node, with the game's catalogue: connecting as the board does, everything the board and the phone ask the pedal
// for, a configuration put back on another preset, the pedal's own preset change, unplugging, and that nothing on the
// never-send list or outside the allow-list ever reaches the pedal. Keeps the simulation, the library and the
// game's helpers honest with each other without a browser.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installFakeMidi } from "../scripts/e2e/fake_midi.mjs";
import {
  CLONE_MODULE, SUPPORTED_FIRMWARE, applyModules, catalog, chainOf, connectWebMidi, effectOf, effectsOf, formatParam, governs, isOn,
  moveInChain, rangeOf, snap, snapModule, usesClone, type Live,
} from "../src/smartbox/index.ts";

type Fake = ReturnType<typeof installFakeMidi>;
const win = () => ({ navigator: {} as any });
let fake: Fake;
let client: any;
let close: () => Promise<void>;
const reports: string[] = [];

beforeAll(async () => {
  const w = win();
  fake = installFakeMidi(w);
  const c = await connectWebMidi({ navigator: w.navigator, client: { catalog }, settle: 10 });
  client = c.client;
  close = c.close;
  client.on("report", (r: { type: string }) => reports.push(r.type));
});
afterAll(() => close?.());

const live = async (): Promise<Live> => (await client.readLive()).live;

describe("the library against the simulated pedal, through fake WebMIDI", () => {
  it("connects as the board does: the four reads of a connection and nothing else", async () => {
    const all = await client.readAll();
    expect(all.index).toBe(2);
    expect(all.settings.firmwareText).toBe("V1.0.5");
    expect(SUPPORTED_FIRMWARE).toContain(all.settings.firmwareText);
    expect(all.names.slice(0, 3)).toEqual(["User 01", "User 02", "User 03"]);
    expect(all.names[50]).toBe("Sim 01");
    expect(chainOf(all.live)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    const sent = fake.pedal.received.map((r: any) => (r.bytes[0] << 8) | r.bytes[1]);
    expect(new Set(sent)).toEqual(new Set([0x1243, 0x1241, 0x1210, 0x1240]));
  });

  it("selects a preset, switches a module, chooses an effect and sets a value, each read back", async () => {
    await client.selectPreset(5);
    expect(fake.pedal.current).toBe(5);
    let l = await live();
    const on = isOn(l, 1);
    await client.setModule(1, !on);
    expect(isOn(await live(), 1)).toBe(!on);
    const amp = effectsOf(3);
    const target = amp.find((e) => e.id !== l.effects[3])!;
    await client.setEffect(3, target.id);
    l = await live();
    expect(l.effects[3]).toBe(target.id);
    const p = target.params.find((x) => x.kind !== "toggle")!;
    const r = rangeOf(l, 3, p);
    const v = snap(r.min + (r.max - r.min) * 0.7, r);
    const res = await client.setParameter(3, p.id, v);
    expect(res.clamped).toBe(false);
    expect(formatParam(res.live, 3, p)).toBe(formatParam(res.live, 3, p, v));
  });

  it("turns a delay's Sync on: its time becomes a note division, as the board shows it", async () => {
    const delay = effectsOf(7).find((e) => e.params.some((p) => governs(7, e.id, p)))!;
    await client.setEffect(7, delay.id);
    const sw = delay.params.find((p) => governs(7, delay.id, p))!;
    const time = governs(7, delay.id, sw)!;
    const { live: l } = await client.setSynced(7, time.id, { sync: true });
    expect(rangeOf(l, 7, time)).toMatchObject({ min: 0, max: 10, synced: true });
    expect(formatParam(l, 7, time)).toBe("1/4");
    const { live: back } = await client.setSynced(7, time.id, { sync: false });
    expect(rangeOf(back, 7, time).synced).toBe(false);
  });

  it("moves a module, and the DRV-AMP-IR-EQ block as one, along the chain", async () => {
    let l = await live();
    const next = moveInChain(l.chain, 7, -1)!;
    await client.setChain(next);
    l = await live();
    expect(chainOf(l)).toEqual([0, 1, 2, 3, 4, 5, 7, 6, 8]);
    await client.setChain(moveInChain(l.chain, 3, -1)!);
    expect(chainOf(await live())).toEqual([0, 2, 3, 4, 5, 1, 7, 6, 8]);
    expect(moveInChain((await live()).chain, 0, -1)).toBeNull();
    expect(moveInChain((await live()).chain, 8, 1)).toBeNull();
  });

  it("sets the preset's volume and tempo, and a tap tempo from two taps", async () => {
    await client.setPresetVolume(42);
    await client.setTempo(133);
    let l = await live();
    expect([l.volume, l.bpm]).toEqual([42, 133]);
    await client.tapTempo();
    await new Promise((r) => setTimeout(r, 500));
    await client.tapTempo();
    await new Promise((r) => setTimeout(r, 120));
    l = await live();
    expect(l.bpm).toBeGreaterThanOrEqual(110);
    expect(l.bpm).toBeLessThanOrEqual(125);
  });

  it("puts a configuration back on another preset: effects, Sync, values and switches equal (E-007)", async () => {
    // a sound on P06, with a synced delay and a value off its default
    let l = await live();
    const delay = effectsOf(7).find((e) => e.params.some((p) => governs(7, e.id, p)))!;
    await client.setEffect(7, delay.id);
    const time = governs(7, delay.id, delay.params.find((p) => governs(7, delay.id, p))!)!;
    await client.setSynced(7, time.id, { sync: true, value: 7 });
    await client.setModule(7, true);
    l = await live();
    const keep = [1, 3, 7];
    const mods = Object.fromEntries(keep.map((m) => [String(m), snapModule(l, m)]));
    await client.selectPreset(9);
    const after = (await applyModules(client, mods, false))!;
    for (const m of keep) {
      expect(after.effects[m], `module ${m}`).toBe(mods[m].effect);
      expect(isOn(after, m), `module ${m}`).toBe(mods[m].on);
      for (const p of effectOf(m, mods[m].effect)!.params) expect(Math.fround(after.values[m][p.id]), `module ${m} ${p.name}`).toBe(Math.fround(mods[m].values[p.id]));
    }
    expect(formatParam(after, 7, time)).toBe("1/8");
  });

  it("puts a Clone configuration back: the AMP's side, then the Clone's effect", async () => {
    await client.setAmpMode(true);
    let l = await live();
    expect(usesClone(l)).toBe(true);
    const clone = effectsOf(CLONE_MODULE).find((e) => e.id !== l.effects[CLONE_MODULE])!;
    await client.setEffect(CLONE_MODULE, clone.id);
    l = await live();
    const mods = { "3": snapModule(l, 3), "9": snapModule(l, CLONE_MODULE) };
    await client.selectPreset(10);
    await client.setAmpMode(false);
    const after = (await applyModules(client, mods, true))!;
    expect(usesClone(after)).toBe(true);
    expect(after.effects[CLONE_MODULE]).toBe(clone.id);
    // for another preset than the one that plays: nothing is written (E-021)
    const writes = () => fake.pedal.received.filter((r: any) => r.bytes[0] === 0x11).length, before = writes();
    expect(await applyModules(client, mods, false, 11)).toBeNull();
    expect(writes()).toBe(before);
  });

  it("sends the drums, tuner and looper by control change; the pedal reports none of them", async () => {
    const before = reports.length;
    await client.setDrumEditor(true);
    await client.setDrumRhythm(7);
    await client.setDrumVolume(60);
    await client.setDrumPlaying(true);
    expect(fake.pedal.drums).toEqual({ editorOpen: true, playing: true, rhythm: 7, volume: 60 });
    expect(client.shadow.drums).toEqual({ editorOpen: true, playing: true, rhythm: 7, volume: 60 });
    await client.setDrumPlaying(false);
    await client.setTuner(true);
    await client.setTuner(false);
    await client.setLooperScreen(true);
    await client.looperRecord();
    await client.looperPlay();
    await client.looperStop();
    expect(fake.pedal.looper.state).toBe("stopped");
    await expect(client.looperDelete()).rejects.toThrow();
    expect(fake.pedal.looper.state).toBe("stopped");
    await client.looperDelete({ confirm: true });
    expect(fake.pedal.looper.state).toBe("empty");
    await client.setLooperRecordVolume(40);
    await client.setLooperPlayVolume(100);
    await expect(client.setLooperPlacement("pre")).rejects.toThrow(/confirm/); // it empties the looper
    await client.setLooperPlacement("pre", { confirm: true });
    expect(fake.pedal.looper).toMatchObject({ recordVolume: 40, playVolume: 100, placement: "pre" });
    expect(client.shadow.looper).toEqual({ lastSent: "delete", recordVolume: 40, playVolume: 100, placement: "pre" });
    expect(reports.slice(before)).toEqual([]);
    expect(fake.controls().map(([n]: number[]) => n)).toEqual(expect.arrayContaining([92, 93, 94, 95, 58, 59, 60, 62, 64, 65, 66, 67]));
  });

  it("saves and renames only with confirm, and only the current user preset", async () => {
    await client.selectPreset(4);
    await client.setModule(2, !isOn(await live(), 2));
    await expect(client.savePreset(4, "User 05")).rejects.toThrow();
    await expect(client.savePreset(6, "User 07", { confirm: true })).rejects.toThrow(/current preset/);
    const saved = await client.savePreset(4, "User 05", { confirm: true });
    expect(saved.name).toBe("User 05");
    await expect(client.renamePreset(4, "Lead")).rejects.toThrow();
    const renamed = await client.renamePreset(4, "Lead", { confirm: true });
    expect(renamed.names[4]).toBe("Lead");
  });

  it("follows a preset chosen on the pedal itself", async () => {
    const seen: number[] = [];
    const off = client.on("presetSelected", (r: { index: number }) => seen.push(r.index));
    fake.press(12);
    await new Promise((r) => setTimeout(r, 200));
    off();
    expect(seen).toEqual([12]);
    expect(client.shadow.currentPreset).toBe(12);
  });

  it("never sent anything on the never-send list or outside the allow-list, nor broke the client rules", () => {
    expect(fake.pedal.dangerous).toEqual([]);
    expect(fake.pedal.rejected).toEqual([]);
    expect(fake.pedal.ruleBreaks).toEqual([]);
  });
});

describe("the fake WebMIDI's other cases", () => {
  it("unplugging removes the ports and says so; plugging in brings them back", async () => {
    const w = win();
    const f = installFakeMidi(w);
    const access = await w.navigator.requestMIDIAccess({ sysex: true });
    const changes: string[] = [];
    access.addEventListener("statechange", (e: any) => changes.push(e.port.state));
    expect(access.inputs.size).toBe(1);
    f.unplug();
    expect([access.inputs.size, access.outputs.size]).toEqual([0, 0]);
    f.plug();
    expect(access.outputs.size).toBe(1);
    expect(changes).toEqual(["disconnected", "disconnected", "connected", "connected"]);
  });

  it("a browser that does not allow MIDI with System Exclusive refuses, as Chrome does", async () => {
    const w = win();
    installFakeMidi(w, { permission: "denied" });
    expect((await w.navigator.permissions.query({ name: "midi", sysex: true })).state).toBe("denied");
    await expect(w.navigator.requestMIDIAccess({ sysex: true })).rejects.toMatchObject({ name: "NotAllowedError" });
  });

  it("another firmware reads as another version", async () => {
    const w = win();
    installFakeMidi(w, { firmware: "other" });
    const { client: c, close: done } = await connectWebMidi({ navigator: w.navigator, client: { catalog }, settle: 0 });
    const s = await c.readSettings();
    expect(s.firmwareText).toBe("V1.0.6");
    expect(SUPPORTED_FIRMWARE).not.toContain(s.firmwareText);
    await done();
  });
});
