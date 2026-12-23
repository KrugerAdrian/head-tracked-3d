# head-tracking

Reusable, on-device webcam head-tracking for browser 3D apps.

This is the head-tracking core extracted from [Parallax](https://github.com/KrugerAdrian/head-tracked-3d): it uses **MediaPipe Face Landmarker** to read a face pose from the webcam and maps it into camera offsets you can apply to a Three.js (or any 3D) scene for a head-coupled / parallax perspective.

## What's included

- `src/headTracker.js` — `HeadTracker` wrapper around MediaPipe Face Landmarker (video mode, 1 face, facial transformation matrices). Requests the webcam, runs detection per frame, and exposes the latest pose/landmarks. Tries GPU delegate first, falls back to CPU. Supports `?delegate=cpu`.
- `src/pose.js` — pure, dependency-free pose math: matrix → metric head pose, calibration averaging, dead-zone + `tanh` compression, delta-to-view mapping, smoothing, and settings sanitisation.
- `src/overlay.js` — optional canvas overlay that draws the mirrored face mesh/contours and a view-offset pad.
- `scripts/setup-assets.mjs` — restores the vendored MediaPipe WASM runtime and downloads the face landmarker model into `public/`.
- `tests/pose.test.js` — unit tests for the pose math (`node --test`).

## Install

```bash
npm install
npm run setup   # copies WASM from node_modules and downloads the face landmarker model into public/
```

`npm run setup` restores the local runtime/model files (they are gitignored because they are large binaries):

`@mediapipe/tasks-vision` is the only runtime dependency.

## Usage

Serve the `public/` assets from your app root (the tracker loads them from `document.baseURI`):

- `mediapipe/wasm/vision_wasm_internal.{js,wasm}`
- `models/face_landmarker.task`

```js
import { HeadTracker, averagePoses, poseDelta, mapDeltaToView, smoothDelta, ZERO_DELTA } from './src/index.js';

const tracker = new HeadTracker();
await tracker.init();          // loads WASM + model
await tracker.startCamera(videoElement); // prompts for webcam (secure context required)

let baseline = null;
let smoothed = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0 };

function frame(dt) {
  const result = tracker.detect(); // only runs on a new video frame
  if (result?.pose) {
    if (!baseline) baseline = result.pose; // or average a few frames to calibrate
    const delta = poseDelta(result.pose, baseline);
    const target = mapDeltaToView(delta, { sensitivity: 1, smoothing: 0.65, look: 0.45 });
    smoothed = smoothDelta(smoothed, target, dt, 0.65);
    // apply smoothed.x/y/z/yaw/pitch/roll to your camera
  }
  requestAnimationFrame(frame);
}
```

## Notes

- **Secure context required** for camera access (`localhost` / HTTPS).
- **On-device only**: frames are processed locally by MediaPipe WASM; nothing is uploaded.
- `?delegate=cpu` in the URL forces the CPU delegate (useful when a GPU driver misbehaves).
- The mapping assumes a webcam-style view (subject's right is image-left); `pose.js` normalises this into subject/viewer space. Tune travel with `RIG` / `DEFAULT_SETTINGS` in `src/pose.js`.
- `pose.js` is pure and unit-tested; `headTracker.js` and `overlay.js` are browser-only (DOM/canvas/WebGL).

## Test

```bash
npm test
```

## License

ISC
