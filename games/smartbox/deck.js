// Smart Box on the player's phone: a hands-free remote while playing. The game's tabs sit at the top, under the
// platform's, then the current preset's card on every tab, then the tab. Preset: stepping presets, the quick slots
// and renaming the preset. Rhythm: the pedal's drum machine (sent by control change, shown as last sent: the pedal
// reports none of it) and the table's click track. Pedal: tuner, looper, the configurations and the connection.
// The game is left through the platform's player tab. Everything for the pedal goes to the board as an intent; the
// board sends it (E-002, E-003).
import { esc, useStyles } from "/shared/board-kit.js";
/** The version the table loaded this file with (`?v=…`): the stylesheet and the library too. */
const VERSIONED = new URL(import.meta.url).search;

const ID = "smartbox";
const LONG_MS = 550;
const PRESETS = 100;
const USER_PRESETS = 50;
/** The ten metronome types of control change 94 (the library's DRUM_RHYTHMS, needed before it loads). */
const RHYTHMS = ["1/4", "2/4", "3/4", "4/4", "5/4", "6/4", "7/4", "6/8", "7/8", "9/8"];
/** Volumes the phone sends: fixed values, never a step from a value nobody knows (E-008). */
const LEVELS = [0, 20, 40, 60, 80, 100];

/** "P03" for preset 2, as the library's presetLabel, without it. */
const labelOf = (i) => (i === null || i === undefined ? "" : `${i < USER_PRESETS ? "P" : "F"}${String((i % USER_PRESETS) + 1).padStart(2, "0")}`);

export function mount(root, ctx) {
  useStyles(`/games/${ID}/deck.css${VERSIONED}`);
  root.innerHTML = `<div class="sd">
    <nav class="sd-tabs" role="tablist">
      <button type="button" class="sd-tab on" data-tab="play" role="tab">Preset</button>
      <button type="button" class="sd-tab" data-tab="rhythm" role="tab">Rhythm</button>
      <button type="button" class="sd-tab" data-tab="pedal" role="tab">Pedal</button>
    </nav>
    <div class="card sd-now" role="button" tabindex="0"><div class="sd-now-top"><div class="eyebrow sd-label"></div><span class="sd-pv muted"></span></div>
      <div class="sd-name"></div><div class="sd-conn muted"></div></div>
    <div class="sd-pages">
      <section class="sd-page sd-play" data-page="play">
        <div class="sd-step"><button type="button" class="sd-prev" aria-label="Previous preset">◀</button>
          <button type="button" class="sd-next" aria-label="Next preset">▶</button></div>
        <div class="sd-note muted sd-board-asks" hidden>The board is asking whether to save the changes first: answer there.</div>
        <div class="sd-slots"></div>
        <div class="sd-note muted sd-slots-note"></div>
        <button type="button" class="sd-rename">Rename preset…</button>
      </section>
      <section class="sd-page sd-rhythm" data-page="rhythm" hidden>
        <div class="card sd-drums"><div class="eyebrow">Pedal drum machine</div>
          <div class="sd-row2"><button type="button" class="sd-drum-play primary">Start drums</button><button type="button" class="sd-drum-screen">Drum screen</button></div>
          <div class="sd-sub">Metronome type</div><div class="sd-chips sd-rhythms"></div>
          <div class="sd-sub">Drum volume</div><div class="sd-chips sd-drum-vol"></div>
          <div class="sd-sub">Tempo (the preset's)</div>
          <div class="sd-bpm-row"><button type="button" class="sd-ptempo-minus" aria-label="Slower">−</button>
            <div class="sd-bpm sd-ptempo"><b></b><span>BPM</span></div><button type="button" class="sd-ptempo-plus" aria-label="Faster">+</button></div>
          <button type="button" class="sd-ptap">Tap tempo</button>
          <div class="sd-note muted sd-drums-note"></div></div>
        <div class="card sd-click"><div class="eyebrow">Table click</div>
          <div class="sd-bpm-row"><button type="button" class="sd-minus" aria-label="Slower">−</button>
            <div class="sd-bpm sd-ctempo"><b></b><span>BPM</span></div><button type="button" class="sd-plus" aria-label="Faster">+</button></div>
          <div class="sd-row2"><button type="button" class="sd-tap">Tap</button><button type="button" class="sd-start primary">Start</button></div>
          <div class="sd-row2"><button type="button" class="sd-follow" aria-pressed="false">Follow pedal tempo</button>
            <button type="button" class="sd-beats">4 beats</button></div>
          <div class="sd-note muted sd-tap-note"></div>
          <div class="sd-note muted">Played by the table's speakers, not through the pedal.</div></div>
      </section>
      <section class="sd-page sd-pedal" data-page="pedal" hidden>
        <div class="card sd-tuner"><div class="eyebrow">Tuner</div>
          <div class="sd-row2"><button type="button" class="sd-tuner-on" data-on="1">Open tuner</button><button type="button" class="sd-tuner-off" data-on="0">Close tuner</button></div>
          <div class="sd-note muted sd-tuner-note"></div></div>
        <div class="card sd-looper"><div class="eyebrow">Looper</div>
          <div class="sd-row2"><button type="button" class="sd-loop-screen" data-on="1">Open looper</button><button type="button" class="sd-loop-screen" data-on="0">Close looper</button></div>
          <div class="sd-row3"><button type="button" class="sd-loop" data-do="looperRecord">Rec</button><button type="button" class="sd-loop" data-do="looperPlay">Play</button><button type="button" class="sd-loop" data-do="looperStop">Stop</button></div>
          <button type="button" class="sd-loop-delete">Delete the loop…</button>
          <div class="sd-sub">Record volume</div><div class="sd-chips sd-loop-rec"></div>
          <div class="sd-sub">Play volume</div><div class="sd-chips sd-loop-play"></div>
          <div class="sd-sub">Placement</div>
          <div class="sd-row2"><button type="button" class="sd-place" data-place="pre">Pre</button><button type="button" class="sd-place" data-place="post">Post</button></div>
          <div class="sd-note muted sd-looper-note"></div></div>
        <div class="card sd-configs"><div class="eyebrow">Configurations</div><div class="sd-config-list"></div></div>
        <div class="card sd-status"><div class="eyebrow">Pedal</div><div class="sd-status-text"></div>
          <div class="sd-req muted">Requires a SONICAKE Smart Box (QME-20) with firmware V1.0.5, connected to the table by USB.</div></div>
      </section>
    </div>
    <div class="sd-ask-wrap sd-info-wrap" hidden><div class="card sd-ask sd-info" role="dialog" aria-labelledby="sd-info-title">
      <div class="sd-ask-title" id="sd-info-title"></div><div class="sd-info-mods"></div>
      <div class="sd-ask-text muted sd-info-note"></div>
      <div class="sd-ask-btns"><button type="button" class="primary sd-info-close">Close</button></div></div></div>
    <div class="sd-ask-wrap sd-cfg-wrap" hidden><div class="card sd-ask sd-info" role="dialog" aria-labelledby="sd-cfg-title">
      <div class="sd-ask-title sd-cfg-title" id="sd-cfg-title"></div><div class="sd-ask-text muted sd-cfg-where"></div><div class="sd-info-mods sd-cfg-mods"></div>
      <div class="sd-ask-btns"><button type="button" class="sd-cfg-rename">Rename</button><button type="button" class="sd-cfg-remove">Remove</button>
        <button type="button" class="primary sd-cfg-close">Close</button></div></div></div>
    <div class="sd-ask-wrap sd-q-wrap" hidden><div class="card sd-ask" role="alertdialog" aria-labelledby="sd-q-title">
      <div class="sd-ask-title sd-q-title" id="sd-q-title"></div><div class="sd-ask-text muted sd-q-text"></div>
      <div class="sd-ask-btns sd-q-btns"></div></div></div>
  </div>`;
  const $ = (s) => root.querySelector(s);
  let view = null, info = null, lib = null, taps = [], ptaps = [];
  /** The open "save before switching?" question: what to send once answered, and the preset it was about. */
  let pendingSwitch = null;
  /** A question left open in the view by this phone before a reload was closed (sent once). */
  let leftoverCleared = false;
  /** The configuration whose details are open. */
  let openId = null;

  import(ctx.assetUrl("smartbox.js") + VERSIONED).then((m) => {
    lib = m;
    draw();
  });

  /** Replace an element's content only when it changed (keeps a pressed button pressed). */
  const setHtml = (el, markup) => {
    if (el.dataset.html === markup) return;
    el.dataset.html = markup;
    el.innerHTML = markup;
  };
  const configById = (id) => view?.configs.find((c) => c.id === id);
  const send = (name, payload) => (view && !view.done ? ctx.send(name, payload) : null);
  const control = (name, value, extra = {}) => send("control", { control: name, value, ...extra });

  /** A question in the phone's window: `buttons` ({ label, run, primary?, cls? }) in order, each closes it first. */
  function question(title, text, buttons) {
    $(".sd-q-title").textContent = title;
    $(".sd-q-text").textContent = text;
    $(".sd-q-btns").replaceChildren(...buttons.map((b) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = [b.primary ? "primary" : "", b.cls ?? ""].join(" ").trim();
      el.textContent = b.label;
      el.onclick = () => (($(".sd-q-wrap").hidden = true), b.run());
      return el;
    }));
    $(".sd-q-wrap").hidden = false;
  }

  let tab = "play";
  function showTab(t) {
    tab = t;
    root.querySelectorAll(".sd-tab").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
    root.querySelectorAll(".sd-page").forEach((p) => (p.hidden = p.dataset.page !== t));
    draw();
  }

  /** Chips of fixed values; the one last sent is marked (null: none sent yet). */
  const chips = (values, now, text = String) => values.map((v) => `<button type="button" class="sd-chip ${v === now ? "on" : ""}" data-v="${v}">${esc(text(v))}</button>`).join("");
  const lastSent = (v, yes, no) => (v === null || v === undefined ? "not sent yet" : v ? yes : no);

  function draw() {
    if (!view) return;
    const p = view.pedal;
    const live = p.connected && !view.done;
    const known = p.current !== null && p.current !== undefined;
    // the preset card
    $(".sd-label").textContent = known ? `Preset ${labelOf(p.current)}` : "Smart Box";
    $(".sd-name").textContent = known ? `${p.names[p.current] || "—"}${p.dirty ? " *" : ""}` : "Waiting for the pedal";
    $(".sd-pv").textContent = live && p.volume !== null ? `Vol ${p.volume} · ${p.bpm} BPM` : "";
    $(".sd-conn").textContent = view.done ? "Done" : p.connected ? "" : p.text || "Connect the pedal on the board";
    const boardAsks = view.confirming === "board";
    $(".sd-prev").disabled = $(".sd-next").disabled = !live || boardAsks;
    $(".sd-board-asks").hidden = !boardAsks;
    $(".sd-rename").disabled = !live || !known || p.current >= USER_PRESETS;
    $(".sd-rename").textContent = known && p.current >= USER_PRESETS ? "Factory presets keep their names" : "Rename preset…";
    drawSlots(live && !boardAsks);
    drawConfigs();
    // Rhythm: the pedal's drums, as last sent
    const c = view.controls;
    const playing = c.drumPlaying === true;
    $(".sd-drum-play").textContent = playing ? "Stop drums" : "Start drums";
    $(".sd-drum-play").classList.toggle("on", playing);
    $(".sd-drum-play").classList.toggle("primary", !playing);
    $(".sd-drum-screen").textContent = c.drumEditor ? "Close drum screen" : "Open drum screen";
    setHtml($(".sd-rhythms"), chips(RHYTHMS.map((_, k) => k), c.drumRhythm, (k) => RHYTHMS[k]));
    setHtml($(".sd-drum-vol"), chips(LEVELS, c.drumVolume));
    $(".sd-ptempo b").textContent = p.bpm ?? "—";
    $(".sd-drums-note").textContent = `The pedal does not report its drums: shown as last sent from this table (drums ${lastSent(c.drumPlaying, "started", "stopped")}). The tempo is the preset's: a change is unsaved until Save preset… on the board.`;
    for (const s of [".sd-drum-play", ".sd-drum-screen", ".sd-ptempo-minus", ".sd-ptempo-plus", ".sd-ptap"]) $(s).disabled = !live;
    root.querySelectorAll(".sd-rhythms button, .sd-drum-vol button").forEach((b) => (b.disabled = !live));
    // Rhythm: the table's click
    const k = view.click;
    $(".sd-ctempo b").textContent = String(view.tempo);
    $(".sd-start").textContent = k.on ? "Stop" : "Start";
    $(".sd-start").classList.toggle("on", k.on);
    $(".sd-start").classList.toggle("primary", !k.on);
    $(".sd-follow").setAttribute("aria-pressed", String(k.follow));
    $(".sd-tap-note").textContent = k.follow
      ? "Following the pedal's tempo (the preset's, which its drums play at). Tapping here sets the table click only: it stops following."
      : "Tap twice to set the tempo; more taps are averaged.";
    $(".sd-beats").textContent = `${k.beats} ${k.beats === 1 ? "beat" : "beats"}`;
    for (const s of [".sd-start", ".sd-tap", ".sd-minus", ".sd-plus", ".sd-follow", ".sd-beats"]) $(s).disabled = view.done;
    // Pedal: tuner and looper, as last sent
    for (const [sel, now] of [[".sd-tuner-on, .sd-tuner-off", c.tuner], [".sd-loop-screen", c.looperScreen]]) {
      root.querySelectorAll(sel).forEach((b) => {
        b.classList.toggle("on", now !== null && (b.dataset.on === "1") === now);
        b.disabled = !live;
      });
    }
    $(".sd-tuner-note").textContent = `Last sent: ${lastSent(c.tuner, "open", "closed")}. The pedal does not report its tuner.`;
    root.querySelectorAll(".sd-loop").forEach((b) => {
      b.classList.toggle("on", c.looper === { looperRecord: "record", looperPlay: "play", looperStop: "stop" }[b.dataset.do]);
      b.disabled = !live;
    });
    $(".sd-loop-delete").disabled = !live;
    setHtml($(".sd-loop-rec"), chips(LEVELS, c.looperRecordVolume));
    setHtml($(".sd-loop-play"), chips(LEVELS, c.looperPlayVolume));
    root.querySelectorAll(".sd-loop-rec button, .sd-loop-play button").forEach((b) => (b.disabled = !live));
    root.querySelectorAll(".sd-place").forEach((b) => {
      b.classList.toggle("on", c.looperPlacement === b.dataset.place);
      b.disabled = !live;
    });
    $(".sd-looper-note").textContent = `Last sent: ${c.looper ?? "nothing yet"}. The pedal does not report its looper, so this is what the table sent, not what the looper does; its footswitch is not seen here. Open the looper screen first.`;
    $(".sd-status-text").textContent = view.done ? "Done" : p.connected ? `Connected · preset ${labelOf(p.current)}${p.firmware ? ` · firmware ${p.firmware}` : ""}` : p.text || "Not connected: tap Connect pedal on the board";
  }

  /** The eight quick slots: tap loads, a long press shows details, Rename and Remove. */
  function drawSlots(can) {
    const tile = (c, n) => `<button type="button" class="sd-slot ${c ? "" : "empty"}" data-id="${c ? esc(c.id) : ""}" ${c && (can || !view.done) ? "" : "disabled"} ${c && !can ? 'data-nocall="1"' : ""}>
        <span>${n}</span><b>${c ? esc(c.name) : "—"}</b></button>`;
    setHtml($(".sd-slots"), Array.from({ length: view.quickSlots }, (_, q) => tile(view.configs.find((x) => x.slot === q), q + 1)).join(""));
    $(".sd-slots-note").textContent = view.configs.some((c) => c.slot !== null)
      ? "Tap a quick slot to load it; hold it for what it sets, Rename and Remove."
      : "No quick slots yet: on the board, Save configuration… puts a sound on one.";
  }

  /** Every configuration on the Pedal tab, with Rename and Remove. */
  function drawConfigs() {
    const rows = view.configs.map((c) => `<div class="sd-config"><button type="button" class="sd-config-name" data-id="${esc(c.id)}"><b>${esc(c.name)}</b><span class="muted">${esc((c.tags ?? []).join(" · ") || "not on a slot")}</span></button>
      <button type="button" class="sd-config-rename" data-id="${esc(c.id)}" aria-label="Rename ${esc(c.name)}" ${view.done ? "disabled" : ""}>Rename</button>
      <button type="button" class="sd-config-remove" data-id="${esc(c.id)}" aria-label="Remove ${esc(c.name)}" ${view.done ? "disabled" : ""}>✕</button></div>`).join("");
    setHtml($(".sd-config-list"), rows || `<div class="muted sd-empty">None yet: on the board, Save configuration… keeps modules as they are, for a quick slot or the footswitch.</div>`);
  }

  // ---- touch -----------------------------------------------------------------------------------------------------
  root.querySelector(".sd-tabs").addEventListener("click", (e) => {
    const t = e.target.closest(".sd-tab");
    if (t) showTab(t.dataset.tab);
  });
  /**
   * A switch to another preset asked for here (`intent` with its payload). With the table's setting on and unsaved
   * changes, the phone asks first whether to save them; the board cannot switch while it asks.
   */
  async function switchFromPhone(target, intent, payload) {
    if (!view || view.confirming === "board" || pendingSwitch) return;
    const p = view.pedal;
    if (!info?.prefs?.confirm || p.dirty !== true || target === null) return send(intent, payload);
    const from = labelOf(p.current), to = labelOf(target);
    const name = p.names[p.current]?.trim() || from;
    const asked = (pendingSwitch = { intent, payload, current: p.current });
    const r = await Promise.resolve(send("confirm", { from: "deck", on: true })).catch(() => null);
    if (pendingSwitch !== asked) return; // answered meanwhile (the pedal switched by itself)
    if (!r?.ok) {
      pendingSwitch = null;
      return;
    }
    const factory = p.current >= USER_PRESETS;
    question(
      `${factory ? "Discard" : "Save"} the changes to ${from}?`,
      `"${name}" has unsaved changes. ${to === from ? `Selecting ${to} again reloads it and` : `Switching to ${to}`} discards them${factory ? " (a factory preset cannot be saved)" : `, unless you save them to ${from} first`}.`,
      [
        ...(factory ? [] : [{ label: "Save and switch", primary: true, cls: "sd-ask-save", run: () => answer(true) }]),
        { label: "Discard and switch", cls: "sd-ask-discard", run: () => answer(false) },
        { label: "Cancel", cls: "sd-ask-cancel", run: () => answer(null) },
      ],
    );
  }
  /** Answer the question: `save` (true/false) switches, null cancels. */
  function answer(save) {
    const a = pendingSwitch;
    pendingSwitch = null;
    $(".sd-q-wrap").hidden = true;
    if (!a) return;
    if (save === null) return send("confirm", { from: "deck", on: false });
    Promise.resolve(send(a.intent, { ...a.payload, ...(save ? { save: true, saveIndex: a.current } : {}) }))
      .then((r) => r && !r.ok && send("confirm", { from: "deck", on: false }))
      .catch(() => {});
  }

  /** Module rows for a window: [module, {on, effect, values}] → name, switch, effect and (when on) its values. */
  function modsHtml(entries) {
    return entries.map(([m, s]) => {
      const effect = lib.effectOf(m, s.effect);
      const l = { values: { [m]: s.values } };
      const vals = s.on && effect ? effect.params.map((q) => `<span><i>${esc(q.name)}</i> ${esc(lib.formatParam(l, m, q, s.values[q.id]))}</span>`).join("") : "";
      return `<div class="sd-info-mod ${s.on || m === 9 ? "" : "off"}"><div><b>${esc(m === 9 ? "AMP · CLONE" : lib.moduleName(m))}</b> ${m === 9 ? "" : s.on ? "On · " : "Off · "}${esc(effect?.name ?? `effect ${s.effect}`)}</div>
        ${vals ? `<div class="sd-info-vals">${vals}</div>` : ""}</div>`;
    }).join("");
  }
  /** Tap the preset: what it plays now, module by module; nothing to change here. */
  function drawInfo() {
    const p = view?.pedal;
    if (!p || !lib) return;
    $(".sd-info-wrap .sd-ask-title").textContent = p.current !== null ? `${labelOf(p.current)} · ${p.names[p.current]?.trim() || "—"}${p.dirty ? " *" : ""}` : "Smart Box";
    const entries = p.modules.length ? p.chain.map((m) => (m === 3 && p.clone ? [9, { ...p.modules[9], on: p.modules[3].on }] : [m, p.modules[m]])) : [];
    setHtml($(".sd-info-mods"), modsHtml(entries) || `<div class="muted">Not known yet: the board has not reported the pedal.</div>`);
    $(".sd-info-note").textContent = `${p.volume !== null ? `Volume ${p.volume} · ${p.bpm} BPM. ` : ""}As the pedal plays it now${p.dirty ? ", with unsaved changes (*)" : ""}. Change modules on the board, or in the Smart Box Editor web app.`;
  }
  $(".sd-now").addEventListener("click", () => {
    drawInfo();
    $(".sd-info-wrap").hidden = false;
  });
  $(".sd-info-close").addEventListener("click", () => ($(".sd-info-wrap").hidden = true));
  const stepTarget = (step) => (view?.pedal.current !== null && view?.pedal.current !== undefined ? (view.pedal.current + step + PRESETS) % PRESETS : null);
  $(".sd-prev").addEventListener("click", () => switchFromPhone(stepTarget(-1), "select", { step: -1 }));
  $(".sd-next").addEventListener("click", () => switchFromPhone(stepTarget(1), "select", { step: 1 }));
  $(".sd-rename").addEventListener("click", () => {
    const p = view?.pedal;
    if (!p || p.current === null || p.current >= USER_PRESETS) return;
    const name = prompt(`New name for ${labelOf(p.current)} (up to 10 characters; the board asks before it is written):`, p.names[p.current]?.trim() ?? "");
    if (name === null) return;
    const n = name.trim();
    if (!/^[\x20-\x7e]{1,10}$/.test(n) || /["$?^`|]/.test(n)) {
      return question("Not a name the pedal takes", "A name has 1 to 10 letters, digits or signs, without \" $ ? ^ ` |.", [{ label: "OK", primary: true, run: () => {} }]);
    }
    send("rename", { index: p.current, name: n });
  });

  // ---- quick slots: tap loads, a long press opens the details ----------------------------------------------------
  let held = false;
  const holdable = $(".sd-play");
  holdable.addEventListener("pointerdown", (e) => {
    held = false;
    const b = e.target.closest(".sd-slot");
    if (!b?.dataset.id) return;
    const x0 = e.clientX, y0 = e.clientY;
    const timer = setTimeout(() => {
      held = true;
      ctx.vibrate(40);
      openConfig(b.dataset.id);
    }, LONG_MS);
    const gesture = new AbortController();
    const stop = () => {
      clearTimeout(timer);
      gesture.abort();
    };
    const drift = (ev) => Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10 && stop();
    holdable.addEventListener("pointermove", drift, { signal: gesture.signal });
    for (const t of ["pointerup", "pointercancel"]) holdable.addEventListener(t, stop, { signal: gesture.signal });
  });
  holdable.addEventListener("contextmenu", (e) => e.target.closest(".sd-slot") && e.preventDefault());
  holdable.addEventListener("click", (e) => {
    const b = e.target.closest(".sd-slot");
    if (held) return (held = false);
    if (!b?.dataset.id || !view || b.dataset.nocall) return;
    ctx.vibrate(30);
    const c = configById(b.dataset.id);
    // a configuration on another preset switches to it first
    if (c?.preset !== null && c?.preset !== undefined && c.preset !== view.pedal.current) switchFromPhone(c.preset, "apply", { id: c.id });
    else send("apply", { id: b.dataset.id });
  });
  function openConfig(id) {
    const c = configById(id);
    if (!c) return;
    openId = id;
    $(".sd-cfg-title").textContent = c.name;
    $(".sd-cfg-where").textContent = [
      c.preset !== null ? `Selects ${labelOf(c.preset)} ${view.pedal.names[c.preset]?.trim() ?? ""} first.` : "Changes the preset that plays.",
      ...(c.tags ?? []),
    ].join(" · ");
    const entries = Object.entries(c.modules ?? {}).map(([k, m]) => [Number(k), m]);
    setHtml($(".sd-cfg-mods"), lib ? modsHtml(entries) || `<div class="muted">No module settings: it only selects the preset.</div>` : "");
    $(".sd-cfg-rename").disabled = $(".sd-cfg-remove").disabled = !!view.done;
    $(".sd-cfg-wrap").hidden = false;
  }
  function renameConfig(c) {
    const name = c && prompt("Name of the configuration (up to 24 characters):", c.name);
    if (name && name.trim()) send("edit", { id: c.id, name: name.trim().slice(0, 24) });
  }
  function removeConfig(c) {
    if (!c) return;
    // deleting takes it from the table for everyone, without undo: ask first
    const tags = (c.tags ?? []).filter((t) => !t.startsWith("on "));
    question(`Remove "${c.name}"?`, `${tags.length ? `It is on ${tags.join(" and ")}. ` : ""}It is gone for everyone who plays at this table.`, [
      { label: "Remove", cls: "sd-del-yes", run: () => send("edit", { id: c.id, remove: true }) },
      { label: "Cancel", primary: true, cls: "sd-del-no", run: () => {} },
    ]);
  }
  $(".sd-cfg-close").addEventListener("click", () => ($(".sd-cfg-wrap").hidden = true));
  $(".sd-cfg-rename").addEventListener("click", () => {
    $(".sd-cfg-wrap").hidden = true;
    renameConfig(configById(openId));
  });
  $(".sd-cfg-remove").addEventListener("click", () => {
    $(".sd-cfg-wrap").hidden = true;
    removeConfig(configById(openId));
  });
  $(".sd-config-list").addEventListener("click", (e) => {
    const b = e.target.closest("[data-id]");
    if (!b) return;
    const c = configById(b.dataset.id);
    if (b.classList.contains("sd-config-rename")) renameConfig(c);
    else if (b.classList.contains("sd-config-remove")) removeConfig(c);
    else openConfig(b.dataset.id);
  });

  // ---- the pedal's drums, tuner and looper (sent by the board, E-008, E-009) --------------------------------------
  $(".sd-drum-play").addEventListener("click", () => control("drumPlaying", view.controls.drumPlaying !== true));
  $(".sd-drum-screen").addEventListener("click", () => control("drumEditor", view.controls.drumEditor !== true));
  $(".sd-rhythms").addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (b) control("drumRhythm", Number(b.dataset.v));
  });
  $(".sd-drum-vol").addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (b) control("drumVolume", Number(b.dataset.v));
  });
  const tempo = (bpm) => view.pedal.bpm !== null && control("tempo", Math.min(260, Math.max(40, Math.round(bpm))));
  $(".sd-ptempo-minus").addEventListener("click", () => tempo(view.pedal.bpm - 1));
  $(".sd-ptempo-plus").addEventListener("click", () => tempo(view.pedal.bpm + 1));
  // tapped here, sent as a tempo: the network's delay would blur taps forwarded one by one
  $(".sd-ptap").addEventListener("click", () => {
    const bpm = tapped((ptaps = tapList(ptaps)));
    if (bpm && bpm >= 40 && bpm <= 260) tempo(bpm);
  });
  root.querySelectorAll(".sd-tuner-on, .sd-tuner-off").forEach((b) => b.addEventListener("click", () => control("tuner", b.dataset.on === "1")));
  root.querySelectorAll(".sd-loop-screen").forEach((b) => b.addEventListener("click", () => control("looperScreen", b.dataset.on === "1")));
  root.querySelectorAll(".sd-loop").forEach((b) => b.addEventListener("click", () => control(b.dataset.do, null)));
  $(".sd-loop-delete").addEventListener("click", () =>
    question("Delete the loop?", "The looper's loop is erased on the pedal and cannot be brought back.", [
      { label: "Delete", cls: "sd-loop-del-yes", run: () => control("looperDelete", null, { confirmed: true }) },
      { label: "Cancel", primary: true, cls: "sd-loop-del-no", run: () => {} },
    ]));
  $(".sd-loop-rec").addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (b) control("looperRecordVolume", Number(b.dataset.v));
  });
  $(".sd-loop-play").addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (b) control("looperPlayVolume", Number(b.dataset.v));
  });
  root.querySelectorAll(".sd-place").forEach((b) => b.addEventListener("click", () => {
    const place = b.dataset.place;
    // on the pedal, changing Pre/Post empties the looper (E-009)
    question(`Put the looper ${place === "pre" ? "before" : "after"} the effects (${place === "pre" ? "Pre" : "Post"})?`, "Changing Pre/Post empties the looper on the pedal: a loop in it is gone.", [
      { label: place === "pre" ? "Pre: empty the loop" : "Post: empty the loop", cls: "sd-place-yes", run: () => control("looperPlacement", place, { confirmed: true }) },
      { label: "Cancel", primary: true, cls: "sd-place-no", run: () => {} },
    ]);
  }));

  // ---- the table's click -----------------------------------------------------------------------------------------
  /** Taps within two seconds of each other; their average gap gives the tempo (two taps at least, as on the pedal). */
  const tapList = (list) => {
    const now = performance.now();
    return list.filter((t) => now - t < 2000).concat(now).slice(-6);
  };
  const tapped = (list) => {
    if (list.length < 2) return 0;
    const gaps = list.slice(1).map((t, i) => t - list[i]);
    return Math.round(60000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length));
  };
  $(".sd-minus").addEventListener("click", () => send("click", { bpm: Math.max(30, view.tempo - 1), follow: false }));
  $(".sd-plus").addEventListener("click", () => send("click", { bpm: Math.min(300, view.tempo + 1), follow: false }));
  // following the pedal, the click takes its tempo (which may lie outside the click's own range)
  $(".sd-start").addEventListener("click", () => send("click", { on: !view.click.on, ...(view.click.on || view.click.follow ? {} : { bpm: view.tempo }) }));
  $(".sd-follow").addEventListener("click", () => send("click", { follow: !view.click.follow }));
  $(".sd-beats").addEventListener("click", () => {
    const order = [4, 3, 6, 2, 1];
    send("click", { beats: order[(order.indexOf(view.click.beats) + 1) % order.length] });
  });
  $(".sd-tap").addEventListener("click", () => {
    const bpm = tapped((taps = tapList(taps)));
    if (bpm >= 30 && bpm <= 300) send("click", { bpm, follow: false });
  });

  return {
    update(v, _events, i) {
      view = v;
      info = i ?? info;
      if (!v.confirming) leftoverCleared = false;
      if (pendingSwitch && (v.pedal.current !== pendingSwitch.current || v.done)) answer(null); // the pedal switched by itself: moot
      else if (!pendingSwitch && v.confirming === "deck" && !v.done && !leftoverCleared) {
        leftoverCleared = true; // left over from before a reload: closed once
        send("confirm", { from: "deck", on: false });
      }
      draw();
      if (!$(".sd-info-wrap").hidden) drawInfo(); // follows the pedal while open
    },
    destroy() {},
  };
}
