// ── Local AI capability policy ──────────────────────────────────────────
//
// Loading the on-device model is not free: the Qwen3 0.6B ONNX weights are
// ~570 MB in Cache Storage and then held in GPU memory. Doing that on page
// load is what Safari answered with "A problem repeatedly occurred" on an
// iPhone with the older large model, so the policy lives here as a pure
// function:
//
//   * page load may only warm weights that are ALREADY on disk on desktop,
//   * the download itself needs an explicit tap,
//   * iOS/iPadOS stays explicit-tap-only so we can test the smaller model
//     without ever starting a load automatically,
//   * a browser without WebGPU (or with save-data on) never downloads it.
//
// Keeping it pure means the matrix is unit-testable without WebGPU, a cache,
// or a browser.

import { DEFAULT_LOCAL_MODEL_ID } from './types';

/** Everything the policy needs, read from the device in `readDeviceSignals`. */
export interface DeviceSignals {
  /** `navigator.gpu` with a callable `requestAdapter` — WebLLM cannot run without it. */
  hasWebGPU: boolean;
  /** iOS/iPadOS (including iPadOS reporting a desktop UA). */
  isIosLike: boolean;
  /** `navigator.connection.saveData` — the shopper asked to save data. */
  saveData: boolean;
  /** Model shards already present in Cache Storage. */
  modelCached: boolean;
}

/** Why local AI is unavailable, or why it is not automatic. */
export type LocalAIReason =
  /** No WebGPU: the engine cannot start at all. */
  | 'webgpu'
  /** Known not to fit in this browser's memory budget. */
  | 'memory'
  /** Data saver is on: an ~570 MB download is not offered. */
  | 'data-saver'
  /** Downloadable, but only after the shopper asks for it. */
  | 'download-needed';

export interface LocalAIPolicy extends DeviceSignals {
  /** The engine can run on this device. */
  supported: boolean;
  /** Warming on page load costs no network because the weights are on disk. */
  autoWarm: boolean;
  /** The UI should offer the download as an explicit action. */
  offerDownload: boolean;
  reason: LocalAIReason | null;
}

/**
 * Decide what may happen without asking the shopper.
 *
 * Order matters: a browser that cannot hold the model is refused before the
 * cache is even consulted (weights cached under a different build must not be
 * warmed into a tab that will be killed), then cached weights make the rest
 * moot, then data saver decides whether the download can be offered.
 */
export function localAIPolicy(signals: DeviceSignals): LocalAIPolicy {
  if (signals.hasWebGPU === false) {
    return { ...signals, supported: false, autoWarm: false, offerDownload: false, reason: 'webgpu' };
  }

  if (signals.isIosLike) {
    // iOS/iPadOS is opt-in only: expose the download button so Qwen3 0.6B can
    // be tested on a real phone, but never warm weights automatically (even
    // when cached), because Safari's web-process memory limits are tighter.
    if (signals.saveData && !signals.modelCached) {
      return { ...signals, supported: true, autoWarm: false, offerDownload: false, reason: 'data-saver' };
    }
    return { ...signals, supported: true, autoWarm: false, offerDownload: true, reason: 'download-needed' };
  }

  if (signals.modelCached) {
    return { ...signals, supported: true, autoWarm: true, offerDownload: false, reason: null };
  }

  if (signals.saveData) {
    return { ...signals, supported: true, autoWarm: false, offerDownload: false, reason: 'data-saver' };
  }

  return { ...signals, supported: true, autoWarm: false, offerDownload: true, reason: 'download-needed' };
}

/** Cache Storage name Transformers.js uses for downloaded model files. */
export const TRANSFORMERS_MODEL_CACHE = 'transformers-cache';
/** Legacy WebLLM cache name retained for older tests/callers. */
export const WEBLLM_MODEL_CACHE = 'webllm/model';

/** True when the local model weights are already on disk (no network needed). */
export async function isModelCached(modelId: string = DEFAULT_LOCAL_MODEL_ID): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const modelSlug = modelId.split('/').pop() ?? modelId;

    // WebLLM/MLC stores compiled model artifacts in its own scope.
    if (await caches.has(WEBLLM_MODEL_CACHE)) {
      const mlcCache = await caches.open(WEBLLM_MODEL_CACHE);
      const mlcKeys = await mlcCache.keys();
      const hasMlcModel = mlcKeys.some((request) => {
        const url = request.url;
        return (
          /params_shard_.*\.bin(?:[?#]|$)/i.test(url) &&
          (url.includes(modelId) || url.includes(modelSlug))
        );
      });
      if (hasMlcModel) return true;
    }

    // Legacy Transformers.js/ONNX cache used by the Qwen fallback.
    if (!(await caches.has(TRANSFORMERS_MODEL_CACHE))) return false;
    const cache = await caches.open(TRANSFORMERS_MODEL_CACHE);
    const keys = await cache.keys();
    return keys.some((request) => {
      const url = request.url;
      return (
        /(?:^|[/?&])[^/]*\.onnx(?:[?#]|$)/i.test(url) &&
        (url.includes(modelId) || url.includes(modelSlug))
      );
    });
  } catch {
    return false;
  }
}

/** Read the device signals this policy needs. Browser-only. */
export async function readDeviceSignals(modelId: string = DEFAULT_LOCAL_MODEL_ID): Promise<DeviceSignals> {
  const nav = typeof navigator === 'undefined' ? null : (navigator as Navigator & {
    gpu?: { requestAdapter?: unknown };
    connection?: { saveData?: boolean };
  });

  const hasWebGPU = Boolean(nav && nav.gpu && typeof nav.gpu.requestAdapter === 'function');
  const isIosLike = Boolean(
    nav &&
      (/iPad|iPhone|iPod/.test(nav.userAgent) ||
        (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1))
  );
  const saveData = nav?.connection?.saveData === true;

  return { hasWebGPU, isIosLike, saveData, modelCached: await isModelCached(modelId) };
}
