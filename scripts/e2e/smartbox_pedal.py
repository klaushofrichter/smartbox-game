"""Browser check for the pedal's states (E-002, E-011, E-015) on a real games-service Table Host with the simulated
pedal behind fake WebMIDI:
  - no pedal at the start: board and phone say how to connect it; plugged in later, the board connects by itself;
  - unplugged during the game: the board and the phone say so, the controls are off; plugged in again, the board
    connects by itself once the MIDI ports have rested, and the game goes on;
  - MIDI not allowed yet: the board offers Connect pedal, and the tap (where the browser asks) connects;
  - MIDI refused by the browser, and a browser without WebMIDI: the board says so clearly;
  - a firmware other than V1.0.5: board and phone say so, and only the reads of a connection reach the pedal;
  - a pedal that stops answering: the board stops sending, says so, and does not try again by itself.
  python3 scripts/e2e/smartbox_pedal.py out/
"""
import os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, ".games-service", "scripts", "e2e"))
from playwright.sync_api import expect, sync_playwright  # noqa: E402
from common import errors, pick_game, start_table, wait  # noqa: E402
from game_check import CHECK, TableCheck, launch, port  # noqa: E402

OUT = sys.argv[1] if len(sys.argv) > 1 else "e2e-out"
os.makedirs(OUT, exist_ok=True)
PORT = port(2)
BASE = f"http://127.0.0.1:{PORT}"
KEY = "e2ekey"
T = TableCheck(BASE, KEY, OUT, "smartbox-pedal", CHECK)
a, shot, phone = T.a, T.shot, T.phone
READS = [0x1210, 0x1240, 0x1241, 0x1243]
# What reached the pedal apart from the reads of a connection.
WRITES = "() => window.__pedal.pedal.received.filter((r) => r.kind !== 'message' || ![0x1210, 0x1240, 0x1241, 0x1243].includes((r.bytes[0] << 8) | r.bytes[1])).length"


def board_with(browser, label, **options):
    page = T.board(browser, label, **options)
    page.wait_for_selector(".sb-root, button.tile")
    return page


def conn(board):
    """What the board says about the pedal: the notice panel's full text while it is not ready."""
    n = board.locator(".sb-notice")
    return n.inner_text() if n.is_visible() else board.locator(".sb-conn-text").inner_text()


def phone_status(deck):
    deck.locator(".sd-tab[data-tab=pedal]").click()
    return deck.locator(".sd-status-text").inner_text()


def main():
    proc = start_table(PORT, TABLE_KEY=KEY, GAMES_DIR=os.path.join(ROOT, "games"), PUBLIC_URL=BASE)
    try:
        with sync_playwright() as p:
            browser = launch(p)

            # No pedal at the start.
            board = board_with(browser, "board (no pedal)", absent=True)
            deck = phone(browser, "Klaus", 320, 568)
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
            wait(lambda: "No pedal" in conn(board), 10, "the board to say there is no pedal")
            expect(board.locator(".sb-connect"), "Connect pedal is offered in the bar").to_be_visible()
            expect(board.locator(".sb-notice-connect"), "and in the notice panel").to_be_visible()
            req = board.locator(".sb-req").inner_text()
            assert "Smart Box" in req and "V1.0.5" in req and "Chrome" in req, f"the notice names the device, firmware and browser: {req}"
            assert "V1.0.5" in deck.locator(".sd-req").inner_text(), "the phone names the required firmware"
            wait(lambda: "No pedal" in phone_status(deck), 5, "the phone to say there is no pedal")
            shot(board, "no-pedal")
            board.evaluate("() => window.__pedal.plug()")
            wait(lambda: board.locator(".sb-dot[data-state=on]").count(), 20, "the board to connect when the pedal is plugged in")
            wait(lambda: phone_status(deck).startswith("Connected"), 5, "the phone to see the pedal")

            # Unplugged during the game, then plugged in again: connected by itself after the ports' rest.
            board.evaluate("() => window.__pedal.unplug()")
            wait(lambda: "disconnected" in conn(board), 5, "the board to say the pedal was disconnected")
            wait(lambda: "disconnected" in phone_status(deck), 5, "the phone to say the pedal was disconnected")
            deck.locator(".sd-tab[data-tab=play]").click()
            expect(deck.locator(".sd-next"), "the phone's ◀ ▶ are off without a pedal").to_be_disabled()
            expect(board.locator(".sb-power[data-power='0']"), "the board's controls are off without a pedal").to_be_disabled()
            unplugged = time.time()
            board.evaluate("() => window.__pedal.plug()")
            wait(lambda: board.locator(".sb-dot[data-state=on]").count(), 20, "the board to reconnect by itself")
            rested = time.time() - unplugged
            assert rested >= 5.5, f"the board connected again {rested:.1f} s after the unplug, before the ports rested six seconds"
            deck.locator(".sd-next").click()
            wait(lambda: board.evaluate("() => window.__pedal.pedal.current") == 3, 5, "the game to go on after reconnecting")
            board.context.close()

            # MIDI not allowed yet: Connect pedal, where the browser asks, connects.
            board = board_with(browser, "board (MIDI to allow)", permission="prompt")
            wait(lambda: "MIDI not allowed yet" in conn(board), 15, "the board to ask for a tap")
            assert board.evaluate("() => window.__pedal.pedal.received.length") == 0, "nothing reaches the pedal before the tap"
            shot(board, "allow-midi")
            board.locator(".sb-notice-connect").click()
            wait(lambda: board.locator(".sb-dot[data-state=on]").count(), 15, "the tap to connect")
            board.context.close()

            # MIDI refused by the browser.
            board = board_with(browser, "board (MIDI refused)", permission="denied")
            wait(lambda: "MIDI not allowed" in conn(board) and "site settings" in conn(board), 15, "the board to say MIDI is refused")
            assert board.evaluate("() => window.__pedal.pedal.received.length") == 0
            shot(board, "midi-refused")
            board.context.close()

            # A browser without WebMIDI.
            board = board_with(browser, "board (no WebMIDI)", noMidi=True)
            wait(lambda: "No MIDI access" in conn(board) and "Google Chrome" in conn(board), 15, "the board to say it has no WebMIDI")
            board.context.close()

            # Another firmware: said on board and phone, nothing but the reads reaches the pedal.
            board = board_with(browser, "board (other firmware)", firmware="other")
            wait(lambda: "not supported" in conn(board), 15, "the board to refuse the firmware")
            assert "V1.0.6" in conn(board) and "V1.0.5" in conn(board), conn(board)
            assert board.locator(".sb-faders").is_hidden(), "no faders for an unsupported pedal"
            wait(lambda: "not supported" in phone_status(deck), 5, "the phone to say the firmware is not supported")
            deck.locator(".sd-tab[data-tab=play]").click()
            assert deck.locator(".sd-next").is_disabled(), "the phone's ◀ ▶ are off for an unsupported pedal"
            board.locator(".sb-power[data-power='0']").click(force=True)
            time.sleep(0.5)
            assert board.evaluate(WRITES) == 0, "nothing may be written to an unsupported pedal"
            shot(board, "unsupported")
            board.context.close()

            # A pedal that stops answering: the board stops sending and says so, and waits for a touch.
            board = board_with(browser, "board (silent)")
            wait(lambda: board.locator(".sb-dot[data-state=on]").count(), 15, "the board to connect")
            board.evaluate("() => window.__pedal.pedal.faults.goSilent()")
            board.locator(".sb-power[data-power='0']").click()
            wait(lambda: "stopped answering" in conn(board), 15, "the board to say the pedal stopped answering")
            wait(lambda: "stopped answering" in phone_status(deck), 5, "the phone to say so too")
            n = board.evaluate("() => window.__pedal.pedal.received.length")
            time.sleep(8)
            assert board.evaluate("() => window.__pedal.pedal.received.length") == n, "nothing more is sent to a silent pedal"
            assert board.locator(".sb-dot[data-state=on]").count() == 0, "no reconnect without a touch"
            shot(board, "silent")
            board.evaluate("() => window.__pedal.pedal.faults.wake()")
            board.locator(".sb-notice-connect").click()
            wait(lambda: board.locator(".sb-dot[data-state=on]").count(), 15, "Connect pedal to connect again")
            assert board.evaluate("() => window.__pedal.pedal.dangerous.length") == 0

            assert not errors, f"browser errors: {errors}"
            print("smartbox pedal states: ok")
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
