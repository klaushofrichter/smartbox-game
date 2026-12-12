"""Browser check for the flows beyond the first session, on a real games-service Table Host with the simulated pedal:
  - a board that was away (reloaded) carries out what the phone asked meanwhile, exactly once (E-003);
  - the board asking about unsaved changes: the phone waits, Cancel keeps the preset, Discard and switch switches
    without storing;
  - a rename asked on the phone waits while the board asks, then asks (it does not replace the question);
  - Save configuration… beyond 32 configurations says why it saved nothing;
  - the configurations are the table's: the next game has them (E-012).
  python3 scripts/e2e/smartbox_flows.py out/
"""
import json, os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, ".games-service", "scripts", "e2e"))
from playwright.sync_api import sync_playwright  # noqa: E402
from common import errors, pick_game, start_table, wait  # noqa: E402
from game_check import CHECK, TableCheck, launch, port, sent  # noqa: E402

OUT = sys.argv[1] if len(sys.argv) > 1 else "e2e-out"
os.makedirs(OUT, exist_ok=True)
PORT = port(1)
BASE = f"http://127.0.0.1:{PORT}"
KEY = "e2ekey"
T = TableCheck(BASE, KEY, OUT, "smartbox-flows", CHECK)
a, shot, phone, check, problems = T.a, T.shot, T.phone, T.check, T.problems


def start_game(board, deck):
    pick_game(board, "smartbox")
    if board.locator(".dialog [data-x=yes]").count():
        board.locator(".dialog [data-x=yes]").click()
    time.sleep(0.4)
    deck.click("#ready")
    time.sleep(0.4)
    a("POST", "/game/start")
    board.wait_for_selector(".sb-root")
    if deck.locator("#tab-game").count():
        deck.locator("#tab-game").click()
    wait(lambda: board.locator(".sb-dot[data-state=on]").count(), 20, "the board to connect")


def main():
    proc = start_table(PORT, TABLE_KEY=KEY, GAMES_DIR=os.path.join(ROOT, "games"), PUBLIC_URL=BASE)
    try:
        with sync_playwright() as p:
            browser = launch(p)
            board = T.board(browser)
            board.wait_for_selector("button.tile")
            deck = phone(browser, "Klaus", 360, 640)
            start_game(board, deck)

            # A configuration, kept by the table.
            board.locator(".sb-tab[data-tab=configs]").click()
            board.locator(".sb-capture").click()
            board.locator(".sb-sheet .sb-yes").click()
            wait(lambda: deck.locator(".sd-slot:not(.empty)").count() == 1, 5, "the configuration on the phone")

            # The board is away (reloaded) while the phone selects: the select waits in the rules and is carried out
            # once when the board is back, not again on later updates.
            wait(lambda: "User 03" in deck.locator(".sd-name").inner_text(), 5, "the phone on P03")
            board.close()
            wait(lambda: deck.locator(".sd-next").is_enabled(), 5, "the phone's ▶")
            deck.locator(".sd-next").click()
            time.sleep(0.5)
            board = T.board(browser, "board (back)")
            board.wait_for_selector(".sb-root")
            wait(lambda: board.locator(".sb-dot[data-state=on]").count(), 20, "the board to connect again")
            wait(lambda: board.evaluate("() => window.__pedal.pedal.current") == 3, 10, "the waiting select carried out")
            n = sent(board, 0x1143)
            deck.locator(".sd-tab[data-tab=rhythm]").click()
            deck.locator(".sd-start").click()
            deck.locator(".sd-start").click()
            time.sleep(1)
            assert sent(board, 0x1143) == n == 1, f"the select was carried out once: {sent(board, 0x1143)}"
            deck.locator(".sd-tab[data-tab=play]").click()

            # The board asks about unsaved changes: the phone waits; Cancel keeps; Discard and switch stores nothing.
            a("POST", "/game/prefs", {"prefs": {"confirm": True}})
            board.locator(".sb-power[data-power='2']").click()
            wait(lambda: board.locator(".sb-name").inner_text().endswith("*"), 5, "unsaved changes on the board")
            stores = sent(board, 0x114A)
            board.locator(".sb-tab[data-tab=presets]").click()
            board.locator(".sb-preset[data-index='5']").click()
            board.wait_for_selector(".sb-sheet .sb-discard")
            wait(lambda: deck.locator(".sd-next").is_disabled(), 5, "the phone's arrows to wait for the board")
            assert deck.locator(".sd-board-asks").is_visible()
            shot(board, "board-confirm")
            # a rename asked on the phone meanwhile waits until the board's question is answered, then asks
            renames = sent(board, 0x114C)
            deck.once("dialog", lambda d: d.accept("Waits"))
            deck.locator(".sd-rename").click()
            time.sleep(1)
            assert board.locator(".sb-sheet .sb-discard").is_visible(), "the rename does not replace the board's question"
            board.locator(".sb-sheet .sb-no").click()
            wait(lambda: "Rename P04?" in board.locator(".sb-sheet-title").inner_text(), 5, "the rename to ask once the question closed")
            board.locator(".sb-sheet .sb-no").click()
            assert sent(board, 0x114C) == renames, "Cancel renames nothing"
            wait(lambda: deck.locator(".sd-next").is_enabled(), 5, "the phone free again after Cancel")
            assert board.evaluate("() => window.__pedal.pedal.current") == 3, "Cancel keeps the preset"
            board.locator(".sb-preset[data-index='5']").click()
            board.locator(".sb-sheet .sb-discard").click()
            wait(lambda: board.evaluate("() => window.__pedal.pedal.current") == 5, 5, "Discard and switch to switch")
            assert sent(board, 0x114A) == stores, "Discard and switch stores nothing"
            a("POST", "/game/prefs", {"prefs": {"confirm": False}})

            # At most 32 configurations: Save configuration… says why it saved nothing.
            kept = a("GET", "/game-data/smartbox")["data"]["configs"]
            assert len(kept) == 1, kept
            more = [{**kept[0], "id": f"more-{k}", "name": f"More {k}", "slot": None, "trigger": None} for k in range(31)]
            full = os.path.join(OUT, "smartbox-flows-32.json")
            with open(full, "w") as f:
                json.dump({"format": "smartbox-configurations", "version": 1, "configs": kept + more}, f)
            board.locator(".sb-tab[data-tab=configs]").click()
            board.locator(".sb-file-input").set_input_files(full)
            board.locator(".sb-sheet .sb-yes").click()
            wait(lambda: board.locator(".sb-config").count() == 32, 5, "32 configurations")
            board.locator(".sb-capture").click()
            board.locator(".sb-sheet .sb-yes").click()
            wait(lambda: board.locator(".sb-sheet-title").inner_text() == "Not saved", 5, "the board to say the configuration was not saved")
            assert "At most 32 configurations" in board.locator(".sb-sheet-text").inner_text()
            board.locator(".sb-sheet .sb-yes").click()
            with open(full, "w") as f:
                json.dump({"format": "smartbox-configurations", "version": 1, "configs": kept}, f)
            board.locator(".sb-file-input").set_input_files(full)
            board.locator(".sb-sheet .sb-yes").click()
            wait(lambda: board.locator(".sb-config").count() == 1, 5, "the one configuration back")
            wait(lambda: len(a("GET", "/game-data/smartbox")["data"].get("configs", [])) == 1, 5, "the table to keep it")

            # The next game has the table's configuration.
            a("POST", "/game/end")
            wait(lambda: a("GET", "/state")["phase"] != "active", 10, "the game to end")
            a("POST", "/game/close", {})
            wait(lambda: a("GET", "/state")["phase"] == "idle", 10, "the lobby")
            board.wait_for_selector("button.tile")
            start_game(board, deck)
            wait(lambda: deck.locator(".sd-slot:not(.empty)").count() == 1, 10, "the table's configuration in the next game")
            check(deck, "phone (360 x 640)")

            assert not errors, f"browser errors: {errors}"
            assert not problems, "phone layout problems:\n  " + "\n  ".join(problems)
            print("smartbox flows: ok")
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
