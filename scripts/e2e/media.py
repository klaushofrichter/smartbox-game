"""The README's screenshots (docs/media/), on a real Table Host with the simulated pedal: the board at 960 x 540 and the
phone at 320 x 568, both at device scale 2. Not a check; run it by hand after a visible change.
  python3 scripts/e2e/media.py [docs/media]
"""
import os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, ".games-service", "scripts", "e2e"))
from playwright.sync_api import sync_playwright  # noqa: E402
from common import pick_game, start_table, wait  # noqa: E402
from game_check import TableCheck, launch, port  # noqa: E402

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "docs", "media")
os.makedirs(OUT, exist_ok=True)
PORT = port(3)
BASE = f"http://127.0.0.1:{PORT}"
T = TableCheck(BASE, "e2ekey", OUT, "unused")
a = T.a


def save(page, name):
    page.wait_for_timeout(400)
    page.screenshot(path=os.path.join(OUT, f"{name}.png"))


def main():
    proc = start_table(PORT, TABLE_KEY="e2ekey", GAMES_DIR=os.path.join(ROOT, "games"), PUBLIC_URL=BASE)
    try:
        with sync_playwright() as p:
            browser = launch(p)
            board = T.board(browser, viewport=(960, 540), scale=2)
            board.wait_for_selector("button.tile")
            deck = T.phone(browser, "Klaus", 320, 568)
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
            # two configurations for the phone's quick slots
            board.locator(".sb-tab[data-tab=configs]").click()
            for opt in (None, "preset"):
                board.locator(".sb-capture").click()
                if opt:
                    board.locator(f".sb-chip[data-opt={opt}]").click()
                board.locator(".sb-sheet .sb-yes").click()
                time.sleep(0.4)
            board.locator(".sb-tab[data-tab=presets]").click()
            # the delay, with Sync on
            board.locator(".sb-tile-body[data-slot='7']").click()
            sync = board.locator(".sb-fader:has(.sb-f-name:text-is('Sync')) .sb-switch")
            if sync.count():
                sync.click()
            time.sleep(0.6)
            deck.locator(".sd-tab[data-tab=rhythm]").click()
            deck.locator(".sd-rhythms .sd-chip").nth(3).click()
            deck.locator(".sd-drum-vol .sd-chip").nth(3).click()
            deck.locator(".sd-tab[data-tab=play]").click()
            wait(lambda: deck.locator(".sd-slot:not(.empty)").count() == 2, 5, "the quick slots")
            save(board, "board")
            save(deck, "phone-preset")
            deck.locator(".sd-tab[data-tab=rhythm]").click()
            save(deck, "phone-rhythm")
            deck.locator(".sd-tab[data-tab=pedal]").click()
            save(deck, "phone-pedal")
            print(f"screenshots in {OUT}")
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
