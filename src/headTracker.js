import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { extractHeadPose } from '../pose.js';

const WASM_PATH = () => new URL('mediapipe/wasm', document.baseURI).href.replace(/\/$/, '');
const MODEL_PATH = () => new URL('models/face_landmarker.task', document.baseURI).href;

function cameraError(error) {
  const name = error?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      code: 'permission',
      message: 'Camera access was blocked.',
      detail: 'Allow the camera in your browser’s address bar (or System Settings → Privacy & Security → Camera), then try again.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: 'not-found',
      message: 'No webcam was found.',
      detail: 'Connect a camera, close any app that might be using it, then try again.',
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      code: 'busy',
      message: 'The camera is busy.',
      detail: 'Another app is using it. Close that app (video calls, photo apps) and try again.',
    };
  }
  if (name === 'SecurityError') {
    return {
      code: 'insecure',
      message: 'Camera access needs a secure page.',
      detail: 'Open the app on localhost or over HTTPS. Browsers block webcams on plain HTTP network addresses.',
    };
  }
  return {
    code: 'camera',
    message: 'Could not start the camera.',
    detail: error?.message ? String(error.message) : 'Check your browser permissions and try again.',
  };
}

function modelError(error) {
  return {
    code: 'model',
    message: 'The face tracker could not load.',
    detail:
      'The MediaPipe model or WASM runtime is missing. Run “npm run setup” to restore the local assets, then reload. ' +
      (error?.message ? `(${error.message})` : ''),
  };
}

/**
 * Thin, testable wrapper around MediaPipe FaceLandmarker + getUserMedia.
 * The model is loaded *before* the camera starts so the first frames can be
 * used for a clean neutral calibration.
 */
export class HeadTracker {
  constructor(video, { onStatus = () => {} } = {}) {
    this.video = video;
    this.onStatus = onStatus;
    this.landmarker = null;
    this.stream = null;
    this.lastVideoTime = -1;
    this.lastTimestamp = 0;
    this.started = false;
    this.delegate = null;
    this.faceLostSince = null;
    this._starting = null;
  }

  setStatus(status, detail = '') {
    this.onStatus?.({ status, detail });
  }

  async init() {
    if (this._starting) return this._starting;
    this._starting = (async () => {
      this.setStatus('loading-model', 'Loading the face model…');
      let wasm;
      try {
        wasm = await FilesetResolver.forVisionTasks(WASM_PATH());
      } catch (error) {
        throw Object.assign(new Error(modelError(error).message), modelError(error));
      }

      const options = {
        baseOptions: {
          modelAssetPath: MODEL_PATH(),
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numFaces: 1,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: true,
      };

      // ?delegate=cpu forces the CPU backend (useful on machines with quirky
      // GPU drivers or for headless browsers without hardware acceleration).
      const requested = new URLSearchParams(window.location.search).get('delegate')?.toLowerCase();
      if (requested === 'cpu') {
        try {
          this.landmarker = await FaceLandmarker.createFromOptions(wasm, {
            ...options,
            baseOptions: { ...options.baseOptions, delegate: 'CPU' },
          });
          this.delegate = 'CPU';
        } catch (cpuError) {
          throw Object.assign(new Error(modelError(cpuError).message), modelError(cpuError));
        }
        this.setStatus('model-ready', 'Face model ready');
        return;
      }

      try {
        this.landmarker = await FaceLandmarker.createFromOptions(wasm, options);
        this.delegate = 'GPU';
      } catch (gpuError) {
        // Some machines / headless browsers expose WebGL but not the GPU delegate.
        try {
          this.landmarker = await FaceLandmarker.createFromOptions(wasm, {
            ...options,
            baseOptions: { ...options.baseOptions, delegate: 'CPU' },
          });
          this.delegate = 'CPU';
        } catch (cpuError) {
          throw Object.assign(new Error(modelError(cpuError).message), modelError(cpuError));
        }
      }
      this.setStatus('model-ready', 'Face model ready');
    })();
    return this._starting;
  }

  async startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      const err = cameraError(Object.assign(new Error('unsupported'), { name: 'SecurityError' }));
      throw Object.assign(new Error(err.message), err);
    }

    this.setStatus('requesting-camera', 'Waiting for camera permission…');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, max: 30 },
        },
      });
    } catch (error) {
      const mapped = cameraError(error);
      throw Object.assign(new Error(mapped.message), mapped);
    }

    this.stream = stream;
    this.video.srcObject = stream;
    this.video.muted = true;
    this.video.playsInline = true;

    if (this.video.readyState < 1) {
      await new Promise((resolve, reject) => {
        const done = () => {
          cleanup();
          resolve();
        };
        const fail = () => {
          cleanup();
          reject(new Error('The camera did not provide a video signal.'));
        };
        const cleanup = () => {
          this.video.removeEventListener('loadedmetadata', done);
          this.video.removeEventListener('error', fail);
        };
        this.video.addEventListener('loadedmetadata', done, { once: true });
        this.video.addEventListener('error', fail, { once: true });
        setTimeout(done, 4000);
      });
    }

    try {
      await this.video.play();
    } catch (error) {
      throw Object.assign(new Error('The camera stream could not start playing.'), cameraError(error));
    }

    this.started = true;
    this.lastVideoTime = -1;
    this.setStatus('ready', 'Camera ready');
  }

  /** Process the newest available video frame. Returns null when there is no new frame. */
  detect(now = performance.now()) {
    const video = this.video;
    if (!this.started || !this.landmarker) return null;
    if (video.readyState < 2 || video.videoWidth === 0) return null;
    if (video.currentTime === this.lastVideoTime) return null;
    this.lastVideoTime = video.currentTime;

    const timestamp = Math.max(now, this.lastTimestamp + 0.01);
    this.lastTimestamp = timestamp;
    let result;
    try {
      result = this.landmarker.detectForVideo(video, timestamp);
    } catch (error) {
      this.setStatus('tracking-error', 'Tracking hit a snag');
      return { error };
    }

    const landmarks = result.faceLandmarks?.[0] ?? null;
    const matrix = result.facialTransformationMatrixes?.[0]?.data ?? null;
    const pose = extractHeadPose(matrix);
    if (landmarks && pose) this.faceLostSince = null;
    else if (!this.faceLostSince) this.faceLostSince = now;

    return {
      pose,
      landmarks,
      matrix,
      faceLostFor: this.faceLostSince ? now - this.faceLostSince : 0,
      delegate: this.delegate,
    };
  }

  stop() {
    this.started = false;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.video) this.video.srcObject = null;
    this.landmarker?.close?.();
    this.landmarker = null;
  }
}
