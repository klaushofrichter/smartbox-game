// Smart Box on the board: the pedal's signal chain and its parameters by touch, the presets, and the configurations
// the phone recalls. The pedal is driven over WebMIDI by the table's own board only, for the player sitting at it
// (E-002); a remote board shows the state and a note. Everything goes through the protocol library's guarded client
// (assets/smartbox.js, src/smartbox/); this file builds no bytes (E-005).
import * as kit from "/shared/board-kit.js";
import { LEVELS, USER_PRESETS, isValidName, presetLabel, switchQuestion } from "/games/smartbox/assets/presets.js";
const { audio: sharedAudio, esc, html, seatPlates, useStyles } = kit;
/** The version the table loaded this file with (`?v=…`): the stylesheet and the library too, so an update is not
 * served from the browser's cache (the table versions only this file). */
const VERSIONED = new URL(import.meta.url).search;
/** The platform's wide scrollbar for a finger, where the table has it; else the browser's own. */
const touchScroll = (el) => kit.touchScroll?.(el);

const ID = "smartbox";
const REPORT_MS = 150; // reports to the rules are merged for this long (each counts as a move)
const NOTICE_MS = 4000; // how long a passing problem shows in the bar
const PHONE_GONE_MS = 4000; // a phone this long away with its question open: the board asks it (E-023)
const REST_MS = 6000; // the MIDI ports rest this long after the board let go of them, before it connects by itself (E-002)
/** The firmware the game controls (src/smartbox/game.ts SUPPORTED_FIRMWARE; the settings window needs it before the library loads). */
const FIRMWARE = "V1.0.5";
/** What Save all to file… writes, so Load all from file… recognizes it. */
const FILE_FORMAT = "smartbox-configurations";
const EDITOR_URL = "klaushofrichter.github.io/smartbox-editor";
/** The tile after the nine modules: the preset's volume and tempo. */
const PRESET_TILE = "preset";
/**
 * What the board says about the pedal, by state: the short title (the bar and the notice panel) and the explanation
 * under it; the phone shows both. `retry` offers Connect pedal.
 */
const STATES = {
  noMidi: { title: "No MIDI access", text: "This browser cannot reach MIDI devices (WebMIDI with System Exclusive): the table needs Google Chrome." },
  needsPermission: { title: "MIDI not allowed yet", text: "Tap Connect pedal, then allow MIDI devices when the browser asks.", retry: true },
  denied: {
    title: "MIDI not allowed",
    text: "The browser does not let the board use MIDI devices with System Exclusive. Allow \"MIDI devices\" for this page in the browser's site settings (on the table: see the game's README), then tap Connect pedal.",
    retry: true,
  },
  noPedal: { title: "No pedal", text: "Connect the Smart Box by USB and switch it on: the board connects by itself.", retry: true },
  loading: { title: "Connecting…", text: "Reading the pedal's presets…" },
  resting: { title: "Connecting…", text: "The MIDI ports rest for a few seconds first." },
  connected: { title: "Connected", text: "" },
  unplugged: { title: "Pedal disconnected", text: "Plug it in again: the board connects by itself.", retry: true },
  released: { title: "Disconnected", text: `The table let go of the pedal: the Smart Box Editor (${EDITOR_URL}) can use it now. Tap Connect pedal to connect again.`, retry: true },
  silent: {
    title: "The pedal stopped answering",
    text: "The board sends nothing more. Tap Connect pedal to try again; if that does not help, switch the pedal off and on (stored presets are safe).",
    retry: true,
  },
  unsupported: { title: "Firmware not supported", text: `The game is made for firmware ${FIRMWARE}. Nothing is written to this pedal.`, retry: true },
  error: { title: "Pedal error", text: "", retry: true },
};
const prefsOf = (info) => ({ volume: LEVELS.includes(info?.prefs?.volume) ? info.prefs.volume : 60, confirm: info?.prefs?.confirm === true });

/**
 * The settings window's items. The running board adds *Connect the pedal again*; before the game is on the table,
 * the module's export gives the rest.
 */
export function settings({ info, setPrefs }, reconnect = null) {
  const p = prefsOf(info);
  return [
    {
      type: "choice",
      label: "Click volume",
      hint: "The table's click track, started from the phone's Rhythm tab.",
      value: String(p.volume),
      options: LEVELS.map((v) => ({ value: String(v), label: v ? `${v}%` : "Off" })),
      onChange: (v) => setPrefs({ volume: Number(v) }),
    },
    {
      type: "toggle",
      label: "Confirm when changing presets after edits",
      hint: "Before the board or the phone selects another preset, offer to save unsaved changes. The pedal's own footswitches switch without asking.",
      value: p.confirm,
      onChange: (v) => setPrefs({ confirm: v === true }),
    },
    ...(reconnect ? [{ type: "button", label: "Pedal", action: "Connect the pedal again", onChange: reconnect }] : []),
    { type: "text", label: "Requires", value: `SONICAKE Smart Box (QME-20) by USB, firmware ${FIRMWARE}` },
  ];
}

export function mount(root, ctx) {
  useStyles(`/games/${ID}/board.css${VERSIONED}`);
  const box = html(`<div class="sb-root">
    <div class="sb-bar">
      <div class="sb-conn"><span class="sb-dot"></span><div class="sb-conn-text"></div>
        <button class="sb-btn primary sb-connect" type="button" hidden>Connect pedal</button></div>
      <div class="sb-now" role="button" tabindex="0" title="What this preset plays"><div class="sb-label"></div><div class="sb-name"></div></div>
      <div class="sb-bar-right"><button class="sb-btn sb-save" type="button">Save preset…</button></div>
    </div>
    <div class="sb-chain" role="list"></div>
    <div class="sb-main">
      <section class="sb-editor">
        <div class="sb-ed-head"><div class="sb-ed-left"><div class="sb-ed-slot"></div><button class="sb-btn sb-model" type="button"></button></div>
          <div class="sb-ed-tools"></div>
          <button class="sb-power sb-ed-power" type="button" aria-label="Switch the module on or off"></button></div>
        <div class="sb-faders"></div>
        <div class="sb-notice" hidden><div class="sb-notice-title"></div><div class="sb-notice-text"></div>
          <button class="sb-btn primary sb-notice-connect" type="button" hidden>Connect pedal</button>
          <div class="sb-req"><div class="sb-eyebrow">Requires</div>
            <div class="sb-req-row"><b>Device</b><span>SONICAKE Smart Box (QME-20), connected to this table by USB and switched on</span></div>
            <div class="sb-req-row"><b>Firmware</b><span class="sb-req-fw">${FIRMWARE}</span></div>
            <div class="sb-req-row"><b>Browser</b><span>Google Chrome, with MIDI devices allowed for the board</span></div>
            <div class="sb-req-note muted">The board reads the firmware version when it connects; another version is not controlled. Only one
              program should use the pedal at a time: close the Smart Box Editor on this computer.</div></div></div>
      </section>
      <section class="sb-side">
        <div class="sb-tabs" role="tablist"><button class="sb-tab on" type="button" data-tab="presets">Presets</button>
          <button class="sb-tab" type="button" data-tab="configs">Configurations</button></div>
        <div class="sb-pane sb-presets">
          <div class="sb-bank"><button class="sb-btn sb-bank-prev" type="button" aria-label="Previous ten presets">◀</button>
            <button class="sb-bank-name" type="button" aria-label="All presets"></button><button class="sb-btn sb-bank-next" type="button" aria-label="Next ten presets">▶</button></div>
          <div class="sb-ten"></div>
          <div class="sb-hint muted sb-presets-hint"></div>
        </div>
        <div class="sb-pane sb-configs" hidden>
          <div class="sb-config-btns"><button class="sb-btn primary sb-capture" type="button">Save configuration…</button>
            <button class="sb-btn sb-file-save" type="button">Save all to file…</button>
            <button class="sb-btn sb-file-load" type="button">Load all from file…</button>
            <input class="sb-file-input" type="file" accept=".json,application/json" hidden></div>
          <div class="sb-config-list"></div>
        </div>
      </section>
    </div>
    <div class="sb-away" hidden></div>
    <div class="sb-sheet-wrap" hidden><div class="sb-sheet"></div></div>
  </div>`);
  root.appendChild(box);
  const $ = (s) => box.querySelector(s);

  let info = null, view = null, lib = null, dead = false;
  /** The open connection ({ client, close }) and the MIDI access that watches the ports. */
  let conn = null, access = null, opening = false;
  /** Counts connections: events of a client from an earlier one are ignored. */
  let generation = 0;
  /** The pedal was read and its firmware is supported (E-011): only then does anything reach the table or the pedal. */
  let ready = false;
  /** What the board says about the pedal: a key of STATES, and the detail of an error. */
  let state = { key: "loading", detail: "" };
  /** The player disconnected the pedal: the board does not connect again by itself. */
  let released = false;
  /** The board connects by itself once per plugging-in, and not before the ports rested (E-002). */
  let autoTried = false, restUntil = 0, restTimer = null, startedAuto = false;
  /** Unsaved changes: true, false, or null while the pedal has not said (it says so only when it changes). */
  let dirty = null;
  let selected = 3; // module open in the editor (or PRESET_TILE)
  let bank = 0, tab = "presets";
  // commands from the phone, by number: the last one this board took on, the last one it has finished with, and the
  // last one it reported done
  let lastDone = 0, finished = 0, lastAcked = 0;
  let leftOut = 0; // the switch that came with a save for the phone, while that save has not worked
  let busy = Promise.resolve();
  let pending = {}, reportTimer = null;
  /** This board's "save before switching?" sheet is open; a question left over from before a reload was closed. */
  let asking = false, leftoverCleared = false;
  /** Values shown while a fader moves, before the pedal has them: key → value. */
  const shown = new Map();
  /** Modules changed on the board since the preset was selected: Save configuration… offers them first. */
  const touched = new Set();

  const playerSeat = () => (view ? view.seat : null);
  /** This board drives the pedal: the table's own board, for the player sitting at the table (controlSeats; a remote
   * player's own board has their seat there, too: it never does, E-002, E-021). */
  const plays = () => !!info && !!view && !info.remote && info.controlSeats?.includes(view.seat);
  const client = () => conn?.client ?? null;
  const shadow = () => client()?.shadow ?? null;
  const live = () => (ready ? shadow()?.live ?? null : null);
  const current = () => (ready ? shadow()?.currentPreset ?? null : null);

  // ---- the table's configurations (E-012) -----------------------------------------------------------------------
  // The configurations are the table's: kept in its game data between games, shared by everyone who plays here. The
  // board that drives the pedal brings them to the game once, then the table's own board keeps the table's copy in step
  // with the game's, also while a remote player has the seat (E-021).
  /** A configuration as it is kept: without what the view adds for showing it. */
  const forTable = (configs) => configs.map(({ id, name, slot, trigger, preset, modules, clone }) => ({ id, name, slot, trigger, preset, modules, clone }));
  let tableAsked = false, tableHas = null, tableWriting = false, tableRetry = null;
  async function syncTable() {
    if (dead || !view || info?.remote) return;
    if (!view.synced) {
      // (a session that is over brings nothing; a write-back still in flight when it ended finishes below)
      if (!plays() || tableAsked || view.done) return;
      tableAsked = true;
      try {
        // A table that can't be asked just now throws: asked again later, never taken for a table without
        // configurations, which would later be written over the ones it keeps. Without game data (an older table)
        // the configurations last for this game.
        const stored = ctx.store ? await ctx.store.get("configs") : [];
        const list = Array.isArray(stored) ? stored : [];
        tableHas = JSON.stringify(list);
        const r = await ctx.act(playerSeat(), "configs", { list });
        if (!r?.ok) tableAsked = false;
      } catch {
        tableAsked = false;
      }
      clearTimeout(tableRetry);
      if (!tableAsked) tableRetry = setTimeout(syncTable, 3000);
      return;
    }
    if (!ctx.store) return;
    const now = JSON.stringify(forTable(view.configs));
    if (now === tableHas || tableWriting) return;
    tableWriting = true;
    const r = await ctx.store.set("configs", JSON.parse(now)).catch((e) => ({ ok: false, reason: e?.message }));
    tableWriting = false;
    clearTimeout(tableRetry);
    if (r?.ok) {
      tableHas = now;
      return void syncTable(); // (what changed while it was being written)
    }
    notice(`The configurations could not be saved on the table${r?.reason ? `: ${r.reason}` : ""}; trying again`);
    tableRetry = setTimeout(syncTable, 3000);
  }

  // ---- reports to the rules -------------------------------------------------------------------------------------
  function report(patch) {
    if (!plays() || view?.done) return;
    if (!ready && !("connected" in patch)) return; // nothing about an unchecked pedal reaches the table
    Object.assign(pending, patch);
    sendReports();
  }
  /** What the phone asked for and the table shows already, while this board has not finished with it: reported now, the
   * pedal's value from before would set the phone's next ▶ or + back (E-021). */
  const waits = (asks) => !!view?.commands.some((c) => c.n > finished && asks(c));
  const HELD = {
    current: () => waits((c) => c.kind === "select" || (c.kind === "apply" && c.config.preset !== null)),
    bpm: () => waits((c) => c.kind === "control" && c.control === "tempo"),
  };
  function sendReports() {
    reportTimer ??= setTimeout(async () => {
      reportTimer = null;
      if (!plays() || view.done) return void (pending = {});
      const held = Object.fromEntries(Object.entries(pending).filter(([k]) => HELD[k]?.()));
      // only what the table does not show yet (the rules' current view, so a rejected or reset state is sent again)
      const shownNow = view.pedal;
      const p = Object.fromEntries(Object.entries(pending).filter(([k, v]) => !(k in held) && (k === "controls" || !(k in shownNow) || JSON.stringify(v) !== JSON.stringify(shownNow[k]))));
      if (p.controls && JSON.stringify({ ...view.controls, ...p.controls }) === JSON.stringify(view.controls)) delete p.controls;
      pending = held;
      if (!Object.keys(p).length) return;
      const r = await Promise.resolve(ctx.act(playerSeat(), "pedal", p)).catch(() => null);
      // not taken (no connection to the table just then): again with the next update, unless there is something newer
      if (!r?.ok) pending = { ...p, ...pending };
    }, REPORT_MS);
  }
  /** The live sound for the table: chain, the ten modules, Clone, volume, tempo, unsaved changes. */
  function reportLive() {
    const l = live();
    if (!l) return;
    report({
      current: current(),
      chain: lib.chainOf(l),
      modules: l.effects.map((_, m) => lib.snapModule(l, m)),
      clone: lib.usesClone(l),
      volume: l.volume,
      bpm: l.bpm,
      dirty,
    });
  }
  /** What the board last sent for drums, tuner and looper (the pedal reports none of them): only what it sent. */
  function reportControls() {
    const s = shadow();
    if (!s) return;
    const all = {
      drumEditor: s.drums.editorOpen, drumPlaying: s.drums.playing, drumRhythm: s.drums.rhythm, drumVolume: s.drums.volume,
      tuner: s.tunerOpen, looperScreen: s.looperOpen, looper: s.looper.lastSent,
      looperRecordVolume: s.looper.recordVolume, looperPlayVolume: s.looper.playVolume, looperPlacement: s.looper.placement,
    };
    const sent = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null));
    if (Object.keys(sent).length) report({ controls: sent });
  }

  // ---- the pedal ------------------------------------------------------------------------------------------------
  async function loadLib() {
    lib ??= await import(ctx.assetUrl("smartbox.js") + VERSIONED);
    return lib;
  }

  /** Whether the browser lets the board use MIDI with System Exclusive already (no prompt then). */
  async function midiPermission() {
    try {
      const s = await navigator.permissions?.query?.({ name: "midi", sysex: true });
      return ["granted", "prompt", "denied"].includes(s?.state) ? s.state : "unknown";
    } catch {
      return "unknown";
    }
  }
  /** The pedal's input and output are both there (a browser can keep an unplugged device's port, disconnected). */
  const pedalPresent = (a) => {
    const ok = (p) => lib.DEFAULT_PORT_NAME.test(String(p.name ?? "")) && p.state !== "disconnected";
    return [...a.inputs.values()].some(ok) && [...a.outputs.values()].some(ok);
  };
  function watch(a) {
    if (access === a) return;
    access?.removeEventListener?.("statechange", onPorts);
    access = a;
    access.addEventListener?.("statechange", onPorts);
  }
  /** Ports came or went: an unplugged pedal is let go of; a pedal plugged in is connected to, once, after the rest. */
  function onPorts() {
    if (dead || !access || !lib) return;
    const present = pedalPresent(access);
    if (!present) {
      autoTried = false; // the next plugging-in may connect by itself again
      if (conn) lost("unplugged");
      else if (!released && ["noPedal", "loading", "resting"].includes(state.key)) status("noPedal");
      return;
    }
    if (!conn && !opening && !released && plays() && !autoTried) connect(false);
  }

  async function connect(fromTouch) {
    if (!plays() || conn || opening || dead) return;
    // after Disconnect only a touch connects again, not an update or a plug-in
    if (released && !fromTouch) return;
    // by itself: not before the ports rested since the board let go of them; a touch is not held back
    const wait = restUntil - Date.now();
    if (!fromTouch && wait > 0) {
      clearTimeout(restTimer);
      restTimer = setTimeout(() => connect(false), wait + 20);
      if (state.key !== "connected") status("resting");
      return;
    }
    clearTimeout(restTimer);
    released = false;
    opening = true; // before any await: a second call waits for this one
    const gen = ++generation;
    const stale = () => dead || gen !== generation; // (the game ended, or the board let go, while it waited)
    try {
      await loadLib();
      if (stale()) return;
      if (typeof navigator.requestMIDIAccess !== "function") return status("noMidi");
      if (!fromTouch) {
        const perm = await midiPermission();
        if (stale()) return;
        if (perm === "denied") return status("denied");
        if (perm !== "granted") return status("needsPermission");
      }
      let a;
      try {
        a = await navigator.requestMIDIAccess({ sysex: true }); // (the browser asks here when it has not been allowed)
      } catch (e) {
        if (stale()) return;
        return status(e?.name === "NotAllowedError" || e?.name === "SecurityError" ? "denied" : "error", String(e?.message ?? e));
      }
      if (stale()) return;
      watch(a);
      if (!pedalPresent(a)) return status("noPedal");
      autoTried = true;
      status("loading");
      const c = await lib.connectWebMidi({ navigator: { requestMIDIAccess: async () => a }, client: { catalog: lib.catalog } });
      if (stale()) return void c.close().catch(() => {});
      conn = c;
      wire(c.client, gen);
      dirty = null;
      touched.clear();
      const all = await c.client.readAll();
      if (stale()) return;
      if (!lib.SUPPORTED_FIRMWARE.includes(all.settings.firmwareText)) {
        // another firmware: let go of the pedal, write nothing (E-011)
        await letGo();
        return status("unsupported", `The game is made for firmware ${FIRMWARE}; this pedal reports ${all.settings.firmwareText || "no version"}. Nothing is written to it.`);
      }
      ready = true;
      bank = Math.floor(all.index / 10);
      status("connected");
      report({ firmware: all.settings.firmwareText, names: all.names.map((n) => n.trim()) });
      finished = lastDone; // (what still waited when an earlier connection ended is not sent on this one, E-002)
      reportLive();
      runCommands();
    } catch (e) {
      if (stale()) return;
      await letGo();
      const silent = e?.name === "PedalSilentError" || e?.name === "ClientStoppedError";
      if (/exactly one MIDI input/.test(String(e?.message))) status("noPedal");
      else status(silent ? "silent" : "error", silent ? "" : String(e?.message ?? e));
    } finally {
      if (gen === generation) opening = false;
      draw();
    }
  }

  /** Close the ports and forget the client: nothing waiting is sent later (E-002). The ports rest from now. */
  async function letGo() {
    const c = conn;
    conn = null;
    ready = false;
    generation++;
    opening = false;
    shown.clear();
    sending.clear();
    restUntil = Date.now() + REST_MS;
    await c?.close().catch(() => {});
  }
  /** The pedal went away (unplugged) or stopped answering. */
  function lost(key) {
    letGo();
    status(key);
    draw();
  }

  /** The names without padding; the library replaces its list with every read, so one copy per list. */
  let namesFrom = null, namesTrimmed = null;
  function trimmedNames(names) {
    if (names !== namesFrom) [namesFrom, namesTrimmed] = [names, names.map((n) => n.trim())];
    return namesTrimmed;
  }

  function wire(c, gen) {
    const mine = (fn) => (...args) => gen === generation && fn(...args);
    c.on("shadow", mine(() => {
      if (!ready) return;
      if (c.shadow.names) report({ names: trimmedNames(c.shadow.names) }); // (a rename reads them again)
      reportLive();
      reportControls();
      draw();
    }));
    c.on("dirty", mine((r) => {
      dirty = r.dirty;
      reportLive();
    }));
    c.on("presetSelected", mine((r) => onSwitched(r.index)));
    // the pedal went silent: the client stopped sending; the board lets go and waits for a touch (E-002)
    c.on("stopped", mine(() => lost("silent")));
    c.on("followError", mine((e) => notice(String(e?.message ?? e))));
  }

  function status(key, detail = "") {
    state = { key, detail };
    const connected = key === "connected";
    const { title, text } = STATES[key];
    $(".sb-conn-text").textContent = title;
    $(".sb-dot").dataset.state = connected ? "on" : "off";
    report({ connected, text: [title, detail || text].filter(Boolean).join(" — ") });
    drawNotice();
  }

  /** A passing problem with a connected pedal (a refused value, a failed write): in the bar for a few seconds only. */
  let noticeTimer = null;
  function notice(text) {
    $(".sb-conn-text").textContent = `${STATES[state.key].title} — ${text}`;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => ($(".sb-conn-text").textContent = STATES[state.key].title), NOTICE_MS);
  }

  /** The notice panel in the editor's place while the pedal is not ready; the chain and presets dim. */
  function drawNotice() {
    const show = plays() && !ready && !view?.done;
    $(".sb-notice").hidden = !show;
    $(".sb-faders").hidden = show;
    box.classList.toggle("sb-locked", show);
    if (!show) return;
    const st = STATES[state.key];
    $(".sb-notice-title").textContent = st.title;
    $(".sb-notice-text").textContent = state.detail || st.text;
    $(".sb-notice-connect").hidden = !st.retry;
  }

  /** The pedal's footswitch or knob selected a preset: apply the configuration it triggers (E-007). The pedal reports
   * only its own selections, never the board's. */
  function onSwitched(index) {
    if (!ready) return;
    dirty = false;
    touched.clear();
    if (asking) closeSheet(); // the pedal switched by itself: the question is moot
    bank = Math.floor(index / 10);
    later(async () => {
      const c = view?.configs.find((x) => x.trigger === index);
      const applied = c && (await applyConfig({ ...c, preset: index }, true));
      // with its unsaved changes: a configuration applied on top leaves some, which the rules cannot know
      if (plays()) ctx.act(playerSeat(), "switched", applied ? { index, config: c.id, dirty: dirty === true } : { index, dirty: dirty === true });
    });
  }

  // ---- commands from the phone ----------------------------------------------------------------------------------
  function runCommands() {
    if (!conn || !ready || !view) return;
    for (const c of view.commands) {
      if (c.n <= lastDone) continue;
      lastDone = c.n;
      if (c.kind === "rename") askRename(c.index, c.name);
      else later(() => carryOut(c));
    }
    busy = busy.then(acknowledge);
  }

  /** One command from the phone. A save comes with the switch that follows it (the next number): if the save did not
   * work, that switch is left out, as it would discard the changes (E-021). */
  async function carryOut(c) {
    try {
      if (c.n === leftOut) return;
      if (c.kind === "save") {
        leftOut = c.n + 1;
        await saveAsked(c.index, "phone");
        leftOut = 0;
      } else if (c.kind === "select") await select(c.index);
      else if (c.kind === "control") await control(c.control, c.value);
      else await applyConfig(c.config, false);
    } finally {
      finished = Math.max(finished, c.n);
      reportLive(); // (what the pedal has now: the table showed already what was asked for)
    }
  }
  /** Tell the table which commands are done; one it did not take (no connection just then) goes with the next update. */
  function acknowledge() {
    if (dead || lastDone === lastAcked) return;
    const n = (lastAcked = lastDone);
    Promise.resolve(ctx.act(playerSeat(), "done", { n })).catch(() => null).then((r) => {
      if (!r?.ok && lastAcked === n) lastAcked = 0;
    });
  }

  /** Pedal work runs one job at a time; a failed job is said in the bar and does not stop the ones after it. A job
   * that still waits when its connection ends is dropped, never done on a later one (E-002). */
  function later(job) {
    const gen = generation;
    busy = busy.then(() => (gen === generation ? job() : undefined)).catch((e) => {
      if (e?.name === "PedalSilentError" || e?.name === "ClientStoppedError") return; // (the stopped event says it)
      if (conn && gen === generation) notice(String(e?.message ?? e));
    });
    return busy;
  }

  /**
   * A save after a question on the phone (`who` "phone") or the board: stores only the preset the question was about,
   * never one the pedal switched to meanwhile. The yes given in that question is the yes for this save (E-019, E-021).
   */
  async function saveAsked(index, who) {
    if (index !== current()) {
      notice(`not saved: the ${who} asked about ${label(index)}, the pedal plays ${label(current())}`);
      return;
    }
    await storeCurrent();
  }
  async function select(index) {
    const c = client();
    if (!c) return;
    shown.clear();
    touched.clear();
    bank = Math.floor(index / 10);
    await c.selectPreset(index); // (selecting the playing preset again reloads it: its unsaved changes are gone)
    dirty = false;
    reportLive();
  }

  /** Load a configuration on the pedal: its preset first unless the footswitch chose it, then its modules (E-007).
   * Whether it was done: not when the pedal has gone on to another preset. */
  async function applyConfig(cfg, fromSwitch) {
    const c = client();
    if (!c) return false;
    if (cfg.preset !== null && cfg.preset !== current() && !fromSwitch) await select(cfg.preset);
    if (!Object.keys(cfg.modules).length) return true;
    if (!(await lib.applyModules(c, cfg.modules, cfg.clone ?? null, cfg.preset))) return false;
    dirty = true;
    reportLive();
    return true;
  }

  /** Drums, tuner, looper and the preset's values, sent for the phone (E-008, E-009). */
  async function control(name, value) {
    const c = client();
    if (!c) return;
    const call = {
      drumEditor: () => c.setDrumEditor(value),
      drumPlaying: () => c.setDrumPlaying(value),
      drumRhythm: () => c.setDrumRhythm(value),
      drumVolume: () => c.setDrumVolume(value),
      tempo: () => c.setTempo(value).then(edited),
      presetVolume: () => c.setPresetVolume(value).then(edited),
      tuner: () => c.setTuner(value),
      looperScreen: () => c.setLooperScreen(value),
      looperRecord: () => c.looperRecord(),
      looperPlay: () => c.looperPlay(),
      looperStop: () => c.looperStop(),
      // the phone asked and the player said yes (the rules accept it only then)
      looperDelete: () => c.looperDelete({ confirm: true }),
      looperRecordVolume: () => c.setLooperRecordVolume(value),
      looperPlayVolume: () => c.setLooperPlayVolume(value),
      // the phone asked and the player said yes (the rules accept it only then): it empties the looper
      looperPlacement: () => c.setLooperPlacement(value, { confirm: true }),
    }[name];
    if (!call) return;
    await call();
    reportControls();
  }

  /** A change from the board or the phone reached the pedal: it has unsaved changes now (if it said nothing, it had some). */
  const edited = () => {
    dirty = true;
    reportLive();
  };

  // ---- editing on the board --------------------------------------------------------------------------------------
  const canEdit = () => plays() && ready && !!live() && !view?.done;
  /** The phone has a "save before switching?" question open: the board does not switch meanwhile. */
  const phoneAsks = () => view?.confirming === "deck";
  const canSwitch = () => canEdit() && !phoneAsks();
  const canSave = () => canEdit() && current() !== null && current() < USER_PRESETS;

  /**
   * A value that follows a finger: the latest is sent (without a read-back) as soon as the one before is
   * acknowledged; values in between are skipped, not queued. `finish` reads the live sound back once the finger lifts.
   */
  const sending = new Map();
  function sendLatest(key, value, write) {
    const s = sending.get(key) ?? { want: null, busy: false };
    sending.set(key, s);
    s.want = value;
    shown.set(key, value);
    if (s.busy) return;
    s.busy = true;
    later(async () => {
      const c = client();
      try {
        while (s.want !== null && c === client()) { // (not on a later connection)
          const v = s.want;
          s.want = null;
          await write(v);
        }
        edited();
      } finally {
        s.busy = false;
      }
    });
  }
  function finishSends() {
    later(async () => {
      if ([...sending.values()].some((s) => s.busy)) return;
      shown.clear();
      if (client()) await client().readLive();
      draw();
    });
  }

  /** A module changed for Save configuration…; Clone (9) counts as the AMP (3). */
  const touch = (m) => touched.add(m === 9 ? 3 : m);
  /** A live write after the ones in flight, then the table is told. */
  const editLater = (write) => later(async () => {
    await write(client());
    edited();
  });

  function toggle(m) {
    const l = live();
    if (!l || !canEdit()) return;
    const on = !lib.isOn(l, m);
    touched.add(m);
    editLater((c) => c?.setModule(m, on));
  }

  function setEffect(m, id) {
    if (!canEdit()) return;
    touch(m);
    editLater((c) => c?.setEffect(m, id));
  }

  function setClone(on) {
    if (!canEdit() || lib.usesClone(live()) === on) return;
    touched.add(3);
    editLater((c) => c?.setAmpMode(on));
  }

  function move(dir) {
    const l = live();
    if (!l || !canEdit() || selected === PRESET_TILE) return;
    const next = lib.moveInChain(l.chain, selected, dir);
    if (!next) return;
    editLater((c) => c?.setChain(next));
  }

  /** A Sync switch: the time or rate it governs becomes a note division (or back), as the library does it. */
  function setSync(m, governed, on) {
    if (!canEdit()) return;
    touch(m);
    editLater((c) => c?.setSynced(m, governed.id, { sync: on }));
  }

  // ---- drawing ---------------------------------------------------------------------------------------------------
  /** A preset's name: from the pedal on the board that drives it, from the view elsewhere. */
  const nameOf = (i) => ((plays() && ready ? shadow()?.names?.[i] : view.pedal.names[i]) ?? "").trim();
  const playing = () => (plays() && ready ? current() : view.pedal.current);
  const unsaved = () => (plays() && ready ? dirty === true : view.pedal.dirty === true);
  const configById = (id) => view?.configs.find((c) => c.id === id);
  const label = (i) => (i === null || i === undefined ? "" : presetLabel(i));

  /**
   * Draw the board: once per animation frame (the pedal's reports come in runs), or `now` where a touch expects its
   * answer at once.
   */
  let frame = 0;
  function draw(now = false) {
    if (now || typeof requestAnimationFrame !== "function") {
      if (frame) cancelAnimationFrame(frame), (frame = 0);
      return drawAll();
    }
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      drawAll();
    });
  }

  function drawAll() {
    if (!view || !info || dead) return;
    const local = plays();
    const ped = view.pedal;
    const idx = playing();
    $(".sb-label").textContent = idx !== null && idx !== undefined && lib ? label(idx) : "";
    $(".sb-name").textContent = idx !== null && idx !== undefined ? `${nameOf(idx) || "—"}${unsaved() ? " *" : ""}` : "Smart Box";
    $(".sb-connect").hidden = !local || !!conn || opening || view.done;
    $(".sb-conn").classList.toggle("can-release", local && !!conn && state.key === "connected" && !view.done);
    $(".sb-save").hidden = !local || !ready || view.done;
    $(".sb-save").disabled = !canSave();
    $(".sb-save").title = canSave() ? "" : "Factory presets (F01–F50) cannot be saved";
    if (!local) $(".sb-conn-text").textContent = ped.connected ? "Pedal connected at the table" : ped.text || "Waiting for the pedal at the table";
    if (!local) $(".sb-dot").dataset.state = ped.connected ? "on" : "off";
    if (lib) {
      drawChain();
      drawEditor();
      drawPresets(idx);
      drawConfigs();
    }
    box.classList.toggle("sb-readonly", !canEdit());
    drawNotice();
  }

  /** The modules of the chain: from the live sound here, from the view on a remote board. */
  function chainModules() {
    const l = plays() ? live() : null;
    if (l) return { order: lib.chainOf(l), mod: (m) => ({ on: lib.isOn(l, m), effect: l.effects[lib.editedModule(l, m)] }), clone: lib.usesClone(l), volume: l.volume, bpm: l.bpm };
    const p = view.pedal;
    if (!p.modules.length) return { order: lib.CHAIN_MODULES, mod: () => null, clone: false, volume: null, bpm: null };
    return { order: p.chain, mod: (m) => ({ on: p.modules[m].on, effect: p.modules[m === 3 && p.clone ? 9 : m].effect }), clone: p.clone, volume: p.volume, bpm: p.bpm };
  }

  function drawChain() {
    const ch = chainModules();
    const tiles = ch.order.map((m) => {
      const s = ch.mod(m);
      const em = m === 3 && ch.clone ? 9 : m;
      const effectName = s ? lib.effectOf(em, s.effect)?.name ?? `effect ${s.effect}` : "";
      return `<div class="sb-tile ${s?.on ? "on" : ""} ${m === selected ? "sel" : ""}" role="listitem" data-slot="${m}">
        <button class="sb-tile-body" type="button" data-slot="${m}"><span class="sb-tile-slot">${esc(lib.moduleName(m))}${em === 9 ? " · Clone" : ""}</span>
          <span class="sb-tile-model">${esc(effectName)}</span></button>
        <button class="sb-power" type="button" data-power="${m}" aria-label="${esc(lib.moduleName(m))} on or off" aria-pressed="${!!s?.on}" ${canEdit() ? "" : "disabled"}></button></div>`;
    }).join("");
    const pv = ch.volume !== null && ch.volume !== undefined ? `Vol ${ch.volume} · ${ch.bpm} BPM` : "";
    const presetTile = `<div class="sb-tile sb-tile-preset ${selected === PRESET_TILE ? "sel" : ""}" role="listitem" data-slot="${PRESET_TILE}">
        <button class="sb-tile-body" type="button" data-slot="${PRESET_TILE}"><span class="sb-tile-slot">Preset</span><span class="sb-tile-model">${esc(pv)}</span></button></div>`;
    setHtml($(".sb-chain"), tiles + presetTile);
  }

  const drawn = new WeakMap();
  /** Replace an element's content only when it changed (keeps focus and pressed states); says whether it did. */
  function setHtml(el, markup) {
    if (drawn.get(el) === markup) return false;
    drawn.set(el, markup);
    el.innerHTML = markup;
    return true;
  }

  /** The controls of the open module: a fader per value, a switch per on/off value; or the preset's volume and tempo. */
  function editorItems() {
    const l = live();
    if (!l) return null;
    if (selected === PRESET_TILE) {
      return {
        head: "Preset",
        title: "Volume and tempo",
        items: [
          { key: "volume", kind: "fader", name: "Volume", value: shown.get("volume") ?? l.volume, min: 0, max: 100, step: 1, text: (v) => String(v) },
          { key: "bpm", kind: "fader", name: "Tempo", value: shown.get("bpm") ?? l.bpm, min: lib.TEMPO_MIN, max: lib.TEMPO_MAX, step: 1, text: (v) => `${v} BPM` },
        ],
      };
    }
    const m = lib.editedModule(l, selected);
    const effect = lib.effectOf(m, l.effects[m]);
    if (!effect) return { head: lib.moduleName(selected), title: `effect ${l.effects[m]} (not in the catalogue)`, items: [], m };
    const items = effect.params.map((p) => {
      const key = `${m}.${p.id}`;
      const g = lib.governs(m, effect.id, p);
      if (p.kind === "toggle") return { key, kind: "switch", name: p.name, value: l.values[m][p.id] === 1, p, governed: g };
      const r = lib.rangeOf(l, m, p);
      const value = shown.get(key) ?? l.values[m][p.id];
      return { key, kind: "fader", name: p.name, value, min: r.min, max: r.max, step: r.step, text: (v) => lib.formatParam(l, m, p, v), p };
    });
    return { head: `${lib.moduleName(selected)}${m === 9 ? " · Clone" : ""}`, title: effect.name, items, m };
  }

  function drawEditor() {
    const l = live();
    const ed = plays() ? editorItems() : null;
    $(".sb-ed-slot").textContent = ed?.head ?? (selected === PRESET_TILE ? "Preset" : lib.moduleName(selected));
    const model = $(".sb-model");
    model.textContent = ed?.title ?? "—";
    model.disabled = !canEdit() || selected === PRESET_TILE;
    model.classList.toggle("static", selected === PRESET_TILE);
    const pw = $(".sb-ed-power");
    pw.hidden = selected === PRESET_TILE || (plays() && !ready);
    pw.setAttribute("aria-pressed", String(!!l && selected !== PRESET_TILE && lib.isOn(l, selected)));
    pw.disabled = !canEdit();
    pw.dataset.power = String(selected);
    // tools: Tap (the preset's tempo), Amp models / Clone (the AMP), ◀ ▶ (the chain's order)
    const tools = selected === PRESET_TILE
      ? `<button type="button" class="sb-btn sb-tap" ${canEdit() ? "" : "disabled"}>Tap tempo</button>`
      : `${selected === 3 ? `<div class="sb-seg"><button type="button" class="sb-btn sb-amp-mode ${l && !lib.usesClone(l) ? "on" : ""}" data-clone="0" ${canEdit() ? "" : "disabled"}>Amp models</button><button type="button" class="sb-btn sb-amp-mode ${l && lib.usesClone(l) ? "on" : ""}" data-clone="1" ${canEdit() ? "" : "disabled"}>Clone</button></div>` : ""}
        <div class="sb-move"><span class="muted">Chain</span><button type="button" class="sb-btn sb-move-btn" data-dir="-1" aria-label="Earlier in the chain" ${canEdit() && l && lib.moveInChain(l.chain, selected, -1) ? "" : "disabled"}>◀</button><button type="button" class="sb-btn sb-move-btn" data-dir="1" aria-label="Later in the chain" ${canEdit() && l && lib.moveInChain(l.chain, selected, 1) ? "" : "disabled"}>▶</button></div>`;
    setHtml($(".sb-ed-tools"), plays() && ready ? tools : ""); // (nothing to switch before the pedal is ready)
    const faders = $(".sb-faders");
    if (!plays()) {
      faders.dataset.key = ""; // (the faders are gone: built again when this board plays again)
      return void (faders.innerHTML = "");
    }
    if (!ed) {
      faders.dataset.key = "";
      faders.innerHTML = `<div class="sb-empty muted">${conn ? "Loading…" : "Connect the pedal to edit its sound."}</div>`;
      return;
    }
    const key = `${selected}|${ed.m ?? ""}|${ed.title}|${ed.items.map((i) => `${i.kind}${i.key}${i.min}-${i.max}`).join(",")}`;
    if (faders.dataset.key !== key) {
      faders.dataset.key = key;
      faders.innerHTML = ed.items.length
        ? ed.items.map((it, i) => it.kind === "switch"
          ? `<div class="sb-fader sb-switch-col" data-i="${i}"><div class="sb-f-value"></div>
              <button type="button" class="sb-switch" data-i="${i}" aria-pressed="false"><span></span></button>
              <div class="sb-f-name">${esc(it.name)}</div><div class="sb-f-step"></div></div>`
          : `<div class="sb-fader" data-i="${i}"><div class="sb-f-value"></div>
              <div class="sb-f-track" data-i="${i}"><div class="sb-f-fill"></div><div class="sb-f-knob"></div></div>
              <div class="sb-f-name">${esc(it.name)}</div>
              <div class="sb-f-step"><button type="button" class="sb-btn sb-f-dec" data-i="${i}" aria-label="Less ${esc(it.name)}">−</button>
                <button type="button" class="sb-btn sb-f-inc" data-i="${i}" aria-label="More ${esc(it.name)}">+</button></div></div>`).join("")
        : `<div class="sb-empty muted">${selected === PRESET_TILE ? "" : "Nothing to set for this effect."}</div>`;
    }
    ed.items.forEach((it, i) => {
      const el = faders.querySelector(`.sb-fader[data-i="${i}"]`);
      if (!el) return;
      if (it.kind === "switch") {
        el.querySelector(".sb-f-value").textContent = it.governed ? (it.value ? "Note" : "Free") : it.value ? "On" : "Off";
        const b = el.querySelector(".sb-switch");
        b.setAttribute("aria-pressed", String(it.value));
        b.disabled = !canEdit();
        return;
      }
      const f = it.max > it.min ? Math.min(1, Math.max(0, (it.value - it.min) / (it.max - it.min))) : 0;
      el.querySelector(".sb-f-value").textContent = it.text(it.value);
      el.querySelector(".sb-f-fill").style.height = `${f * 100}%`;
      el.querySelector(".sb-f-knob").style.bottom = `calc(${f * 100}% - 14px)`;
    });
  }

  function drawPresets(idx) {
    const first = bank * 10;
    $(".sb-bank-name").textContent = `${label(first)}–${label(first + 9)}`;
    const btns = Array.from({ length: 10 }, (_, k) => {
      const i = first + k;
      return `<button type="button" class="sb-preset ${i === idx ? "on" : ""}" data-index="${i}" ${canSwitch() ? "" : "disabled"}>
        <b>${label(i)}</b><span>${esc(nameOf(i) || "—")}${i === idx && unsaved() ? " *" : ""}</span></button>`;
    }).join("");
    setHtml($(".sb-ten"), btns);
    $(".sb-presets-hint").textContent = phoneAsks()
      ? "The phone is asking whether to save the changes first: answer there."
      : prefsOf(info).confirm
        ? "Tap a preset to select it on the pedal. With unsaved changes, the board offers to save them first."
        : "Tap a preset to select it on the pedal. Unsaved changes are lost when it switches.";
    $(".sb-presets").hidden = tab !== "presets";
    $(".sb-configs").hidden = tab !== "configs";
    box.querySelectorAll(".sb-tab").forEach((t) => t.classList.toggle("on", t.dataset.tab === tab));
  }

  function drawConfigs() {
    $(".sb-capture").disabled = !canEdit();
    $(".sb-file-save").disabled = !plays() || !view.configs.length;
    $(".sb-file-load").disabled = !plays() || !!view.done;
    const rows = view.configs.map((c) => {
      const what = Object.keys(c.modules).filter((k) => k !== "9").map((k) => lib.moduleName(Number(k))).join(", ");
      return `<div class="sb-config"><div class="sb-config-text" role="button" tabindex="0" data-id="${esc(c.id)}" title="What ${esc(c.name)} sets"><b>${esc(c.name)}</b><span class="muted">${esc(what || "preset only")}</span>
          <span class="sb-tags">${c.tags.map((t) => `<i>${esc(t)}</i>`).join("")}</span></div>
        <button type="button" class="sb-btn sb-apply" data-id="${esc(c.id)}" ${canSwitch() ? "" : "disabled"}>Load</button>
        <button type="button" class="sb-btn sb-delete" data-id="${esc(c.id)}" aria-label="Delete ${esc(c.name)}" ${plays() && !view.done ? "" : "disabled"}>✕</button></div>`;
    }).join("");
    const list = rows || `<div class="sb-empty muted">No configurations yet. Shape the sound, then Save configuration… to put it on a quick slot of the phone or on a footswitch.</div>`;
    if (setHtml($(".sb-config-list"), list)) touchScroll($(".sb-config-list"));
  }

  // ---- sheets ----------------------------------------------------------------------------------------------------
  function openSheet(inner, wireIt) {
    const wrap = $(".sb-sheet-wrap");
    $(".sb-sheet").onclick = null; // a sheet's own handler on the container must not answer the next sheet's buttons
    $(".sb-sheet").innerHTML = inner;
    wrap.hidden = false;
    $(".sb-sheet").querySelectorAll(".sb-scroll").forEach(touchScroll);
    wireIt($(".sb-sheet"));
  }
  function closeSheet() {
    $(".sb-sheet-wrap").hidden = true;
    if (waiting.length) setTimeout(nextWaiting); // (after the button that closed it has run)
    if (!asking) return;
    asking = false;
    if (plays()) ctx.act(playerSeat(), "confirm", { from: "board", on: false });
  }
  const sheetOpen = () => !$(".sb-sheet-wrap").hidden;
  /**
   * Questions that do not come from a touch here (a rename asked on the phone, an answer that came later) wait while
   * another sheet is open, rather than replace it and lose what it asked; each opens when the sheet before it closed.
   */
  const waiting = [];
  function whenFree(open) {
    if (sheetOpen() || asking || waiting.length) waiting.push(open);
    else open();
  }
  function nextWaiting() {
    // (one that opens nothing, a rename the pedal has switched away from, lets the next one ask)
    while (!dead && !sheetOpen() && waiting.length) waiting.shift()();
  }

  /**
   * A question in the board's sheet: Cancel, then `buttons` ({ label, run, primary?, cls? }). Each closes the sheet
   * before it runs.
   */
  function ask(title, text, buttons) {
    const btns = buttons.map((b, k) => `<button type="button" class="sb-btn ${b.primary ? "primary sb-yes" : b.cls ?? ""}" data-k="${k}">${esc(b.label)}</button>`);
    openSheet(
      `<div class="sb-sheet-head"><div class="sb-sheet-title">${esc(title)}</div></div><p class="sb-sheet-text">${esc(text)}</p>
      <div class="sb-sheet-btns"><button type="button" class="sb-btn sb-no">Cancel</button>${btns.join("")}</div>`,
      (el) => {
        el.querySelector(".sb-no").onclick = closeSheet;
        el.querySelectorAll(".sb-sheet-btns [data-k]").forEach((b) => (b.onclick = () => (closeSheet(), buttons[Number(b.dataset.k)].run())));
      },
    );
  }

  /** Something to read, with OK. */
  const tell = (title, text) => ask(title, text, [{ label: "OK", primary: true, run: () => {} }]);

  /**
   * A switch to another preset asked for on the board (`go` carries it out). With the setting on and unsaved changes,
   * the board asks first whether to save them; the phone cannot switch while it asks.
   */
  async function switchFromBoard(target, go, takeOver = false) {
    if (!(takeOver ? canEdit() : canSwitch()) || asking) return;
    if (!takeOver && (!prefsOf(info).confirm || dirty !== true)) return later(go);
    const now = current();
    asking = true; // (first, so a second tap meanwhile asks nothing)
    const r = await Promise.resolve(ctx.act(playerSeat(), "confirm", { from: "board", on: true, ...(takeOver ? { takeOver } : {}) })).catch(() => null);
    if (!asking) return; // closed meanwhile (the pedal switched by itself)
    if (!r?.ok) {
      asking = false;
      return nextWaiting();
    }
    const { factory, title, text } = switchQuestion(now, target ?? now, nameOf(now));
    ask(
      title,
      text,
      [
        { label: "Discard and switch", cls: "sb-discard", run: () => later(go) },
        // (the save is for the preset asked about: `now`, not whatever plays when the job runs)
        ...(factory ? [] : [{ label: "Save and switch", primary: true, run: () => later(async () => (await saveAsked(now, "board"), await go())) }]),
      ],
    );
  }

  /** The player's phone is gone while its "save before switching?" question is open: nobody could answer it. */
  const phoneGone = () => plays() && phoneAsks() && info.players.find((p) => p.seat === playerSeat())?.connected === false;
  /**
   * The phone stays away for a moment: the board asks its question in its place (E-023), and the phone closes its own when
   * it is back. Another sheet here comes first. Nothing is saved, lost or switched without an answer.
   */
  let goneTimer = null;
  function watchPhone() {
    if (phoneGone()) goneTimer ??= setTimeout(takeQuestion, PHONE_GONE_MS);
    else {
      clearTimeout(goneTimer);
      goneTimer = null;
    }
  }
  function takeQuestion() {
    goneTimer = null;
    if (dead || !phoneGone()) return;
    if (asking || !$(".sb-sheet-wrap").hidden) return watchPhone();
    const w = view.wants, c = w?.config ? view.configs.find((x) => x.id === w.config) : null;
    if (c) switchFromBoard(c.preset, () => applyConfig(c, false), true);
    else if (w?.index !== undefined) switchFromBoard(w.index, () => select(w.index), true);
    else ctx.act(playerSeat(), "confirm", { from: "deck", on: false }); // about a configuration that is gone
  }

  function openEffects() {
    const l = live();
    if (!canEdit() || selected === PRESET_TILE || !l) return;
    const m = lib.editedModule(l, selected);
    const effects = lib.effectsOf(m);
    openSheet(
      `<div class="sb-sheet-head"><div class="sb-sheet-title">${esc(lib.moduleName(selected))}${m === 9 ? " · Clone" : ""}: choose an effect</div>
        <button type="button" class="sb-btn sb-close">Close</button></div>
      <div class="sb-models sb-scroll">${effects.map((e, k) => `<button type="button" class="sb-model-card ${e.id === l.effects[m] ? "on" : ""}" data-id="${e.id}">
        <span>${String(k + 1).padStart(2, "0")}</span><b>${esc(e.name)}</b></button>`).join("")}</div>`,
      (el) => {
        el.querySelector(".sb-close").onclick = closeSheet;
        scrollTo(el.querySelector(".sb-models"), el.querySelector(".sb-model-card.on"));
        el.querySelector(".sb-models").onclick = (e) => {
          const b = e.target.closest(".sb-model-card");
          if (!b) return;
          setEffect(m, Number(b.dataset.id));
          closeSheet();
        };
      },
    );
  }

  /** A sheet's list that scrolls (openSheet gave it the wide bar), with the chosen entry in view. */
  function scrollTo(list, chosen) {
    if (chosen) list.scrollTop = chosen.offsetTop - list.offsetTop - (list.clientHeight - chosen.offsetHeight) / 2;
  }

  /**
   * All 100 presets, a row of ten each: user presets P01–P50, then factory presets F01–F50. The ten shown on the
   * right and the playing preset are marked, the playing one with * for unsaved changes. A preset selects it on the
   * pedal (asking about unsaved changes, as the side panel does); a row's name only shows those ten.
   */
  function openBanks() {
    if (!lib) return;
    const now = playing(), mark = unsaved() ? " *" : "";
    const rows = Array.from({ length: 10 }, (_, b) => {
      const cells = Array.from({ length: 10 }, (_, k) => {
        const i = b * 10 + k;
        const on = i === now;
        return `<button type="button" class="sb-bk-preset ${on ? "on" : ""}" data-bank="${b}" data-index="${i}"${on ? ' aria-current="true"' : ""}><b>${label(i)}</b><span>${esc(nameOf(i) || "—")}${on ? mark : ""}</span></button>`;
      }).join("");
      const sel = b === bank;
      return `${b === 5 ? `<div class="sb-bk-sep sb-eyebrow">Factory presets</div>` : b === 0 ? `<div class="sb-bk-sep sb-eyebrow">User presets</div>` : ""}<div class="sb-bk-row ${sel ? "sel" : ""}"><button type="button" class="sb-bk-num" data-bank="${b}" aria-label="Show ${label(b * 10)} to ${label(b * 10 + 9)}">${label(b * 10)}</button>${cells}</div>`;
    }).join("");
    openSheet(
      `<div class="sb-sheet-head"><div class="sb-sheet-title">Presets</div>
        <div class="sb-sheet-head-btns"><button type="button" class="sb-btn sb-reload" ${canSwitch() ? "" : "disabled"}>Reload saved</button>
        <button type="button" class="sb-btn sb-close">Close</button></div></div>
      <div class="sb-banks sb-scroll">${rows}</div>`,
      (el) => {
        el.querySelector(".sb-close").onclick = closeSheet;
        el.querySelector(".sb-reload").onclick = askReload;
        scrollTo(el.querySelector(".sb-banks"), el.querySelector(".sb-bk-row.sel"));
        el.querySelector(".sb-banks").onclick = (e) => {
          const b = e.target.closest("[data-bank]");
          if (!b) return;
          bank = Number(b.dataset.bank);
          closeSheet();
          draw(true);
          if (b.dataset.index !== undefined && canSwitch()) {
            const i = Number(b.dataset.index);
            switchFromBoard(i, () => select(i));
          }
        };
      },
    );
  }

  /** Back to the saved preset: the pedal selects the playing preset again, which drops its unsaved changes. */
  function askReload() {
    if (!canSwitch()) return;
    const l = label(current());
    ask(
      "Reload the saved preset?",
      dirty === false
        ? `${l} has no unsaved changes. Reloading selects it again from the pedal's memory.`
        : `Reloading selects ${l} again from the pedal's memory, so its unsaved changes are lost. The pedal keeps unsaved changes only for the preset that plays.`,
      [{ label: "Reload", primary: true, run: reloadCurrent }],
    );
  }
  const reloadCurrent = () => later(() => select(current()));

  function openSave() {
    if (!canSave()) return;
    // writing a user preset (11 4A) always asks first, and only its yes passes the library's confirm (E-005, E-006)
    const i = current();
    const name = saveName(i);
    ask(
      `Save preset ${label(i)}?`,
      `This overwrites the preset stored in ${label(i)} ("${name}") on the pedal with the sound it plays now, under the same name. The pedal keeps it without the table.`,
      [{ label: `Save to ${label(i)}`, primary: true, run: () => later(() => saveAsked(i, "board")) }],
    );
  }
  /** The name a save keeps: the preset's own, or its label if the pedal holds one it would not take back. */
  const saveName = (i) => (isValidName(nameOf(i)) ? nameOf(i) : label(i));

  /** Store the sound the pedal plays now in the current user preset; the library reads it back and checks it. */
  async function storeCurrent() {
    const c = client();
    const i = current();
    if (!c || i === null || i >= USER_PRESETS) return;
    const { preset: kept } = await c.savePreset(i, saveName(i), { confirm: true });
    // (a knob turned on the pedal meanwhile is not in what was stored: it stays unsaved)
    dirty = ["volume", "bpm", "enabledMask", "chain", "effects", "values"].some((k) => JSON.stringify(kept[k]) !== JSON.stringify(live()?.[k]));
    reportLive();
  }

  /**
   * A new name for the playing user preset, typed on the phone: asked here before it is written (E-006), once the
   * board's open question or sheet is closed.
   */
  function askRename(index, name) {
    whenFree(() => openRename(index, name));
  }
  function openRename(index, name) {
    if (index !== current()) return notice(`not renamed: the phone asked about ${label(index)}, the pedal plays ${label(current())}`);
    ask(
      `Rename ${label(index)}?`,
      `The phone asks to rename ${label(index)} "${nameOf(index) || "—"}" to "${name}". This changes the name stored on the pedal; the sound stays as it is stored.`,
      [{ label: "Rename", primary: true, run: () => later(async () => {
        if (index !== current()) return notice(`not renamed: the pedal plays ${label(current())} now`);
        await client()?.renamePreset(index, name, { confirm: true });
      }) }],
    );
  }

  /** Tap "Connected": let go of the pedal, after asking, so another program can use it. */
  function askDisconnect() {
    if (!plays() || !conn || state.key !== "connected") return;
    const unsavedNote = dirty === true ? " The unsaved changes stay on the pedal until it switches presets; Save preset… keeps them." : "";
    ask("Disconnect the pedal?", `The table lets go of the Smart Box, so the Smart Box Editor web app (${EDITOR_URL}) can use it. The pedal keeps playing.${unsavedNote} Connect pedal connects again.`, [{
      label: "Disconnect",
      primary: true,
      run: () => {
        released = true;
        letGo();
        status("released");
        draw(true);
      },
    }]);
  }

  /** Deleting a configuration takes it from the table for everyone, without undo: ask first. */
  function confirmDelete(c) {
    const tags = c.tags.filter((t) => !t.startsWith("on "));
    ask(`Delete "${c.name}"?`, `${tags.length ? `It is on ${tags.join(" and ")}. ` : ""}It is gone for everyone who plays at this table; a file saved before keeps it.`, [{
      label: "Delete",
      primary: true,
      run: () => plays() && ctx.act(playerSeat(), "edit", { id: c.id, remove: true }),
    }]);
  }

  /** All configurations into one file on this computer. */
  function saveFile() {
    const list = forTable(view.configs);
    if (!list.length) return;
    ask(`Save all ${list.length} configurations to a file?`, "The browser saves one file with every configuration. Load all from file… brings them back, here or on another table.", [{ label: "Save to file", primary: true, run: () => {
      const blob = new Blob([JSON.stringify({ format: FILE_FORMAT, version: 1, configs: list }, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `smartbox-configurations-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } }]);
  }

  /** A file chosen with Load all from file…: after asking, its configurations replace the table's. */
  async function loadFile(file) {
    let list;
    try {
      const data = JSON.parse(await file.text());
      list = data?.format === FILE_FORMAT && Array.isArray(data.configs) ? data.configs : null;
    } catch {
      list = null;
    }
    if (!list) return tell("Not a configurations file", `${file.name} is not a file saved with Save all to file….`);
    const have = view.configs.length;
    ask(
      `Load ${list.length} configurations from ${file.name}?`,
      `They replace ${have ? `the ${have} configurations` : "the configurations"} this table keeps, for everyone who plays here, quick slots and footswitches included.${have ? " Save all to file… first keeps the current ones." : ""}`,
      [{
        label: "Load all",
        primary: true,
        run: async () => {
          const r = await ctx.act(playerSeat(), "configs", { list, replace: true });
          if (r && !r.ok) whenFree(() => tell("Not loaded", r.reason || "The game did not take the file."));
        },
      }],
    );
  }

  /**
   * Module cards for a sheet: [module, {on, effect, values}] → name, switch, effect and (when on) its values. `l` is
   * a live-like object for the values' formatting (Sync).
   */
  function modulesHtml(entries) {
    return entries.map(([m, s]) => {
      const effect = lib.effectOf(m, s.effect);
      const l = { values: { [m]: s.values } };
      const vals = s.on && effect
        ? effect.params.map((p) => `<span><i>${esc(p.name)}</i> ${esc(lib.formatParam(l, m, p, s.values[p.id]))}</span>`).join("")
        : "";
      return `<div class="sb-cfg-mod ${s.on || m === 9 ? "" : "off"}"><div class="sb-cfg-mod-head"><b>${esc(m === 9 ? "AMP · Clone" : lib.moduleName(m))}</b>
        <span>${m === 9 ? "" : s.on ? "On · " : "Off · "}${esc(effect?.name ?? `effect ${s.effect}`)}</span></div>${vals ? `<div class="sb-cfg-vals">${vals}</div>` : ""}</div>`;
    }).join("");
  }

  /** The current preset as the pedal plays it: every module with its switch, effect and values; nothing to change. */
  function openPresetInfo() {
    const l = live();
    if (!lib || !l) return;
    const i = current();
    const order = lib.chainOf(l).map((m) => [lib.editedModule(l, m), { on: lib.isOn(l, m), effect: l.effects[lib.editedModule(l, m)], values: l.values[lib.editedModule(l, m)] }]);
    openSheet(
      `<div class="sb-sheet-head"><div class="sb-sheet-title">${esc(label(i))} · ${esc(nameOf(i) || "—")}${dirty === true ? " *" : ""}</div></div>
      <p class="sb-sheet-text">Volume ${l.volume} · Tempo ${l.bpm} BPM · ${l.chain.filter((m) => m !== 9).map((m) => lib.moduleName(m)).join(" → ")}</p>
      <div class="sb-cfg-mods sb-scroll">${modulesHtml(order)}</div>
      <p class="sb-sheet-text muted">As the pedal plays it now${dirty === true ? ", with unsaved changes (*). Reset goes back to the saved preset" : ""}. Change modules in the signal chain above, or in the Smart Box Editor web app.</p>
      <div class="sb-sheet-btns">${dirty !== false ? `<button type="button" class="sb-btn sb-reset" ${canSwitch() ? "" : "disabled"}>Reset</button>` : ""}<button type="button" class="sb-btn primary sb-no">Close</button></div>`,
      (el) => {
        el.querySelector(".sb-no").onclick = closeSheet;
        const r = el.querySelector(".sb-reset");
        if (r) r.onclick = () => (closeSheet(), canSwitch() && reloadCurrent());
      },
    );
  }

  /** Load a configuration on the pedal: one on another preset switches to it first (asking about unsaved changes). */
  function loadConfig(c) {
    if (c.preset !== null && c.preset !== current()) switchFromBoard(c.preset, () => applyConfig(c, false));
    else if (canSwitch()) later(() => applyConfig(c, false));
  }

  /** What a configuration sets: its preset, slot and footswitch, and each stored module with its values. */
  function openConfig(c) {
    if (!lib) return;
    const where = [
      c.preset !== null ? `Selects ${esc(label(c.preset))} ${esc(nameOf(c.preset))} first.` : "Changes the preset that plays.",
      ...c.tags.filter((t) => !t.startsWith("on ")).map((t) => esc(t)),
    ].join(" · ");
    const mods = modulesHtml(Object.entries(c.modules).map(([k, m]) => [Number(k), m]));
    openSheet(
      `<div class="sb-sheet-head"><div class="sb-sheet-title">${esc(c.name)}</div></div>
      <p class="sb-sheet-text">${where}</p>
      <div class="sb-cfg-mods sb-scroll">${mods || `<div class="muted">No module settings: it only selects the preset.</div>`}</div>
      <p class="sb-sheet-text muted">The other modules stay as they are. Load sets these values on the pedal now, as unsaved changes; Save preset… keeps them.</p>
      <div class="sb-sheet-btns"><button type="button" class="sb-btn sb-no">Close</button>
        <button type="button" class="sb-btn primary sb-yes" ${canSwitch() ? "" : "disabled"}>Load</button></div>`,
      (el) => {
        el.querySelector(".sb-no").onclick = closeSheet;
        el.querySelector(".sb-yes").onclick = () => {
          closeSheet();
          loadConfig(c);
        };
      },
    );
  }

  function openCapture() {
    if (!canEdit()) return;
    // the preset and its sound as the sheet shows them, whatever the pedal selects while it is open (E-021)
    const i = current(), l = structuredClone(live());
    const chain = lib.chainOf(l);
    // the modules changed here since the preset was selected, else the ones that are on
    const pick = new Set(touched.size ? chain.filter((m) => touched.has(m)) : chain.filter((m) => lib.isOn(l, m)));
    const quick = Array.from({ length: view.quickSlots }, (_, q) => q);
    let slot = quick.find((q) => !view.configs.some((c) => c.slot === q)) ?? null;
    let trigger = false, withPreset = false;
    const used = (q) => view.configs.find((c) => c.slot === q)?.name;
    const render = () => `<div class="sb-sheet-head"><div class="sb-sheet-title">Save a configuration</div>
        <button type="button" class="sb-btn sb-close">Cancel</button></div>
      <div class="sb-cap-row"><div class="sb-cap-label">Modules it sets</div><div class="sb-cap-mods">
        ${chain.map((m) => `<button type="button" class="sb-chip ${pick.has(m) ? "on" : ""}" data-mod="${m}">${esc(lib.moduleName(m))}${lib.isOn(l, m) ? "" : " (off)"}${touched.has(m) ? " •" : ""}</button>`).join("")}</div></div>
      <div class="sb-cap-row"><div class="sb-cap-label">Quick slot on the phone</div><div class="sb-cap-mods">
        <button type="button" class="sb-chip ${slot === null ? "on" : ""}" data-slot="-1">None</button>
        ${quick.map((q) => `<button type="button" class="sb-chip ${slot === q ? "on" : ""}" data-slot="${q}">${q + 1}${used(q) ? " ↺" : ""}</button>`).join("")}</div></div>
      <div class="sb-cap-row"><div class="sb-cap-label">Options</div><div class="sb-cap-mods">
        <button type="button" class="sb-chip ${withPreset ? "on" : ""}" data-opt="preset">Select ${esc(label(i))} first</button>
        <button type="button" class="sb-chip ${trigger ? "on" : ""}" data-opt="trigger">Apply when ${esc(label(i))} is chosen on the pedal</button></div></div>
      <p class="sb-sheet-text muted">Each module is kept exactly as it is now: on or off, its effect and its values. • changed here since the
        preset was selected. ↺ the slot is taken; this
        configuration replaces it there. The name can be changed on the phone.</p>
      <div class="sb-sheet-btns"><button type="button" class="sb-btn primary sb-yes" ${pick.size || withPreset ? "" : "disabled"}>Save configuration</button></div>`;
    const wireIt = (el) => {
      el.querySelector(".sb-close").onclick = closeSheet;
      el.onclick = (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        if (b.dataset.mod) pick.has(Number(b.dataset.mod)) ? pick.delete(Number(b.dataset.mod)) : pick.add(Number(b.dataset.mod));
        else if (b.dataset.slot) slot = b.dataset.slot === "-1" ? null : Number(b.dataset.slot);
        else if (b.dataset.opt === "preset") withPreset = !withPreset;
        else if (b.dataset.opt === "trigger") trigger = !trigger;
        else if (b.classList.contains("sb-yes")) {
          const n = view.configs.length + 1;
          const mods = chain.filter((m) => pick.has(m));
          const names = mods.map((m) => lib.moduleName(m));
          const name = `${names.slice(0, 2).join("+") || "Preset"}${names.length > 2 ? "+…" : ""} ${label(i)}`.slice(0, 24);
          // the AMP keeps its side too: amp models, or Clone with the Clone's effect and values
          const keys = mods.flatMap((m) => (m === 3 && lib.usesClone(l) ? [3, 9] : [m]));
          const config = {
            id: `c${Date.now().toString(36)}${n}`,
            name,
            slot,
            trigger: trigger ? i : null,
            preset: withPreset ? i : null,
            modules: Object.fromEntries(keys.map((m) => [String(m), lib.snapModule(l, m)])),
            clone: mods.includes(3) ? lib.usesClone(l) : null,
          };
          closeSheet();
          tab = "configs";
          // a refused one (at most 32 configurations) says why, as Load all from file… does
          Promise.resolve(ctx.act(playerSeat(), "capture", { config }))
            .then((r) => r && !r.ok && whenFree(() => tell("Not saved", r.reason || "The game did not take the configuration.")))
            .catch(() => {});
          return;
        } else return;
        el.innerHTML = render();
        wireIt(el);
      };
    };
    openSheet(render(), wireIt);
  }

  // ---- touch -----------------------------------------------------------------------------------------------------
  $(".sb-connect").addEventListener("click", () => connect(true));
  $(".sb-conn-text").addEventListener("click", askDisconnect);
  $(".sb-dot").addEventListener("click", askDisconnect);
  $(".sb-notice-connect").addEventListener("click", () => connect(true));
  $(".sb-save").addEventListener("click", openSave);
  $(".sb-now").addEventListener("click", openPresetInfo);
  $(".sb-model").addEventListener("click", openEffects);
  $(".sb-capture").addEventListener("click", openCapture);
  $(".sb-file-save").addEventListener("click", saveFile);
  $(".sb-file-load").addEventListener("click", () => $(".sb-file-input").click());
  $(".sb-file-input").addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) loadFile(f);
  });
  $(".sb-sheet-wrap").addEventListener("click", (e) => e.target === $(".sb-sheet-wrap") && closeSheet());
  box.querySelector(".sb-tabs").addEventListener("click", (e) => {
    const t = e.target.closest(".sb-tab");
    if (t) (tab = t.dataset.tab), draw(true);
  });
  $(".sb-bank-prev").addEventListener("click", () => ((bank = (bank + 9) % 10), draw(true)));
  $(".sb-bank-next").addEventListener("click", () => ((bank = (bank + 1) % 10), draw(true)));
  $(".sb-bank-name").addEventListener("click", openBanks);
  $(".sb-ten").addEventListener("click", (e) => {
    const b = e.target.closest(".sb-preset");
    if (b) switchFromBoard(Number(b.dataset.index), () => select(Number(b.dataset.index)));
  });
  box.addEventListener("click", (e) => {
    const pw = e.target.closest("[data-power]");
    if (pw && pw.dataset.power !== PRESET_TILE) return toggle(Number(pw.dataset.power));
    const tile = e.target.closest(".sb-tile-body");
    if (tile) {
      selected = tile.dataset.slot === PRESET_TILE ? PRESET_TILE : Number(tile.dataset.slot);
      draw(true);
      return;
    }
    const mode = e.target.closest(".sb-amp-mode");
    if (mode) return setClone(mode.dataset.clone === "1");
    const mv = e.target.closest(".sb-move-btn");
    if (mv) return move(Number(mv.dataset.dir));
    if (e.target.closest(".sb-tap") && canEdit()) editLater((c) => c?.tapTempo());
  });
  $(".sb-config-list").addEventListener("click", (e) => {
    const b = e.target.closest(".sb-apply, .sb-config-text, .sb-delete");
    const c = b && configById(b.dataset.id);
    if (!c) return;
    if (b.matches(".sb-apply")) loadConfig(c);
    else if (b.matches(".sb-config-text")) openConfig(c);
    else if (plays()) confirmDelete(c);
  });

  // faders: drag anywhere on the track; − and + step by one step
  const faders = $(".sb-faders");
  /** One drag per finger (pointerId → fader), so two faders move at once on a multitouch screen. */
  const drags = new Map();
  /** Send a fader's value: a parameter of the open module, or the preset's volume or tempo. */
  function setItem(it, raw) {
    const v = lib.snap(raw, it);
    if (v === it.value && !shown.has(it.key)) return;
    if (shown.get(it.key) === v) return;
    if (it.key === "volume") return sendLatest("volume", v, (x) => client()?.setPresetVolume(x, { readBack: false }));
    if (it.key === "bpm") return sendLatest("bpm", v, (x) => client()?.setTempo(x, { readBack: false }));
    const [m, p] = it.key.split(".").map(Number);
    touch(m);
    sendLatest(it.key, v, (x) => client()?.setParameter(m, p, x, { readBack: false }));
  }
  const itemAt = (i) => editorItems()?.items[i];
  const follow = (d, y) => {
    const it = itemAt(d.i);
    if (!it || it.kind !== "fader") return;
    // (turned to a north player, the track's low end is at the top of the screen)
    const f = Math.min(1, Math.max(0, (info.rotation === 180 ? y - d.rect.top : d.rect.bottom - y) / d.rect.height));
    setItem(it, it.min + f * (it.max - it.min));
    drawEditor();
  };
  faders.addEventListener("pointerdown", (e) => {
    const track = e.target.closest(".sb-f-track");
    if (!track || !canEdit()) return;
    const d = { i: Number(track.dataset.i), rect: track.getBoundingClientRect() };
    drags.set(e.pointerId, d);
    track.setPointerCapture(e.pointerId);
    follow(d, e.clientY);
  });
  faders.addEventListener("pointermove", (e) => {
    const d = drags.get(e.pointerId);
    if (d && canEdit()) follow(d, e.clientY);
  });
  const endDrag = (e) => {
    if (!drags.delete(e.pointerId)) return;
    if (!drags.size) finishSends();
  };
  faders.addEventListener("pointerup", endDrag);
  faders.addEventListener("pointercancel", endDrag);
  faders.addEventListener("click", (e) => {
    if (!canEdit()) return;
    const sw = e.target.closest(".sb-switch");
    if (sw) {
      const it = itemAt(Number(sw.dataset.i));
      if (!it) return;
      const l = live();
      const m = lib.editedModule(l, selected);
      if (it.governed) return setSync(m, it.governed, !it.value);
      const p = it.p;
      touch(m);
      editLater((c) => c?.setParameter(m, p.id, it.value ? 0 : 1));
      return;
    }
    const b = e.target.closest(".sb-f-dec, .sb-f-inc");
    if (!b) return;
    const it = itemAt(Number(b.dataset.i));
    if (!it) return;
    setItem(it, it.value + (b.classList.contains("sb-f-inc") ? it.step : -it.step));
    drawEditor();
    finishSends();
  });

  // ---- the table's click track -----------------------------------------------------------------------------------
  let audio = null, clickTimer = null, nextAt = 0, beat = 0, clickRun = -1;
  function tickClick() {
    const c = view?.click;
    if (!audio || !c?.on) return;
    const vol = prefsOf(info).volume / 100;
    if (nextAt < audio.currentTime) nextAt = audio.currentTime + 0.02; // (the page slept: no burst of the beats missed)
    while (nextAt < audio.currentTime + 0.12) {
      if (vol > 0 && info?.sound !== false) {
        const o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = beat % c.beats === 0 ? 1760 : 1175;
        g.gain.setValueAtTime(0.0001, nextAt);
        g.gain.exponentialRampToValueAtTime(0.6 * vol, nextAt + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, nextAt + 0.05);
        o.connect(g).connect(audio.destination);
        o.start(nextAt);
        o.stop(nextAt + 0.06);
      }
      beat++;
      nextAt += 60 / view.tempo;
    }
  }
  function syncClick() {
    const c = view?.click;
    const want = plays() && !!c?.on && !view.done;
    if (!want) {
      if (clickTimer) clearInterval(clickTimer), (clickTimer = null);
      return;
    }
    audio = sharedAudio();
    if (!audio) return;
    if (c.run !== clickRun || !clickTimer) {
      clickRun = c.run;
      beat = 0;
      nextAt = audio.currentTime + 0.1;
    }
    clickTimer ??= setInterval(tickClick, 25);
  }

  const inst = {
    /** The settings window's Connect the pedal again: let go, let the ports rest, connect (E-002). */
    reconnect() {
      if (!plays()) return;
      released = false;
      letGo().then(() => {
        status("resting");
        clearTimeout(restTimer);
        restTimer = setTimeout(() => connect(true), REST_MS);
      });
    },
    update(v, _events, i) {
      view = v;
      info = i;
      seatPlates(root, info).classList.toggle("sb-north", info.rotation === 180);
      box.classList.toggle("sb-north", info.rotation === 180);
      const local = plays();
      syncTable();
      box.classList.toggle("sb-remote", !local);
      const away = $(".sb-away");
      away.hidden = local;
      if (!local) {
        const me = info.players.find((p) => p.seat === v.seat);
        away.innerHTML = `<div class="sb-away-box">The pedal is connected to the table's own screen; ${esc(me?.name ?? "the player")} controls it there.</div>`;
      }
      loadLib().then(() => {
        if (dead) return;
        // the first time the board is the table's: connect by itself if the browser allows MIDI already (E-002);
        // later, plugging the pedal in (onPorts) or a touch connects
        if (local && !startedAuto) {
          startedAuto = true;
          connect(false);
        }
        // commands still in the view were not acknowledged yet: carry them out (each once)
        if (lastDone === 0 && v.commands.length) finished = lastDone = v.commands[0].n - 1;
        runCommands();
        if (Object.keys(pending).length) sendReports(); // (what the table did not take, or what waited)
        // a question this board had open before it was reloaded is gone: said once
        if (!v.confirming) leftoverCleared = false;
        else if (local && v.confirming === "board" && !asking && !leftoverCleared) {
          leftoverCleared = true;
          ctx.act(playerSeat(), "confirm", { from: "board", on: false });
        }
        watchPhone();
        syncClick();
        draw();
      });
    },
    destroy() {
      dead = true;
      clearTimeout(goneTimer);
      clearTimeout(tableRetry);
      clearTimeout(reportTimer);
      clearTimeout(noticeTimer);
      clearTimeout(restTimer);
      if (frame) cancelAnimationFrame(frame);
      access?.removeEventListener?.("statechange", onPorts);
      if (clickTimer) clearInterval(clickTimer);
      letGo();
      box.remove();
    },
  };
  inst.settings = (args) => settings(args, () => inst.reconnect());
  return inst;
}
