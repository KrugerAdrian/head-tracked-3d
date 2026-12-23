#!/usr/bin/env node
/**
 * Restore the vendored MediaPipe runtime + face model under public/.
 *
 *   npm run setup            # only fills in missing files
 *   npm run setup -- --force # overwrites existing files
 *
 * The WASM runtime is copied from the installed @mediapipe/tasks-vision package
 * so the app never depends on a third-party CDN at runtime. The model is fetched
 * once from Google's public MediaPipe model bucket.
 */
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WASM_DIR = join(ROOT, 'public', 'mediapipe', 'wasm');
const MODEL_DIR = join(ROOT, 'public', 'models');
const MODEL_PATH = join(MODEL_DIR, 'face_landmarker.task');
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const WASM_FILES = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'];
const SOURCE_WASM_DIR = join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const force = process.argv.includes('--force');

async function exists(path, minBytes = 1) {
  try {
    const info = await stat(path);
    return info.isFile() && info.size >= minBytes;
  } catch {
    return false;
  }
}

async function ensureWasm() {
  await mkdir(WASM_DIR, { recursive: true });
  for (const name of WASM_FILES) {
    const target = join(WASM_DIR, name);
    if (!force && (await exists(target, 10_000))) {
      console.log(`✓ wasm  ${name}`);
      continue;
    }
    const source = join(SOURCE_WASM_DIR, name);
    if (!(await exists(source, 10_000))) {
      throw new Error(
        `Missing ${source}. Run "npm install" first (it provides the MediaPipe WASM runtime).`,
      );
    }
    await copyFile(source, target);
    console.log(`+ wasm  ${name}`);
  }
}

async function ensureModel() {
  await mkdir(MODEL_DIR, { recursive: true });
  if (!force && (await exists(MODEL_PATH, 100_000))) {
    console.log('✓ model face_landmarker.task');
    return;
  }
  console.log('→ downloading face_landmarker.task (≈3.6 MB)…');
  const response = await fetch(MODEL_URL);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength < 100_000) throw new Error('Downloaded model looks truncated.');
  await writeFile(MODEL_PATH, bytes);
  console.log(`+ model face_landmarker.task (${(bytes.byteLength / 1e6).toFixed(1)} MB)`);
}

try {
  await ensureWasm();
  await ensureModel();
  console.log('MediaPipe assets are ready in public/.');
} catch (error) {
  console.error(`Setup failed: ${error.message}`);
  process.exitCode = 1;
}
