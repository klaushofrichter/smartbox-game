// Smart Box: remote control for a SONICAKE Smart Box (QME-20) connected to the table, for one player (decisions
// E-001..). The pedal is driven by the table's own board over WebMIDI (board.js); these rules only keep what the
// table shares: the pedal's state as the board reports it, the configurations (kept by the table between games), the
// commands the phone asks the board to carry out, and the table's click track. No chance and no secrets: every view
// is the same.
import { count, defineGame, list, type GameContext, type SeatInfo, type StepDescription, type StepInfo } from "@game-table/sdk";
import { PRESETS, USER_PRESETS, isValidName, presetLabel } from "./assets/presets.js";

/** One module as the pedal holds it: switch, effect number and its eight parameter values. */
export interface ModuleSnap {
  on: boolean;
  effect: number;
  values: number[];
}

/**
 * A configuration: named modules on top of a preset, recalled from a quick slot on the phone or applied when the
 * pedal's footswitch selects the trigger preset (E-007).
 */
export interface Config {
  id: string;
  name: string;
  /** Quick slot on the phone, 0..7, or null. */
  slot: number | null;
  /** Preset (0..99) whose selection on the pedal applies this configuration, or null. */
  trigger: number | null;
  /** Preset (0..99) to select first, or null to change the current one. */
  preset: number | null;
  /** Module ("0".."9", 9 = the AMP's Clone side) → its state. */
  modules: Record<string, ModuleSnap>;
  /** The AMP plays Clone (true) or its amp models (false); null: as it is. */
  clone: boolean | null;
}

/** What the phone may ask the board to send by control change or as a preset value (E-008, E-009). */
export type ControlName =
  | "drumEditor" | "drumPlaying" | "drumRhythm" | "drumVolume" | "tempo" | "presetVolume"
  | "tuner" | "looperScreen" | "looperRecord" | "looperPlay" | "looperStop" | "looperDelete"
  | "looperRecordVolume" | "looperPlayVolume" | "looperPlacement";

/**
 * Something the board does on the pedal for the phone, numbered so the board does each once (E-003). A save or a
 * rename names the preset the phone asked about, and the board writes only while that one plays.
 */
export type NewCommand =
  | { kind: "select"; index: number }
  | { kind: "apply"; config: Config }
  | { kind: "save"; index: number }
  | { kind: "rename"; index: number; name: string }
  | { kind: "control"; control: ControlName; value: number | boolean | string | null };
export type Command = NewCommand & { n: number };

/** Where a "save unsaved changes before switching?" question is open: the other screen may not switch meanwhile. */
export type Confirming = "board" | "deck" | null;
/** What the phone's question is about, so that the board can ask it in the phone's place (E-023): a preset, or a configuration on another one. */
export type Wanted = { index: number } | { config: string } | null;

/** The pedal as the board reports it. */
export interface Pedal {
  connected: boolean;
  /** What the board says about the connection, for the phone ("Connected", "Tap Connect pedal on the board", …). */
  text: string;
  /** Firmware as the pedal reports it ("V1.0.5"), "" until known. */
  firmware: string;
  /** Current preset, 0..99 (P01-P50, F01-F50), null until known. */
  current: number | null;
  /** Names of the 100 presets ("" until known). */
  names: string[];
  /** The nine modules in signal order. */
  chain: number[];
  /** The ten modules (9 = Clone) as the pedal plays them now. */
  modules: ModuleSnap[];
  /** The AMP plays a Clone. */
  clone: boolean;
  volume: number | null;
  bpm: number | null;
  /** Unsaved changes: known yes, known no, or not known (null; the pedal says so only when it changes). */
  dirty: boolean | null;
}

/** What the board last sent for what the pedal never reports (drums, tuner, looper): "as last sent", null = not yet. */
export interface Controls {
  drumEditor: boolean | null;
  drumPlaying: boolean | null;
  drumRhythm: number | null;
  drumVolume: number | null;
  tuner: boolean | null;
  looperScreen: boolean | null;
  looper: "record" | "play" | "stop" | "delete" | null;
  looperRecordVolume: number | null;
  looperPlayVolume: number | null;
  looperPlacement: "pre" | "post" | null;
}

/** The table's own click track, played by the board's speakers. */
export interface Click {
  on: boolean;
  bpm: number;
  /** Follow the pedal's tempo (the preset's, which the drums play at). */
  follow: boolean;
  /** Beats per bar (the first is accented). */
  beats: number;
  /** Counts starts, so the board restarts the bar on a new start. */
  run: number;
}

export interface State {
  player: string;
  seat: number;
  done: boolean;
  endedAt: number | null;
  pedal: Pedal;
  controls: Controls;
  configs: Config[];
  /** The table's configurations have come (brought by the board, E-012). */
  synced: boolean;
  commands: Command[];
  nextCommand: number;
  click: Click;
  /** For the summary. */
  stats: { recalls: number; applied: number; switched: number; captured: number; controls: number };
  /** An open "save before switching?" question. */
  confirming: Confirming;
  /** While the phone asks: what for. */
  wants: Wanted;
  /** Game time when the player now in the seat took it (0, or an exchange): the summary counts their minutes from it. */
  since: number;
}

const MODULES = 10;
const CHAIN = 9;
const SLOTS = 8;
const QUICK_SLOTS = 8;
const MAX_CONFIGS = 32;
const MAX_COMMANDS = 16;
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "");
const int = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
/** An optional field: null when absent, the number when valid, false when present but invalid. */
const nullable = (v: unknown, lo: number, hi: number): number | null | false => (v === null || v === undefined ? null : int(v, lo, hi) ?? false);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

function module(v: unknown): ModuleSnap | null {
  const m = v as Partial<ModuleSnap> | null;
  if (!m || typeof m.on !== "boolean" || int(m.effect, 0, 0xffffffff) === null || !Array.isArray(m.values) || m.values.length !== SLOTS) return null;
  if (!m.values.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 1e6)) return null;
  return { on: m.on, effect: m.effect!, values: [...m.values] };
}

/** A configuration from the board or a file, checked field by field; null if it is not one. */
function parseConfig(v: unknown): Config | null {
  const c = v as Record<string, unknown> | null;
  if (!c || typeof c !== "object" || typeof c.id !== "string" || !ID.test(c.id)) return null;
  const modules: Record<string, ModuleSnap> = {};
  const src = (c.modules ?? {}) as Record<string, unknown>;
  if (typeof src !== "object" || Array.isArray(src)) return null;
  for (const [k, m] of Object.entries(src)) {
    const slot = int(Number(k), 0, MODULES - 1);
    const snap = module(m);
    if (slot === null || !snap || String(slot) !== k) return null;
    modules[k] = snap;
  }
  const slot = nullable(c.slot, 0, QUICK_SLOTS - 1), trigger = nullable(c.trigger, 0, PRESETS - 1), preset = nullable(c.preset, 0, PRESETS - 1);
  if (slot === false || trigger === false || preset === false) return null;
  if (c.clone !== undefined && c.clone !== null && typeof c.clone !== "boolean") return null;
  if (!Object.keys(modules).length && preset === null) return null;
  return { id: c.id, name: text(c.name, 24) || "Configuration", slot, trigger, preset, modules, clone: typeof c.clone === "boolean" ? c.clone : null };
}

/** Quick slots and triggers belong to one configuration each: the newest one takes them. */
function settle(configs: Config[], newest: Config): Config[] {
  return configs.map((c) =>
    c.id === newest.id
      ? newest
      : { ...c, slot: newest.slot !== null && c.slot === newest.slot ? null : c.slot, trigger: newest.trigger !== null && c.trigger === newest.trigger ? null : c.trigger },
  );
}

const BOARD_ASKS = "The board is asking about unsaved changes";
const NOT_CONNECTED = "The pedal is not connected";

/**
 * The phone's answer to its own question: the question closes, and with `save` the board first stores the preset it
 * asked about (a "save" command before the switch). `saveIndex` names that preset, and a save needs it; an answer
 * about one that no longer plays is refused.
 */
function answered(state: State, p: Record<string, unknown>): State | { reject: string } {
  if (p.save === true && !("saveIndex" in p)) return { reject: "Which preset to save is missing" };
  const index = "saveIndex" in p ? int(p.saveIndex, 0, PRESETS - 1) : state.pedal.current;
  if (index === null || index !== state.pedal.current) return { reject: "The question was about another preset: the pedal has switched" };
  if (p.save === true && index >= USER_PRESETS) return { reject: "Factory presets cannot be saved" };
  const s = state.confirming === "deck" ? { ...state, confirming: null, wants: null } : state;
  return p.save === true ? queue(s, { kind: "save", index }) : s;
}

/** What the phone says its question is about; null for anything else. */
function wanted(v: unknown): Wanted {
  const w = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const index = int(w.index, 0, PRESETS - 1);
  return index !== null ? { index } : typeof w.config === "string" ? { config: w.config.slice(0, 40) } : null;
}

function queue(state: State, cmd: NewCommand): State {
  const n = state.nextCommand;
  return { ...state, nextCommand: n + 1, commands: [...state.commands, { ...cmd, n }].slice(-MAX_COMMANDS) };
}

function emptyPedal(): Pedal {
  return { connected: false, text: "", firmware: "", current: null, names: Array(PRESETS).fill(""), chain: [], modules: [], clone: false, volume: null, bpm: null, dirty: null };
}

function emptyControls(): Controls {
  return { drumEditor: null, drumPlaying: null, drumRhythm: null, drumVolume: null, tuner: null, looperScreen: null, looper: null, looperRecordVolume: null, looperPlayVolume: null, looperPlacement: null };
}

/** What the board last sent for the drums, tuner and looper, each checked; a field left out keeps its value. */
function controlsPatch(now: Controls, v: unknown): Controls | null {
  const c = v as Record<string, unknown> | null;
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const next: Controls = { ...now };
  const b = (k: "drumEditor" | "drumPlaying" | "tuner" | "looperScreen") => {
    if (k in c) next[k] = c[k] === null ? null : bool(c[k]) ?? next[k];
  };
  const n = (k: "drumRhythm" | "drumVolume" | "looperRecordVolume" | "looperPlayVolume", hi: number) => {
    if (k in c) next[k] = c[k] === null ? null : int(c[k], 0, hi) ?? next[k];
  };
  b("drumEditor"), b("drumPlaying"), b("tuner"), b("looperScreen");
  n("drumRhythm", 9), n("drumVolume", 100), n("looperRecordVolume", 100), n("looperPlayVolume", 100);
  if ("looper" in c) next.looper = c.looper === null || ["record", "play", "stop", "delete"].includes(c.looper as string) ? (c.looper as Controls["looper"]) : next.looper;
  if ("looperPlacement" in c) next.looperPlacement = c.looperPlacement === null || c.looperPlacement === "pre" || c.looperPlacement === "post" ? (c.looperPlacement as Controls["looperPlacement"]) : next.looperPlacement;
  return next;
}

/** A report from the board about the pedal: only the fields it sends, each checked. */
function pedalPatch(state: State, p: Record<string, unknown>): Pedal | { reject: string } {
  const next: Pedal = { ...state.pedal };
  if ("connected" in p) {
    if (typeof p.connected !== "boolean") return { reject: "Unknown connection state" };
    next.connected = p.connected;
  }
  if ("text" in p) next.text = text(p.text, 300);
  if ("firmware" in p) next.firmware = text(p.firmware, 16);
  if ("current" in p) {
    const c = p.current === null ? null : int(p.current, 0, PRESETS - 1);
    if (c === null && p.current !== null) return { reject: "That is not a preset of the Smart Box" };
    next.current = c;
  }
  if ("names" in p) {
    if (!Array.isArray(p.names) || p.names.length !== PRESETS) return { reject: "The preset list is incomplete" };
    next.names = p.names.map((n) => text(n, 16));
  }
  if ("modules" in p) {
    const mods = Array.isArray(p.modules) ? p.modules.map(module) : [];
    if (mods.length !== MODULES || mods.some((m) => !m)) return { reject: "The modules are incomplete" };
    next.modules = mods as ModuleSnap[];
  }
  if ("chain" in p) {
    const chain = Array.isArray(p.chain) ? p.chain : [];
    if (chain.length !== CHAIN || new Set(chain).size !== CHAIN || !chain.every((m) => int(m, 0, CHAIN - 1) !== null)) return { reject: "The signal chain is incomplete" };
    next.chain = [...chain] as number[];
  }
  if ("clone" in p) next.clone = p.clone === true;
  if ("volume" in p) next.volume = p.volume === null ? null : int(p.volume, 0, 100);
  if ("bpm" in p) next.bpm = p.bpm === null ? null : int(p.bpm, 40, 260);
  if ("dirty" in p) next.dirty = p.dirty === null ? null : p.dirty === true;
  return next;
}

/** A control the phone asks for, checked: the value it sends, or a reason. */
function control(p: Record<string, unknown>): { control: ControlName; value: number | boolean | string | null } | { reject: string } {
  const name = p.control as ControlName;
  const v = p.value;
  const range = (lo: number, hi: number, what: string) => (int(v, lo, hi) === null ? { reject: `${what} goes from ${lo} to ${hi}` } : { control: name, value: v as number });
  const onOff = () => (typeof v === "boolean" ? { control: name, value: v } : { reject: "On or off?" });
  switch (name) {
    case "drumEditor":
    case "drumPlaying":
    case "tuner":
    case "looperScreen":
      return onOff();
    case "drumRhythm":
      return range(0, 9, "The metronome type");
    case "drumVolume":
    case "looperRecordVolume":
    case "looperPlayVolume":
    case "presetVolume":
      return range(0, 100, "The volume");
    case "tempo":
      return range(40, 260, "The tempo");
    case "looperRecord":
    case "looperPlay":
    case "looperStop":
      return { control: name, value: null };
    case "looperDelete":
      // the loop cannot be brought back: the phone asks first and says so (E-009)
      return p.confirmed === true ? { control: name, value: null } : { reject: "Deleting the loop asks first" };
    case "looperPlacement":
      // changing Pre/Post empties the looper on the pedal: asked first too
      if (v !== "pre" && v !== "post") return { reject: "Pre or Post?" };
      return p.confirmed === true ? { control: name, value: v } : { reject: "Changing Pre/Post asks first: it empties the looper" };
    default:
      return { reject: "The pedal has no such control" };
  }
}

/** How a configuration is labelled on the board and the phone: "Quick 3", "Footswitch P03", "on P03". */
function configTags(c: Config): string[] {
  return [
    c.slot !== null ? `Quick ${c.slot + 1}` : "",
    c.trigger !== null ? `Footswitch ${presetLabel(c.trigger)}` : "",
    c.preset !== null ? `on ${presetLabel(c.preset)}` : "",
  ].filter(Boolean);
}

function view(s: State) {
  return {
    seat: s.seat,
    player: s.player,
    done: s.done,
    pedal: s.pedal,
    controls: s.controls,
    configs: s.configs.map((c) => ({ ...c, tags: configTags(c) })),
    synced: s.synced,
    commands: s.commands,
    click: s.click,
    /** The click's tempo now: the pedal's (the preset tempo the drums play at) when following it, else its own. */
    tempo: s.click.follow && s.pedal.bpm ? s.pedal.bpm : s.click.bpm,
    quickSlots: QUICK_SLOTS,
    confirming: s.confirming,
    wants: s.wants,
  };
}

function minutes(s: State) {
  return Math.max(0, Math.round(((s.endedAt ?? 0) - s.since) / 60000));
}

function describeStep(step: StepInfo<State>): StepDescription | null {
  if (step.kind !== "intent" || !step.intent || !step.accepted) return null;
  const p = (step.intent.payload ?? {}) as Record<string, unknown>;
  const after = step.after;
  const at = after.pedal.current;
  switch (step.intent.name) {
    case "select":
      return { text: `${p.save === true ? "saves the preset and " : ""}selects ${at === null ? "a preset" : presetLabel(at)}` };
    case "apply":
      return { text: `recalls ${after.configs.find((c) => c.id === p.id)?.name ?? "a configuration"}` };
    case "capture":
      return { text: `saves the configuration ${after.configs.at(-1)?.name ?? ""}` };
    case "switched":
      return { text: `selects ${at === null ? "a preset" : presetLabel(at)} on the pedal` };
    case "rename":
      return { text: `asks to rename ${presetLabel(Number(p.index))} to ${String(p.name)}` };
    case "control":
      return { text: `sends ${String(p.control)} to the pedal` };
    case "click":
      return { text: after.click.on ? `click at ${after.click.bpm} BPM` : "click off" };
    case "finish":
      return { text: "is done playing" };
    default:
      return null;
  }
}

export default defineGame<State>({
  setup(ctx: GameContext) {
    const me: SeatInfo | undefined = ctx.seats[0];
    return {
      player: me?.name ?? "",
      seat: me?.seat ?? 0,
      done: false,
      endedAt: null,
      pedal: emptyPedal(),
      controls: emptyControls(),
      configs: [],
      synced: false,
      commands: [],
      nextCommand: 1,
      click: { on: false, bpm: 100, follow: true, beats: 4, run: 0 },
      stats: { recalls: 0, applied: 0, switched: 0, captured: 0, controls: 0 },
      confirming: null,
      wants: null,
      since: ctx.now(),
    };
  },

  onIntent(state, _seat, intent, ctx) {
    if (state.done) return { reject: "The session is over" };
    const p = (intent.payload ?? {}) as Record<string, unknown>;
    switch (intent.name) {
      // ---- from the board -------------------------------------------------------------------------------------
      case "pedal": {
        let next = state;
        if ("controls" in p) {
          const controls = controlsPatch(state.controls, p.controls);
          if (!controls) return { reject: "Unknown drum, tuner or looper state" };
          next = { ...next, controls };
        }
        const pedal = pedalPatch(state, p);
        if ("reject" in pedal) return pedal;
        next = { ...next, pedal };
        // only the pedal and the controls can differ here: compare those, not the whole state
        if (JSON.stringify(next.pedal) === JSON.stringify(state.pedal) && JSON.stringify(next.controls) === JSON.stringify(state.controls)) return { state };
        return { state: next };
      }
      case "done": {
        // the board carried out every command up to n
        const n = int(p.n, 1, Number.MAX_SAFE_INTEGER);
        if (n === null) return { reject: "Unknown command" };
        const commands = state.commands.filter((c) => c.n > n);
        return commands.length === state.commands.length ? { state } : { state: { ...state, commands } };
      }
      case "switched": {
        // a footswitch (or the knob) on the pedal selected a preset; the board applied the configuration triggered by it
        const index = int(p.index, 0, PRESETS - 1);
        if (index === null) return { reject: "That is not a preset of the Smart Box" };
        // a configuration applied on top leaves unsaved changes: the board says so (a fresh preset has none)
        if ("dirty" in p && typeof p.dirty !== "boolean") return { reject: "Unknown state of unsaved changes" };
        const dirty = p.dirty === true;
        const applied = typeof p.config === "string" && state.configs.some((c) => c.id === p.config);
        return {
          // (a question about switching is moot: the pedal switched by itself)
          state: {
            ...state,
            confirming: null,
            wants: null,
            pedal: { ...state.pedal, current: index, dirty },
            stats: { ...state.stats, switched: state.stats.switched + 1, applied: state.stats.applied + (applied ? 1 : 0) },
          },
          events: applied ? [{ name: "applied", data: { id: p.config, index } }] : [],
        };
      }
      case "capture": {
        // a new configuration from the board's live modules (E-007)
        if (state.configs.length >= MAX_CONFIGS) return { reject: `At most ${MAX_CONFIGS} configurations; delete one first` };
        const c = parseConfig(p.config);
        if (!c) return { reject: "That is not a configuration" };
        if (state.configs.some((x) => x.id === c.id)) return { reject: "That configuration exists already" };
        return { state: { ...state, configs: settle([...state.configs, c], c), stats: { ...state.stats, captured: state.stats.captured + 1 } } };
      }
      case "configs": {
        // All configurations from a file, loaded on the board: they replace the ones kept, quick slots and
        // footswitches settled newest first. A missing list, or a file of none, would wipe them all: refused.
        if (p.replace === true) {
          if (!Array.isArray(p.list)) return { reject: "That is not a list of configurations" };
          if (!p.list.length) return { reject: "The file holds no configurations" };
          let configs: Config[] = [];
          for (const raw of p.list) {
            const c = parseConfig(raw);
            if (c && !configs.some((x) => x.id === c.id) && configs.length < MAX_CONFIGS) configs = settle([...configs, c], c);
          }
          if (!configs.length) return { reject: "The file holds no configurations this game can use" };
          return { state: { ...state, configs, synced: true } };
        }
        // The table's configurations (its game data, E-012), brought once by the board. Ones made before they came
        // stay (newer).
        if (state.synced) return { state };
        const sent = Array.isArray(p.list) ? p.list : [];
        const configs = [...state.configs];
        for (const raw of sent.slice(0, MAX_CONFIGS)) {
          const c = parseConfig(raw);
          if (c && !configs.some((x) => x.id === c.id) && configs.length < MAX_CONFIGS) {
            configs.push({ ...c, slot: configs.some((x) => x.slot === c.slot) ? null : c.slot, trigger: configs.some((x) => x.trigger === c.trigger) ? null : c.trigger });
          }
        }
        return { state: { ...state, configs, synced: true } };
      }
      // ---- from the board or the phone ------------------------------------------------------------------------
      case "edit": {
        // rename, move to another quick slot or trigger, or delete
        const id = typeof p.id === "string" ? p.id : "";
        const c = state.configs.find((x) => x.id === id);
        if (!c) return { reject: "That configuration is gone" };
        if (p.remove === true) return { state: { ...state, configs: state.configs.filter((x) => x.id !== id) } };
        // a field left out keeps its value; null clears it
        const slot = "slot" in p ? nullable(p.slot, 0, QUICK_SLOTS - 1) : c.slot;
        const trigger = "trigger" in p ? nullable(p.trigger, 0, PRESETS - 1) : c.trigger;
        if (slot === false || trigger === false) return { reject: "That slot does not exist" };
        const next: Config = { ...c, name: "name" in p ? text(p.name, 24) || c.name : c.name, slot, trigger };
        return { state: { ...state, configs: settle(state.configs, next) } };
      }
      case "apply": {
        const c = state.configs.find((x) => x.id === p.id);
        if (!c) return { reject: "That configuration is gone" };
        if (!state.pedal.connected) return { reject: NOT_CONNECTED };
        if (state.confirming === "board") return { reject: BOARD_ASKS };
        const a = answered(state, p);
        if ("reject" in a) return a;
        // (one on another preset selects it first: shown at once, as `select` does, so that the next ▶ counts from it)
        const pedal = c.preset === null || c.preset === state.pedal.current ? state.pedal : { ...state.pedal, current: c.preset, dirty: Object.keys(c.modules).length > 0 };
        const next = queue({ ...a, pedal }, { kind: "apply", config: c });
        return { state: { ...next, stats: { ...state.stats, recalls: state.stats.recalls + 1 } }, events: [{ name: "apply", data: { id: c.id } }] };
      }
      case "select": {
        if (!state.pedal.connected) return { reject: NOT_CONNECTED };
        const index = "index" in p ? int(p.index, 0, PRESETS - 1) : null;
        const step = int(p.step, -PRESETS, PRESETS);
        const now = state.pedal.current;
        const target = index ?? (step !== null && now !== null ? (now + step + PRESETS * 2) % PRESETS : null);
        if (target === null) return { reject: "That is not a preset of the Smart Box" };
        if (state.confirming === "board") return { reject: BOARD_ASKS };
        const a = answered(state, p);
        if ("reject" in a) return a;
        return { state: queue({ ...a, pedal: { ...state.pedal, current: target, dirty: false } }, { kind: "select", index: target }) };
      }
      case "confirm": {
        // a screen opens or closes its "save before switching?" question; the other screen may not switch meanwhile
        const from = p.from === "board" || p.from === "deck" ? p.from : null;
        if (!from || typeof p.on !== "boolean") return { reject: "Unknown question" };
        const now = state.confirming;
        if (p.on) {
          // the phone is gone with its question open: the board takes the question over (E-023)
          const over = now === "deck" && from === "board" && p.takeOver === true;
          if (now && now !== from && !over) return { reject: now === "board" ? BOARD_ASKS : "The phone is asking about unsaved changes" };
          return now === from ? { state } : { state: { ...state, confirming: from, wants: from === "deck" ? wanted(p.wants) : null } };
        }
        return now === from ? { state: { ...state, confirming: null, wants: null } } : { state };
      }
      case "click": {
        const bpm = "bpm" in p ? int(p.bpm, 30, 300) : state.click.bpm;
        const beats = "beats" in p ? int(p.beats, 1, 12) : state.click.beats;
        if (bpm === null) return { reject: "That tempo is out of range (30 to 300 BPM)" };
        if (beats === null) return { reject: "A bar has 1 to 12 beats" };
        const on = typeof p.on === "boolean" ? p.on : state.click.on;
        const follow = typeof p.follow === "boolean" ? p.follow : state.click.follow;
        const click: Click = { on, bpm, beats, follow, run: on && !state.click.on ? state.click.run + 1 : state.click.run };
        return JSON.stringify(click) === JSON.stringify(state.click) ? { state } : { state: { ...state, click } };
      }
      // ---- from the phone -------------------------------------------------------------------------------------
      case "control": {
        // drums, tuner, looper, the preset's tempo and volume: the board sends them (E-008, E-009)
        if (!state.pedal.connected) return { reject: NOT_CONNECTED };
        const c = control(p);
        if ("reject" in c) return c;
        // (the tempo shows at once, so that quick taps on + count on from it)
        const now = c.control === "tempo" ? { ...state, pedal: { ...state.pedal, bpm: c.value as number, dirty: true } } : state;
        const next = queue(now, { kind: "control", ...c });
        return { state: { ...next, stats: { ...state.stats, controls: state.stats.controls + 1 } } };
      }
      case "rename": {
        // a new name for the current user preset, typed on the phone; the board asks before it writes (E-006)
        if (!state.pedal.connected) return { reject: NOT_CONNECTED };
        const index = int(p.index, 0, PRESETS - 1);
        if (index === null || index !== state.pedal.current) return { reject: "Only the preset that plays can be renamed" };
        if (index >= USER_PRESETS) return { reject: "Factory presets cannot be renamed" };
        if (!isValidName(p.name)) return { reject: "A name has 1 to 10 letters, digits or signs, without \" $ ? ^ ` |" };
        return { state: queue(state, { kind: "rename", index, name: p.name as string }) };
      }
      case "finish":
        return { state: { ...state, done: true, endedAt: ctx.now(), click: { ...state.click, on: false } }, events: [{ name: "finished" }] };
      default:
        return { reject: "Not something this game knows" };
    }
  },

  view: (state) => view(state),
  boardView: (state) => view(state),

  isOver(state) {
    if (!state.done) return null;
    const m = minutes(state);
    const { recalls, applied, switched, captured, controls } = state.stats;
    const parts = [
      recalls ? `recalled ${count(recalls, "configuration")} from the phone` : "",
      applied ? `had ${count(applied, "configuration")} applied by the footswitches` : "",
      captured ? `saved ${count(captured, "new configuration")}` : "",
    ].filter(Boolean);
    return {
      text: `${state.player || "The player"} played${m ? ` for ${count(m, "minute")}` : ""}${parts.length ? ` and ${list(parts)}` : ""}.`,
      highlights: { minutes: m, recalls, applied, switched, captured, controls },
      // (the footswitches' column counts what the text says: configurations they applied)
      table: { columns: ["Player", "Recalls", "Footswitch", "Minutes"], rows: [[state.player, recalls, applied, m]] },
    };
  },

  onSeatChanged(state, seat, ctx) {
    // Another person: the last player's queued commands and counts end, and their minutes count from now. The
    // configurations are the table's, everyone's who plays here (E-012), so they stay. A question the last player's
    // phone had open goes with that phone; one the board shows stays open on the board, which still closes it.
    return {
      state: {
        ...state,
        player: seat.name,
        commands: [],
        confirming: state.confirming === "board" ? "board" : null,
        wants: null,
        since: ctx.now(),
        stats: { recalls: 0, applied: 0, switched: 0, captured: 0, controls: 0 },
      },
    };
  },

  describe: describeStep,
});
