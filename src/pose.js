/**
 * Pure head-pose maths. Nothing in here touches the DOM, the webcam or Three.js,
 * which keeps the tracking → viewpoint translation easy to unit test.
 *
 * Coordinate conventions
 * ──────────────────────
 * MediaPipe returns a column-major 4×4 facial transformation matrix in camera
 * space (centimetres): +x image-right, +y image-up, −z into the screen.
 * A raw webcam image is *not* mirrored, so the subject's right is image-left.
 *
 * We expose pose in "subject space":
 *   x, y, z  – centimetres from the camera origin (z negative = in front)
 *   yaw      – radians, positive when the subject turns to their left
 *   pitch    – radians, positive when the subject looks up
 *   roll     – radians, positive when the head tilts toward their right
 *
 * The mapped view is in "viewer space" so positive x / y mean the point of view
 * moves to the viewer's right / up, and positive z means leaning in closer.
 */

export const DEFAULT_SETTINGS = Object.freeze({
  /** Overall multiplier for head translation. */
  sensitivity: 1.0,
  /** 0 = raw and jittery, 0.95 = very floaty. Exponential smoothing strength. */
  smoothing: 0.65,
  /** How much head rotation turns the virtual camera (0–1.2). */
  look: 0.45,
});

export const RIG = Object.freeze({
  basePosition: Object.freeze([0, 0, 8]),
  /** World units of camera travel at 100 % normalised head movement, 1× sensitivity. */
  spanX: 2.0,
  spanY: 1.25,
  spanZ: 1.6,
  /** Centimetre range that maps (via tanh) to ~76 % of the span. */
  halfRangeX: 10,
  halfRangeY: 8,
  halfRangeZ: 9,
  /** Hard limits so even 2× sensitivity keeps the camera clear of the set. */
  maxOffsetX: 3.2,
  maxOffsetY: 2.0,
  maxOffsetZ: 2.3,
  /** Ignore micro-movements (centimetres) so the view rests when you sit still. */
  deadzone: 0.5,
  maxYaw: 0.7,
  maxPitch: 0.5,
  lookYaw: 1.15,
  lookPitch: 1.0,
  lookRoll: 0.45,
});

export const SETTING_LIMITS = Object.freeze({
  sensitivity: Object.freeze({ min: 0.4, max: 2.0, step: 0.05 }),
  smoothing: Object.freeze({ min: 0, max: 0.95, step: 0.01 }),
  look: Object.freeze({ min: 0, max: 1.2, step: 0.01 }),
});

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Wrap an angle difference in radians to [−π, π]. */
export function wrapAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Parse a MediaPipe facial transformation matrix into a head pose.
 * @param {ArrayLike<number> | null | undefined} data Column-major 4×4 matrix.
 * @returns {{x:number,y:number,z:number,yaw:number,pitch:number,roll:number}|null}
 */
export function extractHeadPose(data) {
  if (!data || typeof data.length !== 'number' || data.length < 16) return null;
  const m = Array.from({ length: 16 }, (_, i) => Number(data[i]));
  if (!m.every(Number.isFinite)) return null;

  const r02 = m[8];
  const r12 = m[9];
  const r22 = m[10];
  const r10 = m[1];
  const r11 = m[5];

  // R = Ry(yaw) · Rx(−pitch) · Rz(roll) for the canonical face model.
  const yaw = Math.atan2(r02, r22);
  const pitch = Math.asin(clamp(r12, -1, 1));
  const roll = Math.atan2(r10, r11);

  const pose = { x: m[12], y: m[13], z: m[14], yaw, pitch, roll };
  // Reject garbage matrices (all-zero, absurd depths, exploded rotations).
  if (Math.abs(pose.z) < 2 || Math.abs(pose.z) > 2000) return null;

  return pose;
}

/** Average several pose samples component-wise (angles wrapped around the first sample). */
export function averagePoses(samples) {
  if (!samples || samples.length === 0) return null;
  const ref = samples[0];
  const sum = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0 };
  for (const p of samples) {
    sum.x += p.x;
    sum.y += p.y;
    sum.z += p.z;
    sum.yaw += ref.yaw + wrapAngle(p.yaw - ref.yaw);
    sum.pitch += ref.pitch + wrapAngle(p.pitch - ref.pitch);
    sum.roll += ref.roll + wrapAngle(p.roll - ref.roll);
  }
  const n = samples.length;
  return {
    x: sum.x / n,
    y: sum.y / n,
    z: sum.z / n,
    yaw: sum.yaw / n,
    pitch: sum.pitch / n,
    roll: sum.roll / n,
  };
}

/** Subtract the neutral calibration pose, wrapping angles. */
export function poseDelta(pose, baseline) {
  return {
    x: pose.x - baseline.x,
    y: pose.y - baseline.y,
    z: pose.z - baseline.z,
    yaw: wrapAngle(pose.yaw - baseline.yaw),
    pitch: wrapAngle(pose.pitch - baseline.pitch),
    roll: wrapAngle(pose.roll - baseline.roll),
  };
}

export const ZERO_DELTA = Object.freeze({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0 });

/**
 * Soft dead-zone + tanh compression. Returns a value in (−1, 1) preserving sign.
 * Linear near zero (after the dead-zone) and saturating for big movements.
 */
export function softUnit(delta, halfRange, deadzone = RIG.deadzone) {
  const magnitude = Math.abs(delta);
  if (magnitude <= deadzone) return 0;
  return Math.sign(delta) * Math.tanh((magnitude - deadzone) / halfRange);
}

/**
 * Translate a head movement (delta from neutral) into a Three.js camera offset
 * and orientation, plus normalised viewer-space coordinates for the HUD.
 */
export function mapDeltaToView(delta, settings = {}) {
  const sensitivity = clamp(
    Number.isFinite(settings.sensitivity) ? settings.sensitivity : DEFAULT_SETTINGS.sensitivity,
    SETTING_LIMITS.sensitivity.min,
    SETTING_LIMITS.sensitivity.max,
  );
  const look = clamp(
    Number.isFinite(settings.look) ? settings.look : DEFAULT_SETTINGS.look,
    SETTING_LIMITS.look.min,
    SETTING_LIMITS.look.max,
  );
  const d = delta || ZERO_DELTA;

  // Raw image x is mirrored relative to the subject, hence the minus sign.
  // The explicit zero checks avoid JavaScript's signed −0 in the HUD.
  const neg = (v) => (v === 0 ? 0 : -v);
  const ux = softUnit(d.x, RIG.halfRangeX);
  const ny = softUnit(d.y, RIG.halfRangeY);
  const nz = softUnit(d.z, RIG.halfRangeZ);
  const nx = neg(ux);

  return {
    camera: {
      x: clamp(nx * RIG.spanX * sensitivity, -RIG.maxOffsetX, RIG.maxOffsetX),
      y: clamp(ny * RIG.spanY * sensitivity, -RIG.maxOffsetY, RIG.maxOffsetY),
      z: clamp(neg(nz) * RIG.spanZ * sensitivity, -RIG.maxOffsetZ, RIG.maxOffsetZ),
      // Subject turns left → nose points image-right → positive yaw → camera turns left (+Y rotation).
      yaw: clamp(d.yaw, -RIG.maxYaw, RIG.maxYaw) * look * RIG.lookYaw,
      pitch: clamp(d.pitch, -RIG.maxPitch, RIG.maxPitch) * look * RIG.lookPitch,
      // Subject tilts right → camera rolls clockwise (negative Z rotation).
      roll: -clamp(d.roll, -RIG.maxPitch, RIG.maxPitch) * look * RIG.lookRoll,
    },
    normalized: { x: nx, y: ny, z: nz },
  };
}

/** Build a view directly from normalised viewer-space coordinates (pointer demo, preview). */
export function viewFromNormalized(point, settings = {}, time = 0) {
  const sensitivity = clamp(
    Number.isFinite(settings.sensitivity) ? settings.sensitivity : DEFAULT_SETTINGS.sensitivity,
    SETTING_LIMITS.sensitivity.min,
    SETTING_LIMITS.sensitivity.max,
  );
  const look = clamp(
    Number.isFinite(settings.look) ? settings.look : DEFAULT_SETTINGS.look,
    SETTING_LIMITS.look.min,
    SETTING_LIMITS.look.max,
  );
  const x = clamp(point.x, -1.15, 1.15) || 0;
  const y = clamp(point.y, -1.15, 1.15) || 0;
  const z = clamp(point.z ?? 0, -1.15, 1.15) || 0;

  return {
    camera: {
      x: clamp(x * RIG.spanX * sensitivity, -RIG.maxOffsetX, RIG.maxOffsetX),
      y: clamp(y * RIG.spanY * sensitivity, -RIG.maxOffsetY, RIG.maxOffsetY),
      z: clamp(-z * RIG.spanZ * sensitivity, -RIG.maxOffsetZ, RIG.maxOffsetZ) || 0,
      yaw: -x * RIG.maxYaw * look * RIG.lookYaw,
      pitch: y * RIG.maxPitch * look * RIG.lookPitch,
      roll: 0,
    },
    normalized: { x, y, z },
  };
}

/** Time constant (seconds) for the exponential smoother at a given smoothing setting. */
export function smoothingTimeConstant(smoothing) {
  const s = clamp(Number.isFinite(smoothing) ? smoothing : DEFAULT_SETTINGS.smoothing, 0, 1);
  return 0.012 + Math.pow(s, 1.35) * 0.24;
}

/** Frame-rate independent smoothing factor for a time step (seconds). */
export function smoothingAlpha(dt, smoothing) {
  const tau = smoothingTimeConstant(smoothing);
  return 1 - Math.exp(-Math.max(0, dt) / tau);
}

/** Exponentially smooth a pose delta toward a target. */
export function smoothDelta(current, target, dt, smoothing) {
  const a = smoothingAlpha(dt, smoothing);
  const cur = current || ZERO_DELTA;
  return {
    x: cur.x + (target.x - cur.x) * a,
    y: cur.y + (target.y - cur.y) * a,
    z: cur.z + (target.z - cur.z) * a,
    yaw: cur.yaw + wrapAngle(target.yaw - cur.yaw) * a,
    pitch: cur.pitch + (target.pitch - cur.pitch) * a,
    roll: cur.roll + (target.roll - cur.roll) * a,
  };
}

/** Clamp + merge user settings from storage into safe values. */
export function sanitizeSettings(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const pick = (key) => {
    const lim = SETTING_LIMITS[key];
    const value = Number(raw[key]);
    return Number.isFinite(value) ? clamp(value, lim.min, lim.max) : DEFAULT_SETTINGS[key];
  };
  // Round to the slider step (toFixed avoids binary artefacts like 0.7000000000000001).
  const roundTo = (value, step) => Number((Math.round(value / step) * step).toFixed(4));
  return {
    sensitivity: roundTo(pick('sensitivity'), SETTING_LIMITS.sensitivity.step),
    smoothing: roundTo(pick('smoothing'), 0.01),
    look: roundTo(pick('look'), 0.01),
  };
}

/** Piecewise turn 2D face bounding box (normalised video coords) for HUD display. */
export function faceBox(landmarks) {
  if (!landmarks || landmarks.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of landmarks) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

const pad2 = (v) => (v < 0 ? '−' : '+') + Math.abs(v).toFixed(1).padStart(4, '0');
/** Format raw translation for the HUD, e.g. "−03.2". */
export const formatCm = (v) => `${pad2(v)} cm`;
