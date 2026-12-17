# Validation

What was measured before the detector was trusted, with the numbers, including the parts that do not work.

Everything in the sections "Eyes-on detector" and "Decision rule" can be re-run from this repository without a camera, an API key or credits:

```
node validation/evaluate.mjs            # shipped thresholds, all six clips (in-sample)
node validation/evaluate.mjs --seconds  # same, plus label and prediction per second
node validation/evaluate.mjs --tune     # tune on clips A, B, D and score on C, E, F
node validation/evaluate.mjs --loco     # leave one clip out
node validation/evaluate.mjs --cases    # the decision rule on fixed-length slices
```

The outputs of those commands at the time of writing are saved in `validation/results_*.txt`.

## Material

- One recording: a 96 minute face-cam take of one person (the author) playing a game and talking, 1600x896 at 30 fps, glasses, one room, one lighting, a microphone in front of the chest.
- Six clips, 305 seconds in total, chosen by looking at stills across the whole take for moments with looking away, looking down, drinking, leaning out of frame, stretching, and steady play.

| clip | starts at | length | what happens |
|---|---|---|---|
| A | 0:45 | 60 s | head turned down to the side, drinks from a bottle, then plays and talks |
| B | 20:00 | 45 s | steady play, eyes on screen the whole time |
| C | 40:45 | 40 s | steady play, one two-second turn to profile |
| D | 67:50 | 60 s | leans far out of frame twice, head thrown back, drinks, rubs eyes, then plays |
| E | 72:55 | 40 s | looks down at the desk for 14 s, then plays |
| F | 95:05 | 60 s | yawns, stretches twice, plays with the head bowed and the eyes looking up at the screen |

- Each clip was fed once to SmartSpectra (`@smartspectra/node-sdk` 3.5, custom input, 1280x720, 30 fps, all metric groups requested). What came back was reduced to per-frame numbers and saved in `fixtures/clip_*.json`. The fixtures hold no image data and no landmark coordinates.
- Labels: one label per second (`validation/labels.json`), made from one still per second (taken at second + 0.5, cropped to the upper part of the frame, 420x210 px). `o` looking at the screen, `a` face present but away, covered or eyes shut, `n` face not visible, `u` could not tell. Totals: o 212, a 67, n 11, u 15.
- The labels were made by the AI coding assistant that was used to build this tool. No second person has checked them. A still of that size shows head pose well and eye direction poorly, so "looking at the screen" in the labels mostly means "face toward the screen, eyes open".
- 15 seconds labelled `u` are left out of every score. So are the last 2 labelled seconds of clip F, for which the SDK returned no messages.

## What the SDK gave on this footage

- About 29 metrics messages per second. 85% of them carry face landmarks: 478 points in MediaPipe face-mesh order, as integer pixel positions. Blink and talking flags sometimes arrive in a separate message with the same timestamp, so a message without landmarks does not mean the face is gone. The tracker waits 0.3 s before it says "no face".
- Validation code by time: code 0 for 274 s, code 17 (face not forward) for 8 s, code 7 (chest not in view) for 9 s, code 3 (face not centered) for 7 s, code 2 for 0.4 s.
- When the face left the frame (clip D, 11 s to 20 s and 25 s to 29 s) the SDK sent codes 3 and 7, never code 1 (no face found). The tool therefore takes "no face" from missing landmarks, not from code 1.
- Code 17 came only on strong turns. Most labelled away seconds kept code 0 with landmarks present. A detector that uses only "face found and code 0" catches 22 of 76 not-on seconds (see the comparison row below).
- Blink flag: comes in bursts of 0.03 s to 0.5 s that line up with dips in eye openness. It marks the closing, not the closed state. Three stretches with eye openness below 65% of the open value for 0.73 s, 0.87 s (clip A) and 0.97 s (clip F) had no blink flag at all. So the blink flag alone cannot show a long closure, and the tool derives eye openness from the landmarks (lid gap divided by eye width, mean of both eyes) and uses both.
  - Limit of that finding: all three stretches happened while the head or the gaze was going down. Lowered lids and shut lids give the same number. The footage has no clean case of eyes shut with the face straight at the screen, so long closures are covered by a synthetic unit test only.
- Talking flag: fires with a hand or a bottle in front of the mouth (clip A 9 s to 11 s: 29 to 30 flagged frames per second; clip D 46 s to 50 s) and even in seconds with no landmarks (clip D 13 s to 15 s). The tool shows talking seconds as a number and uses them in no decision.
- Iris points (468 to 477): with the face about 186 px wide the eye is about 25 px wide, and the iris position between the eye corners wandered between 0.45 and 0.65 during steady on-screen play in clip B. That is too coarse to tell a glance away from a glance at the screen. No gaze feature is used.
- Pulse and breathing were captured for these six clips to see if they could change a decision. Pulse values in on-screen seconds (68 to 101) and in away seconds (75 to 94) overlap. Breathing rate jumped between 4 and 49 with the chest mostly hidden by the microphone. Neither is used, shown or requested by the app (it requests the face metrics only).
- `sdk.stop()` did not return after the first 1280x720 run on this PC and the process had to be ended. The app gives stop five seconds and then moves on.

## Eyes-on detector

Definition (in `lib/attention.mjs`): a frame is eyes-on when landmarks are present, the head pose is within tolerance of the tester's own calibrated pose, and the eyes are not closed.

- Pose numbers from landmarks (`lib/features.mjs`): yaw = nose offset from the middle of the cheeks in face widths, pitch = nose offset from the middle of forehead and chin in face heights, face height over width, sideways tilt in degrees.
- Calibrated pose: the median of the first 5 seconds of face frames. In this footage the straight-at-the-screen yaw is 0.205, not 0, because the camera is off to one side. A fixed "forward" would be wrong for this desk, so the reference is personal.
- For validation the reference pose comes from the first 5 s of clip B and is then held fixed for all six clips, from minute 1 to minute 95.
- Per-second prediction: on-screen when at least half of the second is eyes-on (a blink shorter than half a second does not break it).

### 1. Tuned on half, scored on the other half

The split was fixed before any SDK output for C, E or F had been looked at. Grid search on A, B, D (objective: recall of on-screen seconds plus share of not-on seconds caught) picked yaw 0.17, pitch 0.03, face ratio 0.11, tilt 25.

| | on-screen s | not-on s | precision of "eyes-on" | recall of "eyes-on" | not-on caught | on→on | on→not | not→on | not→not |
|---|---|---|---|---|---|---|---|---|---|
| tuning clips A+B+D | 101 | 54 | 97.1% | 99.0% | 94.4% | 100 | 1 | 3 | 51 |
| held-out clips C+E+F | 111 | 22 | 94.5% | 62.2% | 81.8% | 69 | 42 | 4 | 18 |
| held-out C | 37 | 2 | 100% | 100% | 100% | 37 | 0 | 0 | 2 |
| held-out E | 26 | 14 | 95.5% | 80.8% | 92.9% | 21 | 5 | 1 | 13 |
| held-out F | 48 | 6 | 78.6% | 22.9% | 50.0% | 11 | 37 | 3 | 3 |

So thresholds tuned on three clips did not carry over. The tight pitch tolerance that fitted A, B and D calls most of clip F "away", because in F the head is bowed while the eyes look up at the screen.

### 2. Leave one clip out

Thresholds tuned on five clips, scored on the sixth, six times.

| held out | tuned thresholds (yaw, pitch, ratio, tilt) | on→on | on→not | not→on | not→not |
|---|---|---|---|---|---|
| A | 0.14, 0.08, 0.06, 11 | 36 | 2 | 3 | 15 |
| B | 0.14, 0.08, 0.085, 11 | 45 | 0 | 0 | 0 |
| C | 0.14, 0.08, 0.06, 11 | 37 | 0 | 0 | 2 |
| D | 0.2, 0.08, 0.085, 25 | 17 | 1 | 5 | 31 |
| E | 0.14, 0.08, 0.06, 11 | 26 | 0 | 1 | 13 |
| F | 0.14, 0.04, 0.11, 25 | 17 | 31 | 3 | 3 |
| total | | 178 | 34 | 12 | 64 |

Total: precision 93.7%, recall 84.0%, not-on caught 84.2%. Clip F is again the failure: without F in the tuning set nothing teaches the detector that a bowed head can still be on-screen.

### 3. Shipped thresholds

The shipped thresholds (yaw 0.14, pitch 0.08, face ratio 0.06, tilt 11) are the grid optimum over all six clips. That means the numbers in this table are in-sample and optimistic. The out-of-sample estimates are the two sections above.

| | on-screen s | not-on s | precision | recall | not-on caught | on→on | on→not | not→on | not→not |
|---|---|---|---|---|---|---|---|---|---|
| all six | 212 | 76 | 96.1% | 92.0% | 89.5% | 195 | 17 | 8 | 68 |
| A | 38 | 18 | 92.3% | 94.7% | 83.3% | 36 | 2 | 3 | 15 |
| B | 45 | 0 | 100% | 100% | n/a | 45 | 0 | 0 | 0 |
| C | 37 | 2 | 100% | 100% | 100% | 37 | 0 | 0 | 2 |
| D | 18 | 36 | 94.1% | 88.9% | 97.2% | 16 | 2 | 1 | 35 |
| E | 26 | 14 | 96.3% | 100% | 92.9% | 26 | 0 | 1 | 13 |
| F | 48 | 6 | 92.1% | 72.9% | 50.0% | 35 | 13 | 3 | 3 |
| comparison: face found and SDK code 0 only, all six | 212 | 76 | 79.7% | 100% | 28.9% | 212 | 0 | 54 | 22 |

The comparison row is what the SDK's own flags give without the landmark geometry. The geometry is what moves "not-on caught" from 28.9% to 89.5%.

### Failure cases seen

- Clip F, 13 on-screen seconds called away (3 to 4, 8 to 9, 20 to 22, 25 to 27, 43 to 45): head bowed, eyes up at the screen. Head pose cannot tell this from looking down at the desk. In the tool this shows as "face not forward (head down)" and can cost a needless recheck.
- Clip F, 14 s to 16 s, labelled eyes shut during a stretch, called on: face straight at the camera, eye openness 0.18 to 0.25 against an open value of 0.25. Either the eyes were only narrowed or the mesh did not follow the lids. This is a missed not-on.
- Clip A, 3 s and 16 s to 17 s: looking down with the nose still near the calibrated position, and a hand at the glasses. Called on.
- Clip D, 0 s to 4 s and 36 s: left unlabelled; the head is tilted and I could not tell where the eyes were.
- Clip E, second 6: the turn starts inside that second. A boundary error of under a second.
- A posture change is not followed automatically. Two things were tried after the fact, on clip F only, with the A+B+D thresholds: (a) taking the reference pose again inside the bowed posture (19 s to 25 s of the clip) raised on→on from 11 to 31 of 48 with not→on 1; (b) letting the reference pose drift slowly toward the current pose (time constants 20 s and 60 s) did not help (on→on 6 and 8 of 48), because the tester alternates between two postures instead of drifting. The app therefore has a Recalibrate key (C) and no automatic drift. Neither result is held-out.

## Decision rule

Rule: a Pass or Fail with fewer eyes-on seconds than the case's `watch` value is stored as "recheck". If the missing seconds could be explained by untrusted signal time (calibration, signal gap, SDK codes 2, 5, 6, 10, 11, 12), it is stored as "not observed" instead. The verdict is never changed.

Check on the clips: every clip was cut into pretend cases of a fixed length, one starting each second. Truth: the labels have at least `watch` on-screen seconds in the slice. Detector: eyes-on seconds summed over the same frames reach `watch`. Slices that contain an unlabelled second are left out. Shipped thresholds, so in-sample; neighbouring slices overlap, so the counts are not independent.

| slice, watch | clips | recheck caught | recheck missed | needless recheck | observed, correct |
|---|---|---|---|---|---|
| 8 s, 3 s | A+B+D | 35 | 0 | 0 | 78 |
| 8 s, 3 s | C+E+F | 11 | 0 | 4 | 75 |
| 10 s, 5 s | A+B+D | 31 | 0 | 0 | 70 |
| 10 s, 5 s | C+E+F | 13 | 0 | 6 | 61 |
| 15 s, 8 s | A+B+D | 21 | 0 | 0 | 53 |
| 15 s, 8 s | C+E+F | 13 | 0 | 3 | 43 |

No slice that should have been a recheck was let through. The errors go the other way: 3 to 6 needless rechecks, all in clip F. The detector counts strictly (a second called "away" adds nothing), so its mistakes cost the tester a second look, not a missed one.

## Low attention window

Rule (in `lib/attention.mjs`, `DriftMonitor`): the tester's own blink rate and eyes-closed share are taken from the first minutes of face-forward time (default 180 s). After that a rolling window (default 60 s) is "low attention" when at least half of it had the face forward and one of these holds:

- eyes-closed share of face-forward time is above max(4 x own start, own start + 6 points)
- one closure lasted 1.0 s or longer
- blink rate is above max(3 x own start, own start + 15 per minute)

Where the numbers come from. Per clip, with the reference pose from clip B:

| clip | minute of the take | blinks per minute of face-forward time | eyes closed, share of face-forward time | longest closure |
|---|---|---|---|---|
| A | 1 | 19.6 | 8.2% | 0.87 s |
| B | 20 | 9.5 | 1.8% | 0.20 s |
| C | 41 | 9.6 | 2.1% | 0.20 s |
| D | 68 | 18.4 | 4.4% | 0.23 s |
| E | 73 | 13.6 | 4.9% | 0.57 s |
| F | 95 | 44.1 | 12.1% | 0.30 s |

With B and C as "own start" (about 9.5 per minute and 2%), ordinary clips D and E already reach 2 times the blink rate and 2.5 times the closed share. A first version of the rule at 2 x and 3 x fired on them. The shipped factors sit above every ordinary clip and below clip F: 3 x gives 28.5 blinks per minute (D is 18.4, F is 44.1); max(4 x, +6 points) gives 8% closed (E is 4.9%, F is 12.1%). Clip A sits at 8.2%, on the edge; its high share comes from looking down at the desk with lowered lids, not from the start of the session being tiring. The 1.0 s closure limit is not from this data (no closure that long occurred with the face forward); ordinary blinks here were 0.1 s to 0.5 s.

On the spliced replay session `fixtures/session_demo.json` (B, C, E, D, F, A end to end; own start taken from the first 60 s: 8.0 blinks per minute, 1.7% closed) the rule raises one window, 18 s into clip F, with "26 blinks per minute (your start: 8)".

What this does not show:

- That the tester was less attentive in clip F. Nothing in the footage measures attention. Blink rate also rises with dry eyes, talking, screen brightness and time awake. The mark says "this stretch differs from how you started", and the page words it that way.
- Anything about other people. One person, one session, six clips, and the thresholds were set after seeing all six.
- A 60 s window over a 305 s splice of separate clips is not a long continuous pass. The rule has not been run on hours of continuous signal.

## What was run through the real SDK, and what was not

- Six clip captures through `tools/capture_raw.mjs` (custom input, all metric groups): 305 s.
- One run of the real server path, `node server.mjs --input file` on 31.5 s of clip E's stretch with the face metrics only (`tools/file_mode_check.mjs`): three cases ticked over HTTP at the same signal times as an offline replay of the fixture. Live gave not observed / recheck / observed with eyes-on 0.1 s, 0.4 s, 10.1 s; replay gave the same three statuses with 0.0 s, 0.4 s, 10.1 s. So requesting only the face metrics gives the same face signals as requesting everything.
- Network during that run: all network adapters of the PC together sent 0.69 MB in the roughly 40 s of the run, and 0.49 MB in a 40 s idle control right after. This is a system-wide count that includes every other program, taken once. It is enough to say the 720p frames were not uploaded as video. It does not say what the SDK's own traffic contains.
- SDK time for the validation captures and the file-mode check: 336.5 s, 11.2 credits. Later runs (a clean-install check and demo takes) are listed in `CREDITS.log`, which is not in the repository because it names local files.
- Not run: the live camera path (`--input camera`, `useCamera(CameraSelection.default)`). It is implemented from the SDK README and has never been started, because the person in front of the camera was asleep while this was built. Nothing in this file says anything about live camera behaviour, auto exposure, or frame rate on a real camera.
- Not tested: other people, other cameras, no glasses, low light, more than one face in view, a tester who looks at a second monitor, sessions longer than five minutes.
