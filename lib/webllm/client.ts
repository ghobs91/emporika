// ── WebLLM client adapter ──────────────────────────────────────────────
//
// This is the browser-side entry point for WebLLM functionality. It picks the
// real adapter when the browser has WebGPU and the mock adapter otherwise, so
// everything degrades to the deterministic planner.
//
// The model is ~0.9 GB on disk (measured), so loading it is gated by
// `localAIPolicy` (see ./capability.ts): page load only warms weights that are
// already cached, and the download needs an explicit user action.

import type { WebLLMAdapter, WebLLMStatus, WebLLMModelConfig } from './types';
import type { SearchPlan, LocalPlannerInput, ResultExplanationInput, SearchExplanation } from '@/search/types';
import { MockWebLLMAdapter } from './mock-adapter';
import { RealWebLLMAdapter } from './real-adapter';
import { getDefaultModelConfig } from './types';
import { createFallbackPlan } from '@/search/planner';
import { localAIPolicy, readDeviceSignals } from './capability';
import type { LocalAIPolicy } from './capability';

/**
 * WebLLM client — singleton that wraps whichever adapter is active.
 * Use `getWebLLMClient()` to access.
 */
class WebLLMClient {
  private adapter: WebLLMAdapter;
  private modelConfig: WebLLMModelConfig;
  private initialized = false;
  private initError: string | null = null;
  /** Why the model was not loaded, when it was a policy decision rather than a failure. */
  private unavailableReason: string | null = null;

  constructor() {
    this.modelConfig = getDefaultModelConfig();
    // Auto-detect: use real adapter if WebGPU is supported
    if (this.modelConfig.enabled && RealWebLLMAdapter.isSupported()) {
      this.adapter = new RealWebLLMAdapter();
    } else {
      this.adapter = new MockWebLLMAdapter();
    }
  }


  get config(): WebLLMModelConfig {
    return this.modelConfig;
  }

  /** Check if WebLLM is enabled and potentially available. */
  isEnabled(): boolean {
    return this.modelConfig.enabled;
  }

  /** Reason the model is not loaded, when the block was a policy decision. */
  get blockedReason(): string | null {
    return this.unavailableReason;
  }

  /** Get current status from the adapter. */
  async getStatus(): Promise<WebLLMStatus> {
    if (!this.modelConfig.enabled) {
      return {
        available: false,
        supported: false,
        state: 'error',
        error: 'WebLLM is disabled',
      };
    }

    if (this.initError) {
      return {
        available: false,
        supported: false,
        state: 'error',
        error: this.initError,
      };
    }

    try {
      return await this.adapter.status();
    } catch {
      return {
        available: false,
        supported: false,
        state: 'error',
        error: 'Could not check WebLLM status',
      };
    }
  }

  /**
   * What this device may do with the on-device model right now.
   * Never downloads: it only inspects WebGPU support and Cache Storage.
   */
  async getCapabilities(): Promise<LocalAIPolicy> {
    return localAIPolicy(await readDeviceSignals());
  }

  /**
   * Initialize the model. Requires either cached weights or `allowDownload`,
   * which only the explicit "enable on-device AI" action passes — page load
   * must never start a 0.9 GB download (it is what crashed Safari on iOS).
   */
  async initialize(
    onProgress?: (progress: number, text: string) => void,
    options?: { allowDownload?: boolean }
  ): Promise<void> {
    if (this.initialized) return;
    if (!this.modelConfig.enabled) return;
    // A failed load already cost the shopper a download; do not silently
    // repeat it on the next render.
    if (this.initError) return;

    const capability = await this.getCapabilities();
    if (!capability.supported) {
      // Unsupported, not broken: keep it quiet and keep the fast path.
      this.unavailableReason = capability.reason;
      return;
    }
    if (!capability.modelCached && !options?.allowDownload) {
      this.unavailableReason = 'download-needed';
      return;
    }

    try {
      await this.adapter.initialize({
        preferredModel: this.modelConfig.defaultModel,
        onProgress,
      });
      this.initialized = true;
      this.unavailableReason = null;
    } catch (error) {
      this.initError = error instanceof Error ? error.message : 'Unknown error';
      // Don't throw — the app continues with fallback planning
      console.warn('WebLLM initialization failed:', this.initError);
    }
  }

  /**
   * Generate a SearchPlan from a natural-language query.
   * Falls back to deterministic planning if WebLLM is unavailable or fails.
   */
  async createSearchPlan(
    input: LocalPlannerInput
  ): Promise<{ source: 'webllm' | 'fallback'; plan: SearchPlan }> {
    // Try WebLLM first
    if (this.modelConfig.enabled && this.initialized && !this.initError) {
      try {
        const result = await this.adapter.createSearchPlan(input);
        return { source: 'webllm', plan: result.plan };
      } catch {
        // Fall through to fallback
      }
    }

    // Deterministic fallback
    const plan = createFallbackPlan(
      input.query,
      input.availableProviders,
      input.preferences
    );
    return { source: 'fallback', plan };
  }

  /**
   * Generate a natural-language explanation of results.
   * Falls back to null if WebLLM is unavailable.
   */
  async explainResults(
    input: ResultExplanationInput
  ): Promise<{ source: 'webllm' | 'fallback'; explanation: SearchExplanation } | null> {
    if (this.modelConfig.enabled && this.initialized && !this.initError) {
      try {
        const result = await this.adapter.explainResults(input);
        return { source: 'webllm', explanation: result.explanation };
      } catch {
        return null;
      }
    }

    return null;
  }
}

/** Global singleton. */
let clientInstance: WebLLMClient | null = null;

export function getWebLLMClient(): WebLLMClient {
  if (!clientInstance) {
    clientInstance = new WebLLMClient();
  }
  return clientInstance;
}

// Re-export for convenience
export { createFallbackPlan } from '@/search/planner';
