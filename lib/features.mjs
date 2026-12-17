// Turns one SmartSpectra metrics message into one small "frame" of numbers.
// Landmarks are used here and then dropped: nothing in this file stores or returns coordinates.
// The SDK returns 478 points in the MediaPipe face-mesh order (468 mesh points + 10 iris points),
// as integer pixel positions in the input frame.

const R_EYE = { outer: 33, inner: 133, up: [160, 158], down: [144, 153], iris: 468 };
const L_EYE = { outer: 263, inner: 362, up: [387, 385], down: [373, 380], iris: 473 };
const NOSE = 1, CHIN = 152, FOREHEAD = 10, CHEEK_R = 234, CHEEK_L = 454, LIP_UP = 13, LIP_DOWN = 14;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const r3 = (x) => Math.round(x * 1000) / 1000;

function eye(p, e) {
  const w = dist(p[e.outer], p[e.inner]);
  if (!(w > 0)) return null;
  const open = (dist(p[e.up[0]], p[e.down[0]]) + dist(p[e.up[1]], p[e.down[1]])) / (2 * w);
  return { open, w };
}

// landmarks: array of {x, y}; frameW/frameH: size of the frame the SDK saw.
export function faceNumbers(p, frameW, frameH) {
  if (!p || p.length < 468) return null;
  const faceW = dist(p[CHEEK_R], p[CHEEK_L]);
  const faceH = dist(p[FOREHEAD], p[CHIN]);
  if (!(faceW > 0) || !(faceH > 0)) return null;
  const r = eye(p, R_EYE), l = eye(p, L_EYE);
  if (!r || !l) return null;
  const midX = (p[CHEEK_R].x + p[CHEEK_L].x) / 2, midY = (p[FOREHEAD].y + p[CHIN].y) / 2;
  // Unit vectors of the face's own axes, so yaw and pitch do not change when the head is only tilted sideways.
  const ax = { x: (p[CHEEK_L].x - p[CHEEK_R].x) / faceW, y: (p[CHEEK_L].y - p[CHEEK_R].y) / faceW };
  const ay = { x: (p[CHIN].x - p[FOREHEAD].x) / faceH, y: (p[CHIN].y - p[FOREHEAD].y) / faceH };
  const nx = p[NOSE].x - midX, ny = p[NOSE].y - midY;
  return {
    // eye openness: lid gap divided by eye width, mean of both eyes (about 0.25 open, near 0.1 shut)
    ear: r3((r.open + l.open) / 2),
    // head turn left/right: nose offset from the middle of the cheeks, in face widths (0 = straight at the camera)
    yaw: r3((nx * ax.x + ny * ax.y) / faceW),
    // head up/down: nose offset from the middle of forehead and chin, in face heights
    pitch: r3((nx * ay.x + ny * ay.y) / faceH),
    // sideways tilt in degrees
    roll: Math.round(Math.atan2(ax.y, ax.x) * 1800 / Math.PI) / 10,
    // face size and position as fractions of the frame
    fw: r3(faceW / frameW),
    cx: r3(midX / frameW),
    cy: r3(midY / frameH),
    // face proportions (height over width): gets small when the head is bowed or thrown back
    asp: r3(faceH / faceW),
    mouth: r3(dist(p[LIP_UP], p[LIP_DOWN]) / faceH),
  };
}

// One decoded metrics message -> one frame record. tSec is seconds since the session started.
export function frameFromMetrics(decoded, tSec, frameW, frameH) {
  const face = (decoded && decoded.face) || {};
  const out = { t: Math.round(tSec * 1000) / 1000 };
  const lm = face.landmarks && face.landmarks.length ? face.landmarks[face.landmarks.length - 1] : null;
  const nums = lm ? faceNumbers(lm.value, frameW, frameH) : null;
  if (nums) Object.assign(out, nums, { lm: 1, st: lm.stable ? 1 : 0 });
  else out.lm = 0;
  if (face.blinking && face.blinking.length) {
    out.bk = face.blinking.some((b) => b.detected) ? 1 : 0;
    out.bst = face.blinking.some((b) => b.stable) ? 1 : 0;
  }
  if (face.talking && face.talking.length) out.tk = face.talking.some((b) => b.detected) ? 1 : 0;
  return out;
}
