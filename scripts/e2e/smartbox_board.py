"""Browser check of the board alone (E-021): board.js with the simulated pedal (fake_midi.mjs) and a small stand-in for
the table, for moments a whole table cannot be brought to at will: a footswitch while a window is open, a save that does
not work, a table that does not answer, a connection that ends while work waits, a remote player's board.
  python3 scripts/e2e/smartbox_board.py out/
"""
import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(1, os.path.join(ROOT, ".games-service", "scripts", "e2e"))
from playwright.sync_api import sync_playwright  # noqa: E402
from common import errors, start_table, wait, watch  # noqa: E402
from game_check import FAKE, launch, port, sent  # noqa: E402

OUT = sys.argv[1] if len(sys.argv) > 1 else "e2e-out"
os.makedirs(OUT, exist_ok=True)
PORT = port(3)
BASE = f"http://127.0.0.1:{PORT}"
STUB = "<!doctype html><meta charset=utf-8><title>board</title><style>[hidden]{display:none!important}*{box-sizing:border-box}body{margin:0}</style><div id=game style='position:relative;width:1920px;height:1080px'></div>"
# The table's part: the view the rules would give, and what they do with the board's reports (rules.ts has its own tests).
TABLE = """async (over) => {
  const view = { seat: 0, player: "Klaus", done: false, synced: true, commands: [], configs: [], confirming: null, controls: {},
    pedal: { connected: false, text: "", firmware: "", current: null, names: Array(100).fill(""), chain: [], modules: [], clone: false, volume: null, bpm: null, dirty: null },
    click: { on: false, bpm: 100, follow: true, beats: 4, run: 0 }, tempo: 100, quickSlots: 8, ...over.view };
  const info = { controlSeats: [0], players: [{ seat: 0, name: "Klaus", connected: true }], seatPositions: { 0: { x: 960, y: 1060, rot: 0 } }, rotation: 0, prefs: {}, colors: {}, ...over.info };
  const t = (window.T = { view, info, acts: [], stored: null, down: false, n: 1 });
  t.update = () => t.inst.update(structuredClone(view), [], info);
  const later = () => setTimeout(() => t.inst && t.update(), 5);
  const act = async (_seat, name, p) => {
    t.acts.push([name, p, t.down]);
    if (t.slow) await new Promise((r) => setTimeout(r, t.slow));
    if (t.down) return { ok: false, reason: "no connection" };
    if (name === "pedal") {
      const { controls, ...pedal } = p;
      Object.assign(view.pedal, pedal);
      Object.assign(view.controls, controls);
    }
    if (name === "done") view.commands = view.commands.filter((c) => c.n > p.n);
    if (name === "confirm") view.confirming = p.on ? p.from : null;
    if (name === "capture") view.configs.push({ ...p.config, tags: [] });
    if (name === "switched") Object.assign(view.pedal, { current: p.index, dirty: p.dirty });
    later();
    return { ok: true };
  };
  t.command = (...cs) => {
    for (const c of cs) {
      if (c.kind === "select") view.pedal.current = c.index;
      if (c.control === "tempo") view.pedal.bpm = c.value;
      view.commands.push({ ...c, n: t.n++ });
    }
    t.update();
  };
  t.end = () => { const i = t.inst; t.inst = null; i.destroy(); };
  const store = { get: async () => t.stored, set: async (_k, v) => ((t.stored = v), { ok: true }) };
  const mod = await import("/games/smartbox/board.js");
  t.inst = mod.mount(document.getElementById("game"), { assetUrl: (f) => `/games/smartbox/assets/${f}`, act, store });
  t.update();
}"""
# A save (11 4A) the pedal acknowledges and does not carry out: the library reads it back and says so.
LOSE_SAVES = """() => { const p = window.__pedal.pedal, handle = p._onMessage.bind(p);
  p._onMessage = (m) => (window.loseSaves !== false && m[0] === 0x11 && m[1] === 0x4a ? p._acknowledge() : handle(m)); }"""
CURRENT = "() => window.__pedal.pedal.current"


def main():
    proc = start_table(PORT, TABLE_KEY="k", GAMES_DIR=os.path.join(ROOT, "games"), PUBLIC_URL=BASE)
    try:
        with sync_playwright() as p:
            browser = launch(p)
            ctx = browser.new_context(viewport={"width": 1920, "height": 1080})
            ctx.set_default_timeout(6000)
            ctx.add_init_script(FAKE)
            ctx.route(BASE + "/stub", lambda r: r.fulfill(content_type="text/html", body=STUB))

            def board(connects=True, view=None, **info):
                b = ctx.new_page()
                watch(b, "board")
                b.goto(BASE + "/stub")
                b.evaluate(TABLE, {"view": view or {}, "info": info})
                if connects:
                    wait(lambda: b.locator(".sb-dot[data-state=on]").count() and "User 03" in b.locator(".sb-name").inner_text(), 15, "the board to connect")
                    b.wait_for_timeout(300)
                return b

            name = lambda b: b.locator(".sb-name").inner_text()
            bar = lambda b: b.locator(".sb-conn-text").inner_text()
            press = lambda b, i: b.evaluate("(i) => window.__pedal.press(i)", i)
            edit = lambda b, m=1: b.locator(f".sb-power[data-power='{m}']").first.click()

            def save_sheet():
                """Save preset… for P03, and the footswitch selects P06 before the tap: nothing is stored."""
                b = board()
                b.locator(".sb-save").click()
                press(b, 5)
                wait(lambda: "User 06" in name(b), 5, "the board to follow the footswitch")
                b.locator(".sb-sheet .sb-yes").click()
                wait(lambda: "not saved" in bar(b), 5, "the board to say that nothing was saved")
                assert sent(b, 0x114A) == 0, "a slot nobody was asked about was written"

            def save_and_switch():
                """A save that does not work: no switch, on the board and for the phone, and the changes stay marked."""
                b = board(prefs={"confirm": True})
                b.evaluate(LOSE_SAVES)
                edit(b)
                wait(lambda: name(b).endswith("*"), 5, "the unsaved mark")
                b.locator(".sb-preset[data-index='6']").click()
                b.locator(".sb-sheet .sb-yes").click()
                wait(lambda: "differs from the live buffer" in bar(b), 6, "the board to say that the save failed")
                b.evaluate("() => T.command({ kind: 'save', index: 2 }, { kind: 'select', index: 6 })")
                wait(lambda: b.evaluate("() => T.view.commands.length") == 0, 6, "the phone's commands to be done")
                wait(lambda: b.evaluate("() => T.view.pedal.current") == 2, 5, "the table to show the preset that plays")
                assert sent(b, 0x1143) == 0 and name(b).endswith("*"), "switched although the changes were not saved"
                b.evaluate("() => { window.loseSaves = false; T.command({ kind: 'save', index: 2 }, { kind: 'select', index: 6 }); }")
                wait(lambda: b.evaluate(CURRENT) == 6, 5, "a save that works to switch")

            def phone_gone():
                """The phone goes away with its question open: the board asks it, after a moment, and waits for an answer."""
                b = board(prefs={"confirm": True})
                sheet = b.locator(".sb-sheet .sb-discard")
                asks = lambda wants, here: b.evaluate("([w, c]) => { T.view.confirming = 'deck'; T.view.wants = w; T.info.players[0].connected = c; T.update(); }", [wants, here])
                edit(b)
                wait(lambda: name(b).endswith("*"), 5, "the unsaved mark")
                at = b.evaluate(CURRENT)
                asks({"index": 6}, False)
                b.wait_for_timeout(2000)
                asks({"index": 6}, True)  # back after a moment: the question stays on the phone
                b.wait_for_timeout(4500)
                assert sheet.is_hidden(), "the board took a question the phone can answer"
                asks({"index": 6}, False)
                wait(lambda: sheet.is_visible(), 8, "the board to ask in the phone's place")
                assert b.evaluate(CURRENT) == at and sent(b, 0x114A) == 0, "something happened without an answer"
                b.locator(".sb-sheet .sb-yes").click()
                wait(lambda: b.evaluate(CURRENT) == 6, 6, "Save and switch to switch")
                assert sent(b, 0x114A) == 1, "Save and switch stores the preset once"
                asks({"config": "gone"}, False)
                wait(lambda: b.evaluate("() => T.acts.some(([n, p]) => n === 'confirm' && p.from === 'deck' && !p.on)"), 8, "a question about a deleted configuration to close")
                assert sheet.is_hidden()

            def turned_fader():
                """On a board turned to a north player a fader follows the finger."""
                b = board(rotation=180)
                track = b.locator(".sb-f-track").first
                r = track.bounding_box()
                for part in (0.1, 0.8):
                    b.mouse.click(r["x"] + r["width"] / 2, r["y"] + r["height"] * part)
                    b.wait_for_timeout(300)
                    k = track.locator(".sb-f-knob").bounding_box()
                    at = (k["y"] + k["height"] / 2 - r["y"]) / r["height"]
                    assert abs(at - part) < 0.08, f"touched at {part}, the knob is at {at:.2f}"

            def remote_board():
                """A remote player's own board has their seat, and leaves a pedal on that computer alone."""
                b = board(connects=False, remote=True)
                b.wait_for_timeout(2500)
                assert b.evaluate("() => window.__pedal.pedal.received.length") == 0, "a remote board talks to a pedal"
                assert b.evaluate("() => T.acts.length") == 0, b.evaluate("() => T.acts")
                assert b.locator(".sb-away").is_visible() and b.locator(".sb-connect").is_hidden(), "the remote board's note"

            def seat_goes_and_comes():
                """A remote player takes the seat and gives it back: the table keeps what they changed; the faders return."""
                b = board()
                b.evaluate("() => { T.info.controlSeats = []; T.view.configs = [{ id: 'a', name: 'Theirs', slot: null, trigger: null, preset: 1, modules: {}, clone: null, tags: [] }]; T.update(); }")
                wait(lambda: b.evaluate("() => T.stored?.[0]?.name") == "Theirs", 5, "the table to keep the configuration")
                wait(lambda: b.locator(".sb-f-track").count() == 0, 5, "the faders to go")
                b.evaluate("() => { T.info.controlSeats = [0]; T.update(); }")
                wait(lambda: b.locator(".sb-f-track").count() > 0, 5, "the faders to come back")

            def ended_while_asked():
                """The game ends while the browser asks for MIDI: the board of that game leaves the pedal alone."""
                b = board()
                b.locator(".sb-dot").click()
                b.locator(".sb-sheet .sb-yes").click()
                b.evaluate("""() => { const real = navigator.requestMIDIAccess; window.opened = 0;
                  Object.defineProperty(navigator, "requestMIDIAccess", { configurable: true, value: async (o) => {
                    await new Promise((r) => (window.allow = r));
                    const a = await real(o);
                    for (const port of [...a.inputs.values(), ...a.outputs.values()]) { const open = port.open; port.open = function () { window.opened++; return open.call(this); }; }
                    return a; } }); }""")
                b.locator(".sb-connect").click()
                wait(lambda: b.evaluate("() => !!window.allow"), 5, "the browser's question")
                b.evaluate("() => { T.end(); window.allow(); }")
                b.wait_for_timeout(500)
                assert b.evaluate("() => window.opened") == 0, "a closed board opened the pedal's ports"

            def knob_while_saving():
                """A knob turned on the pedal while it saves is not in what was saved, and keeps its mark."""
                b = board()
                b.locator(".sb-save").click()
                b.locator(".sb-sheet .sb-yes").click()
                wait(lambda: sent(b, 0x114A) == 1, 5, "the save")
                b.evaluate("() => { const h = window.__pedal.pedal; h.hand.setPresetVolume(h.live.volume === 33 ? 34 : 33); }")
                b.wait_for_timeout(1500)
                assert name(b) == "User 03 *", f"{name(b)}: the slot does not hold this change"

            def capture_sheet():
                """Save configuration… keeps the preset and the sound the sheet was opened for."""
                b = board()
                want = b.evaluate("() => window.__pedal.pedal.live.values[3][0]")
                b.evaluate("() => (window.__pedal.pedal.presets[5].preset.values[3][0] = 7)")
                b.locator(".sb-tab[data-tab=configs]").click()
                b.locator(".sb-capture").click()
                press(b, 5)
                wait(lambda: "User 06" in name(b), 5, "the board to follow the footswitch")
                b.wait_for_timeout(500)
                if "on" not in b.locator(".sb-chip[data-mod='3']").get_attribute("class").split():
                    b.locator(".sb-chip[data-mod='3']").click()
                b.locator(".sb-chip[data-opt=trigger]").click()
                b.locator(".sb-sheet .sb-yes").click()
                c = wait(lambda: b.evaluate("() => T.view.configs[0]"), 5, "the configuration")
                assert c["trigger"] == 2 and c["name"].endswith("P03") and abs(c["modules"]["3"]["values"][0] - want) < 0.01, (want, c)

            def quick_presses():
                """Quick presses of the phone's ▶ and +: the board never reports a value from before the last press."""
                b = board()
                b.evaluate("""() => { T.acts.length = 0; T.command({ kind: 'select', index: 6 });
                  setTimeout(() => T.command({ kind: 'select', index: 7 }), 60); setTimeout(() => T.command({ kind: 'select', index: 8 }), 200); }""")
                wait(lambda: b.evaluate(CURRENT) == 8, 5, "the last preset")
                b.wait_for_timeout(900)
                said = b.evaluate("() => T.acts.filter((a) => a[0] === 'pedal' && 'current' in a[1]).map((a) => a[1].current)")
                assert not {2, 6, 7} & set(said) and b.evaluate("() => T.view.pedal.current") == 8, f"reported {said}"
                b.evaluate("() => { T.acts.length = 0; for (let k = 0; k < 8; k++) setTimeout(() => T.command({ kind: 'control', control: 'tempo', value: 131 + k }), k * 50); }")
                wait(lambda: b.evaluate("() => window.__pedal.pedal.live.bpm") == 138, 8, "the last tempo")
                b.wait_for_timeout(600)
                said = b.evaluate("() => T.acts.filter((a) => a[0] === 'pedal' && 'bpm' in a[1]).map((a) => a[1].bpm)")
                assert all(x == 138 for x in said) and b.evaluate("() => T.view.pedal.bpm") == 138, f"reported {said}"

            def quick_footswitches():
                """Two presets in a row by footswitch: the first one's configuration is not put on the second."""
                mod = "{ on: true, effect: p.live.effects[3], values: p.live.values[3].map((v, i) => (i ? v : 7)) }"
                b = board()
                b.evaluate(f"() => {{ const p = window.__pedal.pedal; T.view.configs = [{{ id: 'a', name: 'On P06', slot: null, trigger: 5, preset: null, modules: {{ 3: {mod} }}, clone: null, tags: [] }}]; T.update(); p.hand.selectPreset(5); p.hand.selectPreset(8); }}")
                b.wait_for_timeout(1500)
                assert sent(b, 0x1148) == 0 and name(b) == "User 09", f"P06's configuration went onto P09: {name(b)}"

            def table_away():
                """A footswitch and a finished command while the table does not answer: told with the next update."""
                b = board()
                b.evaluate("() => { T.command({ kind: 'control', control: 'tuner', value: true }); T.down = true; }")
                press(b, 5)
                b.wait_for_timeout(800)
                assert b.evaluate("() => [T.view.pedal.current, T.view.commands.length]") == [2, 1]
                b.evaluate("() => { T.down = false; T.update(); }")
                wait(lambda: b.evaluate("() => [T.view.pedal.current, T.view.commands.length]") == [5, 0], 3, "the table to hear of both")
                assert b.evaluate("() => window.__pedal.sent({ cc: 58 })") == 1, "the command was carried out once"

            def dropped_connection():
                """What waits when the connection ends is not sent on the next one."""
                b = board()
                b.evaluate("() => window.__pedal.pedal.faults.goSilent()")
                edit(b, 1)
                edit(b, 2)
                b.wait_for_timeout(200)
                b.locator(".sb-dot").click()
                b.locator(".sb-sheet .sb-yes").click()
                b.evaluate("() => { const p = window.__pedal.pedal; p.faults.wake(); p.received.length = 0; }")
                b.locator(".sb-connect").click()
                wait(lambda: b.locator(".sb-dot[data-state=on]").count(), 15, "the board to connect again")
                b.wait_for_timeout(2500)
                assert sent(b, 0x1149) == 0, "a switch from before the disconnect reached the pedal"
                edit(b, 1)
                wait(lambda: sent(b, 0x1149) == 1, 5, "a new switch")

            def firmware_told():
                """The table hears the pedal's firmware (the phone's Pedal tab shows it)."""
                b = board()
                wait(lambda: b.evaluate("() => T.view.pedal.firmware") == "V1.0.5", 3, "the firmware at the table")

            def rename_waits():
                """A rename from the phone in the moment the board is about to ask about unsaved changes: both are asked."""
                b = board(prefs={"confirm": True})
                edit(b)
                wait(lambda: name(b).endswith("*"), 5, "the unsaved mark")
                b.evaluate("() => (T.slow = 400)")
                b.locator(".sb-preset[data-index='6']").click()
                b.evaluate("() => T.command({ kind: 'rename', index: 2, name: 'Lead' })")
                wait(lambda: b.locator(".sb-sheet .sb-discard").is_visible(), 5, "the question about the changes")
                b.locator(".sb-sheet .sb-no").click()
                wait(lambda: "Rename P03?" in b.locator(".sb-sheet-title").inner_text(), 5, "then the rename")

            failed = []
            for check in (save_sheet, save_and_switch, phone_gone, turned_fader, remote_board, seat_goes_and_comes, ended_while_asked,
                          knob_while_saving, capture_sheet, quick_presses, quick_footswitches, table_away, dropped_connection,
                          firmware_told, rename_waits):
                try:
                    check()
                    bad = ctx.pages[-1].evaluate("() => window.__pedal.pedal.dangerous.length + window.__pedal.pedal.rejected.length")
                    assert bad == 0, "the pedal received something it must not"
                except Exception as e:  # (every check runs: each has its own page)
                    failed.append(f"{check.__name__}: {str(e)[:400]}")
                    ctx.pages[-1].screenshot(path=os.path.join(OUT, f"smartbox-board-{check.__name__}.png"))
                for page in ctx.pages:
                    page.close()
            assert not failed, "\n".join(failed)
            assert not errors, f"browser errors: {errors}"
            print("smartbox board: ok")
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
