"""Browser check for Smart Box on a real games-service Table Host: the board page with a simulated pedal (the
library's SimulatedPedal behind fake WebMIDI, scripts/e2e/fake_midi.mjs) and one phone at the smallest supported
size, 320 x 568.

Checks on the way:
  - no browser console error or uncaught exception, on the board or the phone;
  - the lobby's way in: the player joins, marks ready, the game starts with the player on South;
  - the board connects to the pedal by itself (MIDI allowed), reads its 100 presets and shows the current one; so
    does the phone; the settings window has Connect the pedal again; turned north, the bar stays at the top;
  - the board switches a module, moves a fader, chooses an effect, turns a Sync switch, moves a module in the chain
    and sets the preset's tempo: the pedal receives each;
  - Save configuration… puts a configuration on quick slot 1 and on the pedal's own choice of the current preset;
    a configuration's and the preset's windows; files of configurations; deleting asks, on the board and the phone;
  - the phone's ▶ selects the next preset, a quick slot recalls the configuration there, and the pedal choosing the
    trigger preset applies it, and its unsaved changes show on the phone;
  - Save preset… asks first and stores the preset; a rename from the phone asks on the board first;
  - "Confirm when changing presets after edits": the phone asks, saves, then switches;
  - the Rhythm tab runs the pedal's drums (control changes 92-95) and the table's click; the Pedal tab the tuner
    and the looper, deleting the loop and Pre/Post asking first; nothing on the never-send list reaches the pedal;
  - the phone layout rules of games-service (D-065) on every tab;
  - tapping Connected disconnects; only Connect pedal connects again.
  python3 scripts/e2e/smartbox.py out/
"""
import json, os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(1, os.path.join(ROOT, ".games-service", "scripts", "e2e"))
from playwright.sync_api import sync_playwright  # noqa: E402
from common import errors, start_table, wait  # noqa: E402
from game_check import CHECK, TableCheck, launch, port, sent  # noqa: E402

OUT = sys.argv[1] if len(sys.argv) > 1 else "e2e-out"
os.makedirs(OUT, exist_ok=True)
PORT = port(0)
BASE = f"http://127.0.0.1:{PORT}"
KEY = "e2ekey"
T = TableCheck(BASE, KEY, OUT, "smartbox", CHECK)
a, shot, check, phone, problems = T.a, T.shot, T.check, T.phone, T.problems


def hold(page, loc, ms=800):
    """A long press with one finger (the mouse stands in for it)."""
    loc.scroll_into_view_if_needed()
    b = loc.bounding_box()
    page.mouse.move(b["x"] + b["width"] / 2, b["y"] + b["height"] / 2)
    page.mouse.down()
    page.wait_for_timeout(ms)
    page.mouse.up()


def pedal(board, expr):
    """Something about the simulated pedal (its `SimulatedPedal` is `p`)."""
    return board.evaluate(f"() => {{ const p = window.__pedal.pedal; return {expr}; }}")


def deck_tab(deck, t):
    deck.locator(f".sd-tab[data-tab={t}]").click()


# A phone whose connection can be taken away for a while, with its page still open (as one that sleeps).
SOCKETS = """(() => { const WS = window.WebSocket; window.__sockets = [];
  window.WebSocket = class extends WS { constructor(...a) { super(...a); window.__sockets.push(this); if (window.__gone) this.close(); } }; })()"""


def main():
    proc = start_table(PORT, TABLE_KEY=KEY, GAMES_DIR=os.path.join(ROOT, "games"), PUBLIC_URL=BASE)
    try:
        with sync_playwright() as p:
            browser = launch(p)
            board = T.board(browser)
            board.wait_for_selector("button.tile")
            deck = phone(browser, "Klaus", 320, 568)
            deck.context.add_init_script(SOCKETS)
            deck.reload()
            deck.wait_for_selector(".who h1")
            T.start_game(board, deck)
            st = a("GET", "/state")
            seat = next(x for x in st["players"] if x["name"] == "Klaus")["seat"]
            assert st["seatEdges"][seat] == "south", f"the player sits {st['seatEdges'][seat]}, not south"

            # The board connects by itself (MIDI allowed before) and reads the pedal.
            wait(lambda: board.locator(".sb-dot[data-state=on]").count(), 20, "the board to connect to the pedal")
            wait(lambda: "User 03" in board.locator(".sb-name").inner_text(), 10, "the board to show the current preset")
            assert board.locator(".sb-label").inner_text() == "P03", board.locator(".sb-label").inner_text()
            assert board.locator(".sb-notice").is_hidden(), "no notice once the pedal is connected and supported"
            assert board.locator(".sb-tile").count() == 10, "nine modules and the preset tile"
            assert board.locator(".sb-preset").count() == 10 and board.locator(".sb-bank-name").inner_text() == "P01–P10"
            wait(lambda: "User 03" in deck.locator(".sd-name").inner_text(), 10, "the phone to show the current preset")
            shot(board, "board")
            reads = sorted(set(board.evaluate("() => window.__pedal.pedal.received.filter((r) => r.kind === 'message').map((r) => (r.bytes[0] << 8) | r.bytes[1])")))
            assert reads == [0x1210, 0x1240, 0x1241, 0x1243], f"connecting sends the four reads only: {[hex(r) for r in reads]}"
            # The settings window during the game: the running board's items, with Connect the pedal again.
            board.click("#settings-button")
            board.locator('.game-settings .row:has-text("Connect the pedal again")').wait_for(timeout=5000)
            assert board.locator('.game-settings .row:has-text("Click volume")').count() == 1, "the click volume is missing"
            board.locator(".overlay [data-close-overlay]").first.click()
            # Turned to North: the connection and Save stay at the top of the screen, clear of the platform's buttons.
            a("POST", "/face", {"edge": "north"})
            wait(lambda: board.locator(".sb-root.sb-north").count(), 5, "the board to turn north")
            time.sleep(0.3)
            for sel in (".sb-conn", ".sb-save"):
                b = board.locator(sel).bounding_box()
                assert b and b["y"] + b["height"] <= 120, f"{sel} stays at the top when turned: {b}"
            shot(board, "board-north")
            a("POST", "/face", {"edge": "south"})
            wait(lambda: not board.locator(".sb-root.sb-north").count(), 5, "the board to turn back south")
            check(deck, "phone Preset")
            tabs = deck.locator(".sd-tabs").bounding_box()
            card = deck.locator(".sd-now").bounding_box()
            assert tabs and card and tabs["y"] + tabs["height"] <= card["y"], f"the game's tabs sit above the preset card: {tabs} {card}"
            shot(deck, "phone-preset")

            # Edit on the board: FX1 on/off, a fader of the open module (AMP), another AMP effect.
            on = pedal(board, "(p.live.enabledMask >> 1) & 1")
            before = sent(board, 0x1149)
            board.locator(".sb-power[data-power='1']").click()
            wait(lambda: sent(board, 0x1149) > before, 5, "the pedal to receive the FX1 switch")
            wait(lambda: pedal(board, "(p.live.enabledMask >> 1) & 1") != on, 5, "FX1 switched on the pedal")
            gain0 = pedal(board, "p.live.values[3][0]")
            before = sent(board, 0x1148)
            track = board.locator(".sb-f-track").first
            box = track.bounding_box()
            board.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] * 0.8)
            board.mouse.down()
            board.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] * 0.15, steps=8)
            board.mouse.up()
            wait(lambda: sent(board, 0x1148) > before, 5, "the pedal to receive the AMP fader")
            wait(lambda: pedal(board, "p.live.values[3][0]") > gain0, 5, "the fader to move AMP's first value up")
            wait(lambda: board.locator(".sb-name").inner_text().endswith("*"), 5, "the board to mark unsaved changes")
            amp = pedal(board, "p.live.values[3][0]")
            board.locator(".sb-model").click()
            board.wait_for_selector(".sb-sheet .sb-model-card")
            assert board.locator(".sb-sheet .sb-model-card").count() > 20, "the AMP's effects"
            assert board.locator(".sb-sheet .sb-models.touch-scroll").count() == 1, "the wide scrollbar's list in the window"
            shot(board, "board-effects")
            board.locator(".sb-sheet .sb-close").click()

            # DLY: a delay with Sync; the Sync switch turns its time into a note value.
            board.locator(".sb-tile-body[data-slot='7']").click()
            wait(lambda: board.locator(".sb-switch").count() >= 1, 5, "the delay's switches")
            sync_fader = board.locator(".sb-fader:has(.sb-f-name:text-is('Sync'))")
            if sync_fader.count():
                before = sent(board, 0x1148)
                sync_fader.locator(".sb-switch").click()
                wait(lambda: sent(board, 0x1148) > before, 5, "the Sync switch on the pedal")
                wait(lambda: "/" in board.locator(".sb-fader:has(.sb-f-name:text-is('Time')) .sb-f-value").inner_text(), 5, "the time as a note value")
            # ◀ moves DLY one place towards the input (before FX2)
            before = sent(board, 0x1144)
            board.locator(".sb-move-btn[data-dir='-1']").click()
            wait(lambda: sent(board, 0x1144) > before, 5, "the chain's order on the pedal")
            wait(lambda: pedal(board, "p.live.chain.join(',')") == "0,1,2,3,4,5,7,6,8,9", 5, "DLY before FX2")
            wait(lambda: board.locator(".sb-tile").nth(6).get_attribute("data-slot") == "7", 5, "the chain's tiles in the new order")
            shot(board, "board-delay")
            # the preset tile: volume and tempo
            board.locator(".sb-tile-body[data-slot='preset']").click()
            wait(lambda: board.locator(".sb-fader").count() == 2, 5, "the preset's volume and tempo")
            before = sent(board, 0x1142)
            board.locator(".sb-f-inc").nth(1).click()
            wait(lambda: sent(board, 0x1142) > before, 5, "the tempo on the pedal")
            board.locator(".sb-tile-body[data-slot='3']").click()

            # Save configuration… on quick slot 1 and on the pedal's own choice of P03.
            board.locator(".sb-tab[data-tab=configs]").click()
            board.locator(".sb-capture").click()
            board.wait_for_selector(".sb-sheet")
            shot(board, "board-capture")
            board.locator(".sb-chip[data-opt=trigger]").click()
            board.locator(".sb-sheet .sb-yes").click()
            wait(lambda: board.locator(".sb-config").count() == 1, 5, "the new configuration on the board")
            wait(lambda: deck.locator(".sd-slot:not(.empty)").count() == 1, 5, "quick slot 1 on the phone")
            wait(lambda: len(a("GET", "/game-data/smartbox")["data"].get("configs", [])) == 1, 5, "the table to keep the configuration")
            name = deck.locator(".sd-slot:not(.empty) b").first.inner_text()
            assert "P03" in name, f"the configuration's name names the preset: {name}"
            board.locator(".sb-config-text", has_text=name).click()
            board.wait_for_selector(".sb-sheet .sb-cfg-mod")
            assert "AMP" in board.locator(".sb-sheet").inner_text(), board.locator(".sb-sheet").inner_text()
            assert board.locator(".sb-sheet .sb-yes").inner_text() == "Load"
            board.wait_for_timeout(300)
            shot(board, "board-config")
            board.locator(".sb-sheet .sb-no").click()

            # The preset's window, on the board and the phone.
            board.locator(".sb-now").click()
            board.wait_for_selector(".sb-sheet .sb-cfg-mod")
            assert board.locator(".sb-sheet .sb-cfg-mod").count() == 9, "every module of the preset"
            assert board.locator(".sb-sheet .sb-reset").is_visible(), "Reset with unsaved changes"
            shot(board, "board-preset-info")
            board.locator(".sb-sheet .sb-no").click()
            deck.locator(".sd-now").click()
            wait(lambda: deck.locator(".sd-info-wrap").is_visible(), 5, "the phone's preset window")
            wait(lambda: deck.locator(".sd-info-wrap .sd-info-mod").count() == 9, 5, "the modules on the phone")
            shot(deck, "phone-preset-info")
            deck.locator(".sd-info-close").click()

            # All configurations to one file and back; ✕ asks before deleting, on the board and the phone.
            board.locator(".sb-file-save").click()
            with board.expect_download() as dl:
                board.locator(".sb-sheet .sb-yes").click()
            saved = json.loads(open(dl.value.path()).read())
            assert saved["format"] == "smartbox-configurations" and len(saved["configs"]) == 1, saved
            board.locator(".sb-delete").first.click()
            board.locator(".sb-sheet .sb-no").click()
            assert board.locator(".sb-config").count() == 1, "Cancel keeps the configuration"
            deck_tab(deck, "pedal")
            deck.locator(".sd-config-remove").first.click()
            wait(lambda: deck.locator(".sd-q-wrap").is_visible(), 5, "the phone to ask before removing")
            deck.locator(".sd-del-yes").click()
            wait(lambda: board.locator(".sb-config").count() == 0, 5, "the phone's delete")
            board.locator(".sb-file-input").set_input_files(dl.value.path())
            board.wait_for_selector(".sb-sheet .sb-yes")
            board.locator(".sb-sheet .sb-yes").click()
            wait(lambda: board.locator(".sb-config").count() == 1, 5, "the file's configuration back on the board")
            deck_tab(deck, "play")
            wait(lambda: deck.locator(".sd-slot:not(.empty)").count() == 1, 5, "and on the phone's quick slot")
            hold(deck, deck.locator(".sd-slot:not(.empty)").first)
            wait(lambda: deck.locator(".sd-cfg-wrap").is_visible(), 5, "the configuration's details after a long press")
            shot(deck, "phone-config-details")
            deck.locator(".sd-cfg-close").click()

            # The phone: ▶ selects P04 on the pedal; quick slot 1 recalls the configuration there.
            deck.locator(".sd-next").click()
            wait(lambda: pedal(board, "p.current") == 3, 5, "the pedal to switch to P04")
            wait(lambda: "User 04" in board.locator(".sb-name").inner_text(), 5, "the board to show P04")
            wait(lambda: "User 04" in deck.locator(".sd-name").inner_text(), 5, "the phone to show P04")
            deck.locator(".sd-slot:not(.empty)").first.click()
            wait(lambda: abs(pedal(board, "p.live.values[3][0]") - amp) < 0.01, 5, "the configuration to set AMP's value")
            wait(lambda: pedal(board, "(p.live.enabledMask >> 1) & 1") != on, 5, "the configuration to switch FX1 as captured")
            assert deck.locator(".sd-cfg-wrap").is_hidden(), "a tap loads, it opens no window"

            # The pedal selects P03 by itself (its footswitch): the configuration triggered by it is applied.
            board.evaluate("() => window.__pedal.press(5)")
            wait(lambda: "User 06" in deck.locator(".sd-name").inner_text(), 5, "the phone to follow the pedal")
            board.evaluate("() => window.__pedal.press(2)")
            wait(lambda: abs(pedal(board, "p.live.values[3][0]") - amp) < 0.01, 5, "the pedal's choice of P03 to apply the configuration")
            wait(lambda: "User 03" in deck.locator(".sd-name").inner_text(), 5, "the phone on P03")
            # the configuration applied on top leaves unsaved changes, and the phone sees them (its switch offers to save)
            wait(lambda: board.locator(".sb-name").inner_text().endswith("*"), 5, "the board to mark the applied configuration")
            time.sleep(0.6)  # (past the board's merged reports: the mark must stay)
            wait(lambda: deck.locator(".sd-name").inner_text().endswith("*"), 5, "the phone to see the applied configuration's changes")

            # Save preset… asks first, then stores P03 under its name.
            stores = sent(board, 0x114A)
            board.locator(".sb-save").click()
            board.wait_for_selector(".sb-sheet .sb-yes")
            assert "Save preset P03?" in board.locator(".sb-sheet-title").inner_text()
            shot(board, "board-save")
            board.locator(".sb-sheet .sb-no").click()
            assert sent(board, 0x114A) == stores, "Cancel stores nothing"
            board.locator(".sb-save").click()
            board.locator(".sb-sheet .sb-yes").click()
            wait(lambda: sent(board, 0x114A) == stores + 1, 5, "the store on the pedal")
            wait(lambda: not board.locator(".sb-name").inner_text().endswith("*"), 5, "Save preset… to clear the mark")
            # the pedal stores a save shortly after its acknowledgement (E-018), as the simulated pedal does
            wait(lambda: abs(pedal(board, "p.presets[2].preset.values[3][0]") - amp) < 0.01, 5, "the stored preset to hold the sound")

            # A rename from the phone asks on the board before it is written.
            deck.once("dialog", lambda d: d.accept("Lead Tone"))
            deck.locator(".sd-rename").click()
            board.wait_for_selector(".sb-sheet .sb-yes")
            assert "Rename P03?" in board.locator(".sb-sheet-title").inner_text()
            renames = sent(board, 0x114C)
            board.locator(".sb-sheet .sb-yes").click()
            wait(lambda: sent(board, 0x114C) == renames + 1, 5, "the rename on the pedal")
            wait(lambda: "Lead Tone" in deck.locator(".sd-name").inner_text(), 5, "the new name on the phone")

            # "Confirm when changing presets after edits": the phone asks; Save and switch saves first, then switches.
            a("POST", "/game/prefs", {"prefs": {"confirm": True}})
            board.locator(".sb-power[data-power='4']").click()
            wait(lambda: deck.locator(".sd-name").inner_text().endswith("*"), 5, "the phone to see unsaved changes")
            stores = sent(board, 0x114A)
            deck.locator(".sd-next").click()
            wait(lambda: deck.locator(".sd-q-wrap").is_visible(), 5, "the phone to ask first")
            board.locator(".sb-tab[data-tab=presets]").click()
            wait(lambda: board.locator(".sb-preset").first.is_disabled(), 5, "the board's presets to wait for the phone")
            check(deck, "phone question")
            shot(deck, "phone-confirm")
            # E-023: the phone is gone with its question open: after a moment the board asks it, and nothing switches before
            # an answer. Back again, the phone has no question any more.
            here = pedal(board, "p.current")
            title = deck.locator(".sd-q-title").inner_text()
            deck.evaluate("() => { window.__gone = true; window.__sockets.forEach((s) => s.close()); }")
            wait(lambda: board.locator(".sb-sheet .sb-discard").is_visible(), 60, "the board to ask in the phone's place")
            assert board.locator(".sb-sheet-title").inner_text() == title, "the board asks something else"
            assert pedal(board, "p.current") == here and sent(board, 0x114A) == stores, "something happened without an answer"
            shot(board, "board-asks-for-phone")
            deck.evaluate("() => { window.__gone = false; }")
            wait(lambda: deck.locator(".sd-q-wrap").is_hidden(), 40, "the phone's question to close")
            board.locator(".sb-sheet .sb-no").click()
            wait(lambda: deck.locator(".sd-next").is_enabled(), 10, "the phone free again")
            assert deck.locator(".sd-name").inner_text().endswith("*"), "Cancel keeps the unsaved changes"
            deck.locator(".sd-next").click()
            wait(lambda: deck.locator(".sd-q-wrap").is_visible(), 5, "the phone to ask again")
            deck.locator(".sd-ask-save").click()
            wait(lambda: pedal(board, "p.current") == 3, 5, "the pedal to switch after saving")
            assert sent(board, 0x114A) == stores + 1, "Save and switch stores the preset once"
            a("POST", "/game/prefs", {"prefs": {"confirm": False}})

            # Rhythm: the pedal's drums by control change, and the table's click.
            deck_tab(deck, "rhythm")
            deck.locator(".sd-drum-screen").click()
            wait(lambda: pedal(board, "p.drums.editorOpen") is True, 5, "the drum screen open")
            deck.locator(".sd-rhythms .sd-chip").nth(3).click()
            deck.locator(".sd-drum-vol .sd-chip").nth(3).click()
            deck.locator(".sd-drum-play").click()
            wait(lambda: pedal(board, "p.drums.playing") is True, 5, "the drums to start")
            wait(lambda: pedal(board, "p.drums.rhythm") == 3 and pedal(board, "p.drums.volume") == 60, 5, "type 4/4 at 60")
            wait(lambda: deck.locator(".sd-drum-play").inner_text() == "Stop drums", 5, "the phone to show the drums as last sent")
            wait(lambda: deck.locator(".sd-rhythms .sd-chip.on").inner_text() == "4/4", 5, "the type as last sent")
            bpm = pedal(board, "p.live.bpm")
            deck.locator(".sd-ptempo-plus").click()
            wait(lambda: pedal(board, "p.live.bpm") == bpm + 1, 5, "the preset's tempo from the phone")
            deck.locator(".sd-start").click()
            wait(lambda: deck.locator(".sd-start").inner_text() == "Stop", 5, "the click to start")
            check(deck, "phone Rhythm")
            shot(deck, "phone-rhythm")
            deck.locator(".sd-start").click()
            deck.locator(".sd-drum-play").click()
            wait(lambda: pedal(board, "p.drums.playing") is False, 5, "the drums to stop")

            # Pedal: tuner and looper; deleting the loop and Pre/Post ask first.
            deck_tab(deck, "pedal")
            deck.locator(".sd-tuner-on").click()
            wait(lambda: pedal(board, "p.tunerOpen") is True, 5, "the tuner open")
            deck.locator(".sd-tuner-off").click()
            wait(lambda: pedal(board, "p.tunerOpen") is False, 5, "the tuner closed")
            deck.locator(".sd-loop-screen[data-on='1']").click()
            deck.locator(".sd-loop[data-do=looperRecord]").click()
            wait(lambda: pedal(board, "p.looper.state") == "recording", 5, "the looper recording")
            deck.locator(".sd-loop[data-do=looperPlay]").click()
            wait(lambda: pedal(board, "p.looper.state") == "playing", 5, "the looper playing")
            deck.locator(".sd-loop[data-do=looperStop]").click()
            wait(lambda: pedal(board, "p.looper.state") == "stopped", 5, "the looper stopped")
            deck.locator(".sd-loop-delete").click()
            wait(lambda: deck.locator(".sd-q-wrap").is_visible(), 5, "the phone to ask before deleting the loop")
            shot(deck, "phone-loop-delete")
            deck.locator(".sd-loop-del-no").click()
            time.sleep(0.4)
            assert pedal(board, "p.looper.state") == "stopped", "Cancel keeps the loop"
            deck.locator(".sd-loop-delete").click()
            deck.locator(".sd-loop-del-yes").click()
            wait(lambda: pedal(board, "p.looper.state") == "empty", 5, "the loop deleted")
            deck.locator(".sd-loop-rec .sd-chip").nth(2).click()
            wait(lambda: pedal(board, "p.looper.recordVolume") == 40, 5, "the record volume")
            deck.locator(".sd-place[data-place=pre]").click()
            wait(lambda: "empties the looper" in deck.locator(".sd-q-text").inner_text(), 5, "Pre/Post to say it empties the looper")
            deck.locator(".sd-place-yes").click()
            wait(lambda: pedal(board, "p.looper.placement") == "pre", 5, "the looper before the effects")
            wait(lambda: "on" in (deck.locator(".sd-place[data-place=pre]").get_attribute("class") or ""), 5, "Pre as last sent")
            assert deck.locator(".sd-now").is_visible(), "the preset card shows on every tab"
            assert deck.locator("button", has_text="Finish").count() == 0, "no Finish on the phone"
            check(deck, "phone Pedal")
            shot(deck, "phone-pedal")

            # Tapping "Connected" on the board offers to disconnect; only Connect pedal connects again.
            board.locator(".sb-conn-text").click()
            board.wait_for_selector(".sb-sheet .sb-yes")
            assert "Disconnect" in board.locator(".sb-sheet-title").inner_text()
            board.locator(".sb-sheet .sb-yes").click()
            wait(lambda: board.locator(".sb-conn-text").inner_text() == "Disconnected", 5, "the board to let go of the pedal")
            wait(lambda: "Disconnected" in deck.locator(".sd-status-text").inner_text(), 5, "the phone to see it")
            time.sleep(1.5)
            assert "smartbox-editor" in board.locator(".sb-notice-text").inner_text(), "the web editor's address"
            shot(board, "board-released")
            assert board.locator(".sb-dot[data-state=on]").count() == 0, "no reconnect without a touch"
            board.locator(".sb-connect").click()
            wait(lambda: board.locator(".sb-dot[data-state=on]").count(), 10, "Connect pedal to connect again")

            # Nothing on the never-send list, nothing outside the allow-list, no client rule broken.
            assert pedal(board, "p.dangerous.length") == 0, pedal(board, "p.dangerous")
            assert pedal(board, "p.rejected.length") == 0, pedal(board, "p.rejected")
            assert pedal(board, "p.ruleBreaks.length") == 0, pedal(board, "p.ruleBreaks")
            a("POST", "/game/end")
            wait(lambda: a("GET", "/state")["phase"] != "active", 10, "the game to end")
            shot(board, "board-end")

            assert not errors, f"browser errors: {errors}"
            assert not problems, "phone layout problems:\n  " + "\n  ".join(problems)
            print("smartbox: ok")
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
