// Local speech-to-text: Parakeet TDT v3 through transcribe.cpp.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TranscribeModel } from 'transcribe-cpp';

const FILE = 'parakeet-tdt-0.6b-v3-Q8_0.gguf';
const IDLE_UNLOAD_MS = 10 * 60 * 1000;

export function findModel() {
  const candidates = [
    process.env.KASPR_MODEL,
    path.join(os.homedir(), '.kaspr', 'models', FILE),
    process.env.APPDATA && path.join(process.env.APPDATA, 'orca', 'speech-models', 'parakeet-tdt-0.6b-v3-int8', FILE),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) ?? null;
}

let loading = null;
let queue = Promise.resolve();
let idleTimer = null;

async function load() {
  const file = findModel();
  if (!file) {
    throw new Error(`Speech model not found. Put ${FILE} (huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf) in ~/.kaspr/models/`);
  }
  let model;
  try {
    // "auto" was seen to pick the CPU on a machine with a working GPU, so ask for it.
    model = await TranscribeModel.load(file, { backend: 'vulkan' });
  } catch {
    model = await TranscribeModel.load(file, { backend: 'cpu' });
  }
  // The first GPU run compiles shaders; pay that now instead of after the user stops.
  await model.transcribe(new Float32Array(16000), { timestamps: 'token' });
  return model;
}

export function warmUp() {
  clearTimeout(idleTimer);
  loading ??= load().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

/** @param {Float32Array} pcm 16 kHz mono */
export function transcribe(pcm) {
  const run = queue.then(async () => {
    const model = await warmUp();
    try {
      return await model.transcribe(pcm, { timestamps: 'token' });
    } finally {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        loading = null;
        model.dispose();
      }, IDLE_UNLOAD_MS);
      idleTimer.unref();
    }
  });
  queue = run.catch(() => {});
  return run;
}
