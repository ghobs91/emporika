import { describe, it, expect } from 'vitest';
import { localAIPolicy, WEBLLM_MODEL_CACHE } from '@/lib/webllm/capability';
import type { DeviceSignals } from '@/lib/webllm/capability';

const desktop: DeviceSignals = {
  hasWebGPU: true,
  isIosLike: false,
  saveData: false,
  modelCached: false,
};

describe('local AI policy', () => {
  it('never offers the model without WebGPU', () => {
    const policy = localAIPolicy({ ...desktop, hasWebGPU: false });
    expect(policy.supported).toBe(false);
    expect(policy.autoWarm).toBe(false);
    expect(policy.offerDownload).toBe(false);
    expect(policy.reason).toBe('webgpu');
  });

  it('does not download on page load on a desktop browser with WebGPU', () => {
    const policy = localAIPolicy(desktop);
    expect(policy.supported).toBe(true);
    // The 934 MB download may only start from an explicit tap.
    expect(policy.autoWarm).toBe(false);
    expect(policy.offerDownload).toBe(true);
    expect(policy.reason).toBe('download-needed');
  });

  it('warms cached weights on load without offering a re-download', () => {
    const policy = localAIPolicy({ ...desktop, modelCached: true });
    expect(policy.autoWarm).toBe(true);
    expect(policy.offerDownload).toBe(false);
    expect(policy.reason).toBeNull();
  });

  it('allows iOS only as an explicit opt-in, even when weights are cached', () => {
    for (const modelCached of [false, true]) {
      const policy = localAIPolicy({ ...desktop, isIosLike: true, modelCached });
      expect(policy.supported).toBe(true);
      expect(policy.autoWarm).toBe(false);
      expect(policy.offerDownload).toBe(true);
      expect(policy.reason).toBe('download-needed');
    }
  });

  it('still blocks an iOS download under data saver when nothing is cached', () => {
    const policy = localAIPolicy({ ...desktop, isIosLike: true, saveData: true });
    expect(policy.supported).toBe(true);
    expect(policy.autoWarm).toBe(false);
    expect(policy.offerDownload).toBe(false);
    expect(policy.reason).toBe('data-saver');
  });

  it('respects data saver instead of spending 0.9 GB of metered data', () => {
    const policy = localAIPolicy({ ...desktop, saveData: true });
    expect(policy.supported).toBe(true);
    expect(policy.autoWarm).toBe(false);
    expect(policy.offerDownload).toBe(false);
    expect(policy.reason).toBe('data-saver');
  });

  it('treats a cached model as free even under data saver', () => {
    const policy = localAIPolicy({ ...desktop, saveData: true, modelCached: true });
    expect(policy.autoWarm).toBe(true);
    expect(policy.reason).toBeNull();
  });

  it('checks WebGPU before anything else, so a stub navigator.gpu cannot leak a download', () => {
    const policy = localAIPolicy({
      hasWebGPU: false,
      isIosLike: true,
      saveData: true,
      modelCached: true,
    });
    expect(policy.supported).toBe(false);
    expect(policy.autoWarm).toBe(false);
    expect(policy.reason).toBe('webgpu');
  });

  it('reads the same Cache Storage namespace the worker writes to', () => {
    expect(WEBLLM_MODEL_CACHE).toBe('webllm/model');
  });
});
