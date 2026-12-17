"""End-to-end test in a headless browser against --input replay. No camera, no SDK, no credits.
usage: python test/e2e_replay.py
Needs: pip install playwright ; playwright install chromium
"""
import csv, json, os, shutil, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

APP = Path(__file__).resolve().parent.parent
PORT, PORT2 = 8791, 8792
OUT = APP / "runs" / "_e2e"
SCREENS = APP / "screens"
checks = []

def check(name, cond, detail=""):
    checks.append((name, bool(cond)))
    print(("ok   " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))

def state(port=PORT):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state", timeout=5) as r:
        return json.load(r)

def wait_signal(t, port=PORT, limit=120):
    end = time.time() + limit
    while time.time() < end:
        if state(port)["signalTime"] >= t:
            return
        time.sleep(0.05)
    raise TimeoutError(f"signal time {t} not reached")

def wait_server(port):
    for _ in range(100):
        try:
            state(port); return
        except Exception:
            time.sleep(0.1)
    raise RuntimeError("server did not start")

def main():
    shutil.rmtree(OUT, ignore_errors=True)
    SCREENS.mkdir(exist_ok=True)
    common = dict(cwd=APP, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    srv = subprocess.Popen(["node", "server.mjs", "--input", "replay", "fixtures/session_demo.json", "--speed", "4",
                            "--baseline-seconds", "60", "--window-seconds", "60", "--port", str(PORT), "--out", str(OUT)], **common)
    srv2 = subprocess.Popen(["node", "server.mjs", "--input", "replay", "fixtures/session_demo.json", "--port", str(PORT2), "--out", str(OUT / "nocam")], **common)
    try:
        wait_server(PORT); wait_server(PORT2)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--mute-audio"])
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            big = browser.new_page(viewport={"width": 1920, "height": 1080})
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(f"http://127.0.0.1:{PORT}/"); big.goto(f"http://127.0.0.1:{PORT}/")

            # consent screen
            page.wait_for_selector("#consent:not([hidden])")
            text = page.inner_text("#consent")
            check("consent screen is shown first", page.is_hidden("#run") and "Before the camera starts" in text)
            check("consent text covers use, video, saved data, telemetry", all(w in text for w in ["counts the seconds", "does not show, record, save or upload video", "No images and no face landmarks", "enableTelemetry: false"]))
            check("input has not started before the button", state()["signalTime"] == 0 and state()["phase"] == "consent")
            page.screenshot(path=str(SCREENS / "01_consent_1280.png"))
            big.screenshot(path=str(SCREENS / "01_consent_1920.png"))
            page.click("#startCam")
            page.wait_for_selector("#run:not([hidden])")

            # case 1: watched properly
            check("signal line shows settling during calibration", "signal settling" in page.inner_text("#signal"), page.inner_text("#signal"))
            wait_signal(13)
            check("signal line shows ok after calibration", "Signal: ok" in page.inner_text("#signal"), page.inner_text("#signal"))
            check("live eyes-on meter is visible and filled", page.is_visible("#meter") and "s of 3 s" in page.inner_text("#meterText"))
            page.keyboard.press("p")
            page.wait_for_function("document.querySelector('#caseId').textContent.startsWith('MENU-02')")
            s = state()
            check("case watched properly is a plain pass", s["cases"][0]["verdict"] == "pass" and s["cases"][0]["status"] == "observed", str(s["cases"][0]))

            # case 2: ticked at once
            page.keyboard.press("p")
            page.wait_for_function("document.querySelector('#caseId').textContent.startsWith('MENU-03')")
            s = state()
            check("case ticked at once is 'pass, recheck'", s["cases"][1]["verdict"] == "pass" and s["cases"][1]["status"] == "recheck", str(s["cases"][1]))
            check("recheck reason is in plain words", "this case needs" in s["lastResult"]["reason"] and "ticked after" in s["lastResult"]["reason"], s["lastResult"]["reason"])
            check("running recheck count shows 1", page.inner_text("#nRecheck") == "1")

            # arrows move, note, fail
            page.keyboard.press("ArrowDown")
            page.wait_for_function("document.querySelector('#caseId').textContent.startsWith('MENU-04')")
            page.keyboard.press("ArrowUp")
            page.wait_for_function("document.querySelector('#caseId').textContent.startsWith('MENU-03')")
            check("arrow keys move between cases", True)
            page.keyboard.press("n")
            page.wait_for_selector("#noteInput:visible")
            page.keyboard.type("flicker on back, see clip")   # contains p, f, b: must not tick anything
            page.keyboard.press("Enter")
            time.sleep(0.4)
            s = state()
            check("typing a note does not trigger verdict keys", s["active"]["index"] == 2 and s["cases"][2]["verdict"] == "" and s["active"]["note"] == "flicker on back, see clip", str(s["active"]))
            wait_signal(s["signalTime"] + 5)
            page.keyboard.press("f")
            page.wait_for_function("document.querySelector('#caseId').textContent.startsWith('MENU-04')")
            s = state()
            check("fail is stored as fail (observed)", s["cases"][2]["verdict"] == "fail" and s["cases"][2]["status"] == "observed", str(s["cases"][2]))
            page.keyboard.press("b")
            page.wait_for_function("document.querySelector('#caseId').textContent.startsWith('MENU-05')")
            check("blocked is stored as blocked", state()["cases"][3]["verdict"] == "blocked")

            # away stretch of the fixture: 91 s to 104 s of the session (the tester looks down at the desk)
            wait_signal(92.5)
            page.keyboard.press("ArrowDown")          # open SAVE-01 while the face is away
            page.wait_for_function("document.querySelector('#caseId').textContent.startsWith('SAVE-01')")
            wait_signal(98)
            check("signal line says face not forward during the away stretch", "face not forward" in page.inner_text("#signal"), page.inner_text("#signal"))
            page.screenshot(path=str(SCREENS / "02_run_away_1280.png"))
            big.screenshot(path=str(SCREENS / "02_run_away_1920.png"))
            wait_signal(102)
            page.keyboard.press("p")
            page.wait_for_function("document.querySelector('#caseId').textContent.startsWith('SAVE-02')")
            s = state()
            check("case ticked during the away stretch is 'pass, recheck'", s["cases"][5]["verdict"] == "pass" and s["cases"][5]["status"] == "recheck", str(s["cases"][5]))
            check("its reason names the face being away", "face away for" in s["lastResult"]["reason"], s["lastResult"]["reason"])
            check("last tick line on the page shows the reason", "pass, recheck" in page.inner_text("#lastResult") and "face away for" in page.inner_text("#lastResult"))
            check("running recheck count shows 2", page.inner_text("#nRecheck") == "2")
            page.screenshot(path=str(SCREENS / "03_run_recheck_1280.png"))
            big.screenshot(path=str(SCREENS / "03_run_recheck_1920.png"))

            # back on screen from 105 s: watched properly
            wait_signal(114)
            page.keyboard.press("p")
            page.wait_for_function("document.querySelector('#caseId').textContent.startsWith('SAVE-03')")
            s = state()
            check("next case, watched properly, is a plain pass", s["cases"][6]["verdict"] == "pass" and s["cases"][6]["status"] == "observed", str(s["cases"][6]))

            # second look at the case ticked at once clears its recheck
            page.click("#caseList a[data-index='1']")
            page.wait_for_function("document.querySelector('#caseId').textContent.startsWith('MENU-02')")
            wait_signal(state()["signalTime"] + 6)
            page.keyboard.press("p")
            time.sleep(0.4)
            s = state()
            check("a proper second look clears the recheck mark", s["cases"][1]["status"] == "observed" and s["counts"]["recheck"] == 1, str(s["cases"][1]))

            # low attention window (minute-95 clip starts at 185 s of the session)
            check("no break note before the window drifts", page.is_hidden("#breakNote"))
            page.click("#caseList a[data-index='7']")
            wait_signal(216)
            s = state()
            check("low attention window is raised in the minute-95 stretch", s["drift"]["low"] is True, str(s["drift"]))
            check("break note appears", page.is_visible("#breakNote"))
            page.keyboard.press("p")
            time.sleep(0.4)
            s = state()
            check("case ticked inside the window is marked, verdict and status untouched", s["cases"][7]["low"] is True and s["cases"][7]["verdict"] == "pass", str(s["cases"][7]))
            page.click("#breakOk")
            time.sleep(0.5)
            wait_signal(state()["signalTime"] + 8)
            check("break note stays away after OK (suggested once)", page.is_hidden("#breakNote"))
            check("page stayed at 1280x720 without horizontal overflow", page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"))
            check("page at 1920x1080 without horizontal overflow", big.evaluate("document.documentElement.scrollWidth <= window.innerWidth"))

            # finish and report
            page.click("#finish")
            page.wait_for_selector("#report:not([hidden])")
            page.wait_for_selector("#repCases table")
            rep = page.inner_text("#report")
            check("report page shows totals and the recheck list with reasons", "Recheck list" in rep and "SAVE-01" in page.inner_text("#repRecheck") and "face away for" in page.inner_text("#repRecheck"))
            check("report page lists the low attention window", "blinks per minute" in page.inner_text("#repLow") or "eyes closed" in page.inner_text("#repLow"), page.inner_text("#repLow"))
            check("per-case table has all 25 cases", page.locator("#repCases tbody tr").count() == 25)
            page.screenshot(path=str(SCREENS / "04_report_1280.png"), full_page=True)
            big.wait_for_selector("#repCases table")
            big.screenshot(path=str(SCREENS / "04_report_1920.png"), full_page=True)

            # exported files
            runs = [d for d in OUT.iterdir() if d.is_dir() and d.name != "nocam"]
            check("one run folder was written", len(runs) == 1, str(runs))
            md = (runs[0] / "report.md").read_text(encoding="utf-8")
            rows = list(csv.DictReader((runs[0] / "report.csv").open(encoding="utf-8", newline="")))
            by = {r["id"]: r for r in rows}
            check("report.csv has 25 rows", len(rows) == 25)
            check("csv: MENU-01 pass observed", by["MENU-01"]["verdict"] == "pass" and by["MENU-01"]["status"] == "observed")
            check("csv: SAVE-01 pass recheck with reason and numbers", by["SAVE-01"]["status"] == "recheck" and "face away for" in by["SAVE-01"]["reason"] and float(by["SAVE-01"]["away_seconds"]) > 5 and float(by["SAVE-01"]["eyes_on_seconds"]) < 3, str(by["SAVE-01"]))
            check("csv: MENU-03 fail with note", by["MENU-03"]["verdict"] == "fail" and by["MENU-03"]["note"] == "flicker on back, see clip")
            check("csv: MENU-04 blocked", by["MENU-04"]["verdict"] == "blocked")
            check("csv: SAVE-03 marked low attention window", by["SAVE-03"]["low_attention_window"] == "yes", str(by["SAVE-03"]))
            check("csv: unticked cases are 'not run'", by["VIDEO-04"]["verdict"] == "not run")
            check("report.md has totals, recheck list, low windows, per-case table", all(h in md for h in ["## Totals", "## Recheck list", "## Low attention windows", "## Per case"]) and "| SAVE-01 |" in md)
            check("exports hold no image or landmark data", not any(w in (md + json.dumps(rows)).lower() for w in ["landmark", "base64", ".png", ".jpg"]))
            with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/api/report.csv") as r:
                check("download link serves the same csv", r.read().decode("utf-8").startswith("id,title,verdict,status,reason"))
            check("no JavaScript errors on the page", not errors, str(errors))

            # no-camera mode on the second server
            p2 = browser.new_page(viewport={"width": 1280, "height": 720})
            p2.goto(f"http://127.0.0.1:{PORT2}/")
            p2.click("#startNoCam")
            p2.wait_for_selector("#run:not([hidden])")
            check("no-camera mode: signal line says camera off", "camera off" in p2.inner_text("#signal"))
            p2.keyboard.press("p"); p2.keyboard.press("f")
            time.sleep(0.5)
            s2 = state(PORT2)
            check("no-camera mode: ticks are accepted and stored as not observed", [c["verdict"] + "/" + c["status"] for c in s2["cases"][:2]] == ["pass/not observed", "fail/not observed"] and s2["counts"]["recheck"] == 0, str(s2["cases"][:2]))
            check("no-camera mode: the replay input was never started", s2["signalTime"] == 0)
            p2.screenshot(path=str(SCREENS / "05_no_camera_1280.png"))
            browser.close()
    finally:
        for p in (srv, srv2):
            p.terminate()
            try: p.wait(timeout=5)
            except Exception: p.kill()
    failed = [n for n, ok in checks if not ok]
    print(f"\n{len(checks) - len(failed)} of {len(checks)} checks passed")
    sys.exit(1 if failed else 0)

if __name__ == "__main__":
    main()
