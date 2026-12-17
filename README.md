# PassCue

A regression checklist runner for QA testers. While a test case is open it counts, from SmartSpectra face signals, how many seconds the tester's face was turned to the screen with eyes open. A Pass or Fail given with less than the case asks for is kept as given and marked "recheck" with the reason. It never fails a case and never changes a verdict.

It runs on one computer: a small Node server on 127.0.0.1 and one page in the browser.

## Requirements

- Node.js 20 or newer (built and tested on Node 24, Windows 11)
- A SmartSpectra API key from https://physiology.presagetech.com (only for the camera and video-file inputs)
- ffmpeg (only for the video-file input)
- Python with Playwright (only for the end-to-end test)

## Setup

```
npm install
```

Put the API key in the environment or in a file named `.env` next to `server.mjs`. `.env` is git-ignored.

```
SMARTSPECTRA_API_KEY=your-key
FFMPEG_PATH=C:/path/to/ffmpeg.exe
```

`FFMPEG_PATH` is only needed for `--input file` and only if `ffmpeg` is not on the PATH.

## Run

```
node server.mjs                                   # live camera (default input)
node server.mjs --input replay fixtures/session_demo.json --baseline-seconds 60 --window-seconds 60
node server.mjs --input file path/to/video.mkv --start 600 --seconds 120
```

Then open http://127.0.0.1:8787.

The replay input needs no camera, no API key and no credits. It plays numbers that SmartSpectra returned earlier for recorded footage (see `fixtures/`).

Options:

| option | default | meaning |
|---|---|---|
| `--input camera` | yes | SmartSpectra on the default camera |
| `--input file <video>` | | SmartSpectra on a video file, decoded by ffmpeg at real-time speed. `--start s` and `--seconds n` pick a slice |
| `--input replay <fixture.json>` | | play a saved signal. `--speed n` plays it faster |
| `--checklist <file>` | `checklists/sample_regression.md` | Markdown or CSV checklist |
| `--port n` | 8787 | port on 127.0.0.1 |
| `--watch-default n` | 3 | watch seconds for cases that do not set their own |
| `--baseline-seconds n` | 180 | face-forward seconds used for the tester's own blink baseline |
| `--window-seconds n` | 60 | length of the rolling window compared with that baseline |
| `--out <dir>` | `runs` | where reports are written |

SmartSpectra bills by measured time (1 credit per 30 s on the free plan when this was written). The camera and file inputs spend credits for as long as they run. Every SDK run started by this code appends a line to `CREDITS.log`.

## Using it

1. The first screen says what the camera is used for and what is saved. Nothing starts until you press a button. "Start without camera" gives a plain checklist in which every Pass or Fail tick is stored as "not observed". A Blocked tick is stored as blocked.
2. For the first five seconds look at the screen the way you normally do. That pose becomes your reference. The signal line reads "signal settling" until it is taken.
3. Work through the cases. Keys: `P` pass, `F` fail, `B` blocked, `N` note, arrow keys move, `C` takes the reference pose again (use it after you change how you sit).
4. The top bar shows the signal line (ok, no face, face not forward, signal settling, camera off), the running recheck count and the tally. The meter under the steps shows eyes-on seconds for the open case against what it needs.
5. A ticked case can be opened again. The new tick replaces the old one and is judged on the second look only.
6. "Finish run" stops the input, shows the report and writes `report.md` and `report.csv` into `runs/<time>/`.

### What the marks mean

| mark | meaning |
|---|---|
| pass, fail, blocked | the tester's verdict, with enough eyes-on seconds (blocked has no requirement) |
| pass, recheck / fail, recheck | the verdict stands; eyes-on seconds were below the case's requirement even if all untrusted time is counted in its favour. The reason is stored, for example "looked 0.4 s of the 4 s this case needs; face away for 10.4 of 10.8 s" |
| pass, not observed / fail, not observed | camera off, no signal, or too much untrusted signal time (calibration, gaps, SDK validation codes for bad light, motion, low frame rate, several faces) to say either way |
| low window | the case was ticked in a stretch where blink rate or eyes-closed time had drifted far from the tester's own first minutes. The page suggests a break once per run. It changes neither verdict nor status |

"Eyes-on" is a head-pose test with an eyes-open check. It cannot see a glance made with the eyes alone, and a bowed head with the eyes looking up at the screen is counted as away. `VALIDATION.md` has the numbers.

## Checklist format

Markdown: one case per `##` heading, steps on the lines below.

```
## SAVE-03 | Load restores position, health and inventory | watch 6
1. Note position, health and three inventory items. Save.
2. Change all three, then load the save.
3. Position, health and the three items match the note.
```

CSV: header `id,title,steps,watch_seconds`; steps separated by ` ; ` inside the cell.

`watch` is the number of seconds the result has to be watched. `checklists/sample_regression.md` has 25 generic game regression cases.

## Data handling

- The camera starts only after the Start button, and stops at "Finish run" or when the server is stopped.
- Frames go from the camera (or from ffmpeg) into the SmartSpectra SDK inside the server process. This code does not display, record, save or upload video.
- The SDK is created with `enableTelemetry: false` and is asked for the face metrics only (landmarks, blinking, talking, expressions). Pulse and breathing are not requested.
- The SDK itself contacts Presage's service for the API key and usage. What it sends is Presage's to document; see `VALIDATION.md` for the one coarse network measurement taken.
- Each landmark message is reduced in memory to a few ratios (eye openness, head turn, tilt) and dropped. Landmarks are never written to disk by the app.
- Saved per run: verdicts, notes, and per-case numbers (seconds and counts). No images.
- The server listens on 127.0.0.1 only and refuses requests whose Host or Origin is not local.
- `fixtures/` holds per-frame ratios and flags from the author's own recorded footage, used for replay and tests. No image data, no landmark coordinates.

## Tests

```
node --test                 # 27 unit tests: accumulator, decision rule, drift window, checklist, report
python test/e2e_replay.py   # headless browser against --input replay: 46 checks, writes screens/*.png
node validation/evaluate.mjs
```

The screenshots in `screens/` come from replay mode and contain no camera image.

## What was tested and what was not

Tested:

- Unit tests and the end-to-end browser test above, on Windows 11 with Node 24 and headless Chromium at 1280x720 and 1920x1080.
- The detector against 305 hand-labelled seconds from six clips of one 96 minute recording of one person. Results, including where it fails, are in `VALIDATION.md`.
- The real SDK through the server's video-file input once (31.5 s), compared with a replay of the same stretch.

Not tested:

- The live camera input. `--input camera` is written from the SDK README (`useCamera(CameraSelection.default)`) and has never been started. Treat it as untested code.
- Any person other than the author, any other camera, lighting, or seating; no glasses; more than one face.
- Sessions longer than five minutes. The longest signal used is a 305 s splice of separate clips.
- macOS and Linux.
- Whether the "low window" mark has anything to do with attention. It only says that blinking differs from the start of the session.

Known limits:

- A tester who slouches or looks at a second monitor gets needless rechecks until they press `C`.
- A tester who stares toward the screen without reading it counts as eyes-on. The tool can only say a tick was given without looking, never that a result was understood.
- `sdk.stop()` hung once on this PC after a 1280x720 run. The server gives it five seconds and then goes on.

## Files

```
server.mjs                  HTTP server, routes, input selection
lib/features.mjs            landmarks to a few ratios per frame
lib/attention.mjs           frame state, per-case totals, decision rule, drift window
lib/session.mjs             checklist run, report as Markdown and CSV
lib/sources.mjs             camera, video-file and replay inputs
lib/checklist.mjs           Markdown and CSV checklist loader
public/                     the page
checklists/                 sample checklist
fixtures/                   saved signals (numbers only)
validation/                 labels, evaluation script, saved results
tools/                      development tools that spend credits (capture, file-mode check)
test/                       unit tests and the end-to-end test
```
