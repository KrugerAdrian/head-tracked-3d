import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  RIG,
  ZERO_DELTA,
  averagePoses,
  extractHeadPose,
  faceBox,
  mapDeltaToView,
  poseDelta,
  sanitizeSettings,
  smoothDelta,
  smoothingAlpha,
  softUnit,
  viewFromNormalized,
  wrapAngle,
} from '../src/pose.js';

const close = (actual, expected, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} ≈ ${expected} (±${eps})`);

/** Build the same rotation convention used by the pose extractor, column-major 4×4. */
function matrixFromPose({ x = 0, y = 0, z = -60, yaw = 0, pitch = 0, roll = 0 }) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  // R = Ry(yaw) · Rx(−pitch) · Rz(roll)
  const r00 = cy * cr - sy * sp * sr;
  const r01 = -cy * sr - sy * sp * cr;
  const r02 = sy * cp;
  const r10 = cp * sr;
  const r11 = cp * cr;
  const r12 = sp;
  const r20 = -sy * cr - cy * sp * sr;
  const r21 = sy * sr - cy * sp * cr;
  const r22 = cy * cp;
  return [r00, r10, r20, 0, r01, r11, r21, 0, r02, r12, r22, 0, x, y, z, 1];
}

const IDENTITY = { x: 10, y: 5, z: -60, yaw: 0, pitch: 0, roll: 0 };

test('extractHeadPose reads translations in centimetres', () => {
  const raw = matrixFromPose(IDENTITY);
  const pose = extractHeadPose(raw);
  assert.ok(pose);
  close(pose.x, 10);
  close(pose.y, 5);
  close(pose.z, -60);
  close(pose.yaw, 0);
  close(pose.pitch, 0);
  close(pose.roll, 0);
});

test('extractHeadPose recovers yaw, pitch and roll in subject space', () => {
  const raw = matrixFromPose({ ...IDENTITY, yaw: 0.35, pitch: -0.22, roll: 0.18 });
  const pose = extractHeadPose(raw);
  close(pose.yaw, 0.35, 1e-9);
  close(pose.pitch, -0.22, 1e-9);
  close(pose.roll, 0.18, 1e-9);
});

test('extractHeadPose rejects malformed or absurd matrices', () => {
  assert.equal(extractHeadPose(null), null);
  assert.equal(extractHeadPose([1, 2, 3]), null);
  assert.equal(extractHeadPose(new Array(16).fill(0)), null);
  assert.equal(extractHeadPose([...matrixFromPose(IDENTITY).slice(0, 14), NaN, 1]), null);
  // z must be in front of the camera.
  assert.equal(extractHeadPose(matrixFromPose({ ...IDENTITY, z: 0 })), null);
});

test('poseDelta and averagePoses wrap angles across ±π', () => {
  const a = { x: 0, y: 0, z: -60, yaw: 3.1, pitch: 0, roll: 0 };
  const b = { x: 0, y: 0, z: -60, yaw: -3.1, pitch: 0, roll: 0 };
  close(poseDelta(b, a).yaw, wrapAngle(-3.1 - 3.1), 1e-12);
  assert.ok(Math.abs(poseDelta(b, a).yaw) < 0.1);
  const avg = averagePoses([a, b]);
  assert.ok(Math.abs(Math.abs(avg.yaw) - Math.PI) < 0.05, `avg yaw ${avg.yaw}`);
});

test('softUnit has a dead-zone, is odd and saturates smoothly', () => {
  assert.equal(softUnit(0.4, 10, 0.5), 0);
  assert.equal(softUnit(-0.5, 10, 0.5), 0);
  assert.ok(softUnit(0.6, 10, 0.5) > 0);
  assert.ok(softUnit(0.6, 10, 0.5) < 0.02);
  close(softUnit(5, 10, 0.5), -softUnit(-5, 10, 0.5));
  assert.ok(softUnit(50, 10, 0.5) < 1);
  assert.ok(softUnit(50, 10, 0.5) > 0.95);
  assert.ok(softUnit(10, 10, 0.5) > softUnit(5, 10, 0.5));
});

test('subject movement maps to the same direction in viewer space', () => {
  // Subject moves to their right → raw image x decreases → view moves right.
  const right = mapDeltaToView({ ...ZERO_DELTA, x: -8 });
  assert.ok(right.camera.x > 0, 'moving right should move the camera +X');
  assert.ok(right.normalized.x > 0);
  // Subject moves up → +Y.
  assert.ok(mapDeltaToView({ ...ZERO_DELTA, y: 8 }).camera.y > 0);
  // Subject leans toward the screen → raw z becomes less negative → camera moves forward (−Z).
  assert.ok(mapDeltaToView({ ...ZERO_DELTA, z: 8 }).camera.z < 0);
  // Subject looks up → camera pitches up.
  assert.ok(mapDeltaToView({ ...ZERO_DELTA, pitch: 0.3 }).camera.pitch > 0);
  // Subject turns left → camera yaws left (+Y rotation).
  assert.ok(mapDeltaToView({ ...ZERO_DELTA, yaw: 0.3 }).camera.yaw > 0);
  // Subject tilts right → camera rolls clockwise (−Z rotation).
  assert.ok(mapDeltaToView({ ...ZERO_DELTA, roll: 0.2 }).camera.roll < 0);
});

test('mapping is bounded and scales with sensitivity', () => {
  const huge = mapDeltaToView({ x: 999, y: -999, z: 999, yaw: 99, pitch: -99, roll: 99 });
  close(huge.camera.x, -RIG.spanX * DEFAULT_SETTINGS.sensitivity);
  close(huge.camera.y, -RIG.spanY * DEFAULT_SETTINGS.sensitivity);
  close(huge.camera.z, -RIG.spanZ * DEFAULT_SETTINGS.sensitivity);
  assert.ok(huge.camera.z < 0, 'leaning in moves the camera toward the scene');
  assert.ok(Math.abs(huge.camera.yaw) <= RIG.maxYaw * 1.2 * RIG.lookYaw + 1e-9);
  assert.ok(Math.abs(huge.camera.roll) <= RIG.maxPitch * 1.2 * RIG.lookRoll + 1e-9);
  // Hard camera safety rails hold even at maximum sensitivity.
  const maxed = mapDeltaToView({ x: 999, y: -999, z: 999 }, { ...DEFAULT_SETTINGS, sensitivity: 2.0 });
  assert.equal(maxed.camera.x, -RIG.maxOffsetX);
  assert.equal(maxed.camera.y, -RIG.maxOffsetY);
  assert.equal(maxed.camera.z, -RIG.maxOffsetZ);

  const delta = { ...ZERO_DELTA, x: -6, y: 4, z: 5 };
  const low = mapDeltaToView(delta, { ...DEFAULT_SETTINGS, sensitivity: 0.5 });
  const high = mapDeltaToView(delta, { ...DEFAULT_SETTINGS, sensitivity: 2.0 });
  close(high.camera.x, low.camera.x * 4, 1e-9);
  close(high.camera.y, low.camera.y * 4, 1e-9);
  close(high.camera.z, low.camera.z * 4, 1e-9);
});

test('look setting scales rotation only', () => {
  const d = { ...ZERO_DELTA, x: -4, yaw: 0.3 };
  const noLook = mapDeltaToView(d, { ...DEFAULT_SETTINGS, look: 0 });
  const lotsLook = mapDeltaToView(d, { ...DEFAULT_SETTINGS, look: 1.2 });
  close(noLook.camera.x, lotsLook.camera.x);
  assert.equal(noLook.camera.yaw, 0);
  assert.ok(lotsLook.camera.yaw > 0);
});

test('default dead-zone keeps a still head perfectly still', () => {
  const view = mapDeltaToView({ ...ZERO_DELTA, x: 0.3, y: -0.4, z: 0.2, yaw: 0.001 });
  assert.equal(view.camera.x, 0);
  assert.equal(view.camera.y, 0);
  assert.equal(view.camera.z, 0);
  assert.equal(view.normalized.x, 0);
});

test('viewFromNormalized mirrors pointer coordinates into camera motion', () => {
  const v = viewFromNormalized({ x: 0.8, y: -0.5, z: 0.4 });
  assert.ok(v.camera.x > 0);
  assert.ok(v.camera.y < 0);
  assert.ok(v.camera.z < 0, 'positive depth should lean in');
  assert.ok(v.camera.yaw < 0, 'looking right is a negative camera yaw');
  assert.ok(v.camera.pitch < 0, 'looking down is a negative camera pitch');
  // Input clamping keeps the camera within hard limits.
  const far = viewFromNormalized({ x: 50, y: 50, z: 50 }, { ...DEFAULT_SETTINGS, sensitivity: 2 });
  assert.ok(Math.abs(far.camera.x) <= RIG.maxOffsetX);
  assert.ok(Math.abs(far.camera.z) <= RIG.maxOffsetZ);
});

test('smoothing is frame-rate independent and converges', () => {
  const a30 = smoothingAlpha(1 / 30, 0.7);
  const a60 = smoothingAlpha(1 / 60, 0.7);
  // Two 60 fps steps should be close to one 30 fps step.
  close(1 - (1 - a60) ** 2, a30, 0.02);
  assert.ok(a30 > 0 && a30 < 1);
  assert.ok(smoothingAlpha(1 / 30, 0.95) < smoothingAlpha(1 / 30, 0));

  let state = { ...ZERO_DELTA };
  const target = { x: -6, y: 3, z: 4, yaw: 0.2, pitch: -0.1, roll: 0.05 };
  for (let i = 0; i < 240; i += 1) state = smoothDelta(state, target, 1 / 60, 0.65);
  close(state.x, target.x, 0.02);
  close(state.yaw, target.yaw, 0.005);
  // It should never overshoot.
  const one = smoothDelta(ZERO_DELTA, target, 1 / 60, 0.65);
  assert.ok(one.x > target.x && one.x < 0);
});

test('sanitizeSettings clamps and defaults user settings', () => {
  assert.deepEqual(sanitizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(sanitizeSettings({ sensitivity: 99, smoothing: -3, look: 'nope' }), {
    sensitivity: 2.0,
    smoothing: 0,
    look: DEFAULT_SETTINGS.look,
  });
  const out = sanitizeSettings({ sensitivity: 1.234, smoothing: 0.555, look: 0.333 });
  assert.equal(out.sensitivity, 1.25);
  assert.equal(out.smoothing, 0.56);
  assert.equal(out.look, 0.33);
});

test('faceBox computes normalised bounds', () => {
  const box = faceBox([{ x: 0.2, y: 0.1 }, { x: 0.8, y: 0.9 }, { x: 0.5, y: 0.4 }]);
  assert.deepEqual(box, { minX: 0.2, minY: 0.1, maxX: 0.8, maxY: 0.9 });
  assert.equal(faceBox([]), null);
});
