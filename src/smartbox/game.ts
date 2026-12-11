// What the game adds to the protocol library (src/smartbox/protocol, copied unchanged from smartbox-editor, E-004):
// the catalogue lookups the board and the phone draw with, how a parameter is shown, the chain's moves, and how a
// configuration is put on the pedal. Everything that reaches the pedal goes through the library's guarded client;
// nothing here builds bytes.
import catalogJson from "./catalog/public-catalog.json" with { type: "json" };
import { indexCatalog } from "./protocol/catalog.js";
import { CLONE_MODULE, MODULES, NOTE_DIVISIONS, isValidChain } from "./protocol/constants.js";

/** The effect catalogue the game ships (SonicMaster's MIT data with what was measured on a pedal, THIRD-PARTY-NOTICES.md). */
export const catalog = catalogJson as unknown as {
  counts: Record<string, number>;
  modules: { id: number; name: string; effects: CatalogEffect[] }[];
};
export const catalogIndex = indexCatalog(catalog as any);

export interface CatalogParam {
  id: number;
  name: string;
  kind?: "range" | "toggle" | "enum";
  min: number;
  max: number;
  step?: number;
  default: number;
  sync?: number | null;
  unit?: string;
  options?: string[];
}
export interface CatalogEffect {
  id: number;
  name: string;
  params: CatalogParam[];
}

/** The live sound as the library decodes it (messages.js `Preset`): only what the game reads. */
export interface Live {
  volume: number;
  bpm: number;
  enabledMask: number;
  chain: number[];
  effects: number[];
  values: number[][];
}

/**
 * Firmware versions the game controls (E-011). The protocol was verified on V1.0.5; a pedal that reports another
 * version is shown as not supported and nothing is written to it.
 */
export const SUPPORTED_FIRMWARE = ["V1.0.5"];
/** The nine modules of the signal chain, by number (Clone, 9, is the AMP's other side). */
export const CHAIN_MODULES = [0, 1, 2, 3, 4, 5, 6, 7, 8];
/** DRV, AMP, IR and EQ move as one block (the library's isValidChain). */
export const BLOCK = [2, 3, 4, 5];

export const moduleName = (m: number) => MODULES[m] ?? `Module ${m}`;
export const isOn = (live: Live, m: number) => ((live.enabledMask >>> m) & 1) === 1;
/** The AMP plays a Clone instead of its amp models. */
export const usesClone = (live: Live) => isOn(live, CLONE_MODULE);
/** The module whose effect and values the AMP's tile shows: Clone (9) while the AMP uses it. */
export const editedModule = (live: Live, m: number) => (m === 3 && usesClone(live) ? CLONE_MODULE : m);
export const effectOf = (m: number, id: number): CatalogEffect | undefined => catalogIndex.effect(m, id) as CatalogEffect | undefined;
export const effectsOf = (m: number): CatalogEffect[] => catalogIndex.effects(m) as CatalogEffect[];
/** The modules in the order the signal passes them (without Clone). */
export const chainOf = (live: Live) => live.chain.filter((m) => m !== CLONE_MODULE);

/** A parameter that is a Sync switch: it turns another parameter (a time or rate) into a note division. */
export function governs(m: number, effect: number, p: CatalogParam): CatalogParam | undefined {
  return (catalogIndex.governedBy(m, effect, p.id) as CatalogParam[])[0];
}
/** The parameter's Sync switch is on: its value is a note division 0-10. */
export const synced = (live: Live, m: number, p: CatalogParam) => p.sync != null && live.values[m]?.[p.sync] === 1;

/** The range a parameter takes now, and its step. */
export function rangeOf(live: Live, m: number, p: CatalogParam): { min: number; max: number; step: number; synced: boolean } {
  if (synced(live, m, p)) return { min: 0, max: NOTE_DIVISIONS.length - 1, step: 1, synced: true };
  return { min: p.min, max: p.max, step: p.step && p.step > 0 ? p.step : 1, synced: false };
}

const decimals = (step: number) => (Number.isInteger(step) ? 0 : Math.min(3, String(step).split(".")[1]?.length ?? 1));
/** A value on the parameter's grid, inside its range (float32 noise from the pedal removed). */
export function snap(v: number, r: { min: number; max: number; step: number }): number {
  const n = Math.round((v - r.min) / r.step);
  const x = Math.min(r.max, Math.max(r.min, r.min + n * r.step));
  return Number(x.toFixed(decimals(r.step)));
}

/** A parameter's value as the pedal shows it: "1/8D", "On", "350 ms", "2.5". */
export function formatParam(live: Live, m: number, p: CatalogParam, v = live.values[m]?.[p.id] ?? 0): string {
  const r = rangeOf(live, m, p);
  if (r.synced) return NOTE_DIVISIONS[Math.round(v)] ?? String(v);
  if (p.kind === "toggle") return (p.options ?? ["Off", "On"])[v ? 1 : 0] ?? (v ? "On" : "Off");
  if (p.kind === "enum" && p.options) return p.options[Math.round(v - p.min)] ?? String(v);
  const text = Number(v.toFixed(decimals(r.step))).toString();
  return p.unit ? `${text} ${p.unit}` : text;
}

/** Where a value sits between the ends of its range, 0..1. */
export function fractionOf(live: Live, m: number, p: CatalogParam, v = live.values[m]?.[p.id] ?? 0): number {
  const r = rangeOf(live, m, p);
  return r.max > r.min ? Math.min(1, Math.max(0, (v - r.min) / (r.max - r.min))) : 0;
}

/**
 * The chain after moving a module (or the DRV-AMP-IR-EQ block it belongs to) one place: -1 towards the input, 1
 * towards the output. Null when it is at that end already. The result is always one the library accepts.
 */
export function moveInChain(chain: number[], m: number, dir: -1 | 1): number[] | null {
  const order = chain.filter((x) => x !== CLONE_MODULE);
  const units: number[][] = [];
  for (const x of order) {
    if (BLOCK.includes(x)) {
      if (x === BLOCK[0]) units.push([...BLOCK]);
    } else units.push([x]);
  }
  const at = units.findIndex((u) => u.includes(m));
  const to = at + dir;
  if (at < 0 || to < 0 || to >= units.length) return null;
  [units[at], units[to]] = [units[to], units[at]];
  const next = [...units.flat(), CLONE_MODULE];
  return isValidChain(next) ? next : null;
}

/** One module as a configuration keeps it: switch, effect and the eight values (rounded: float32 noise is not kept). */
export interface ModuleSnap {
  on: boolean;
  effect: number;
  values: number[];
}
export function snapModule(live: Live, m: number): ModuleSnap {
  return { on: isOn(live, m), effect: live.effects[m], values: live.values[m].map((v) => Math.round(v * 1e4) / 1e4) };
}

/** What the game needs of the library's client for a configuration (src/smartbox/protocol/client.js). */
export interface ApplyClient {
  readLive(): Promise<{ index: number; live: Live }>;
  setAmpMode(clone: boolean, o?: { readBack?: boolean }): Promise<Live | null>;
  setEffect(m: number, effect: number): Promise<Live>;
  setSynced(m: number, p: number, change: { sync: boolean }): Promise<{ live: Live }>;
  setParameter(m: number, p: number, v: number, o?: { readBack?: boolean }): Promise<unknown>;
  setModule(m: number, on: boolean, o?: { readBack?: boolean }): Promise<Live | null>;
}

const same = (a: number, b: number) => Math.fround(a) === Math.fround(b);

/**
 * Put modules on the pedal as a configuration keeps them (E-007): the AMP's side (amp models or Clone) first, then
 * per module its effect, its Sync switches, its values that differ, and its switch. Only the catalogue's parameters
 * of the module's effect are written, each inside its range, with the library's checks; a module whose effect the
 * catalogue does not know is left as it is. Ends with a read of the live sound, which it returns.
 */
export async function applyModules(client: ApplyClient, modules: Record<string, ModuleSnap>, clone: boolean | null): Promise<Live> {
  let { live } = await client.readLive();
  if (clone !== null && usesClone(live) !== clone) {
    await client.setAmpMode(clone);
    ({ live } = await client.readLive());
  }
  for (const key of Object.keys(modules).sort((a, b) => Number(a) - Number(b))) {
    const m = Number(key);
    const want = modules[key];
    const effect = effectOf(m, want.effect);
    if (!effect) continue;
    if (live.effects[m] !== want.effect) live = await client.setEffect(m, want.effect);
    // Sync switches first: they decide the range of the time or rate they govern
    for (const p of effect.params) {
      const g = governs(m, effect.id, p);
      if (!g || same(live.values[m][p.id], want.values[p.id])) continue;
      ({ live } = await client.setSynced(m, g.id, { sync: want.values[p.id] === 1 }));
    }
    let wrote = false;
    for (const p of effect.params) {
      if (governs(m, effect.id, p) || same(live.values[m][p.id], want.values[p.id])) continue;
      const r = rangeOf(live, m, p);
      const v = want.values[p.id];
      if (!(v >= r.min && v <= r.max)) continue; // (a value from another range: the library would refuse it)
      await client.setParameter(m, p.id, v, { readBack: false });
      wrote = true;
    }
    if (m !== CLONE_MODULE && isOn(live, m) !== want.on) {
      await client.setModule(m, want.on, { readBack: false });
      wrote = true;
    }
    if (wrote) ({ live } = await client.readLive());
  }
  return live;
}

export { NOTE_DIVISIONS, MODULES };
