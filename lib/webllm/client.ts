// ── WebLLM client adapter ──────────────────────────────────────────────
//
// This is the browser-side entry point for WebLLM functionality. It picks the
// real adapter when the browser has WebGPU and the mock adapter otherwise, so
// everything degrades to the deterministic planner.
//
// The local model is a fine-tuned FunctionGemma-270M-it shopping planner
// (q4f16_1 MLC/WebLLM, ~145 MB), so loading it is gated by `localAIPolicy`
// (see ./capability.ts): page load only warms weights that are already cached,
// and the download needs an explicit user action. Its only runtime job is
// natural language -> validated `plan_shopping_search` call.

import type { WebLLMAdapter, WebLLMStatus, WebLLMModelConfig } from './types';
import type { SearchPlan, LocalPlannerInput, ResultExplanationInput, SearchExplanation } from '@/search/types';
import { MockWebLLMAdapter } from './mock-adapter';
import { RealWebLLMAdapter } from './real-adapter';
import { getDefaultModelConfig } from './types';
import { createFallbackPlan } from '@/search/planner';
import { localAIPolicy, readDeviceSignals } from './capability';
import type { LocalAIPolicy } from './capability';
import {
  parseFunctionGemmaOutput,
  type FunctionGemmaToolCall,
} from './functiongemma';
import { groundSearchArgs } from './query-grounding';
import { parseShoppingSearchPlan } from '@/lib/queryPlanner/parser';

export interface LocalQueryParse {
  query: string;
  call: FunctionGemmaToolCall;
  raw: string;
  elapsedMs: number;
}

const PARSE_TIMEOUT_MS = 30000;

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
  /** Last valid parse, keyed by exact query, so URL sync + search share one inference. */
  private lastParse: { query: string; result: LocalQueryParse } | null = null;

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
   * must never start the model download.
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
   * Parse a shopper query into a validated tool call on the
   * local model. Returns null whenever the model is not ready/WebGPU is
   * unavailable or output fails schema validation — callers then use the
   * existing server-side search path unchanged.
   */
  async parseQuery(
    query: string,
    signal?: AbortSignal
  ): Promise<LocalQueryParse | null> {
    if (!this.modelConfig.enabled || !this.initialized || this.initError) {
      return null;
    }
    const trimmed = query.trim();
    if (!trimmed) return null;
    if (this.lastParse?.query === trimmed) return this.lastParse.result;

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), PARSE_TIMEOUT_MS);

    try {
      const response = await this.adapter.parseQuery(trimmed, controller.signal);
      let parsedCall = parseFunctionGemmaOutput(response.text);
      if (!parsedCall) {
        const plan = parseShoppingSearchPlan(response.text);
        if (plan) parsedCall = { tool: 'plan_shopping_search', arguments: plan };
      }
      if (!parsedCall) return null;
      const withSort: FunctionGemmaToolCall =
        parsedCall.tool === 'search_products' &&
        !parsedCall.arguments.sort &&
        /\b(?:cheapest|lowest\s+price|lowest|best\s+price)\b/i.test(trimmed)
          ? {
              ...parsedCall,
              arguments: { ...parsedCall.arguments, sort: 'price_low_to_high' },
            }
          : parsedCall;
      const call: FunctionGemmaToolCall =
        withSort.tool === 'search_products'
          ? {
              ...withSort,
              arguments: groundSearchArgs(withSort.arguments, trimmed),
            }
          : withSort;
      const result: LocalQueryParse = {
        query: trimmed,
        call,
        raw: response.text,
        elapsedMs: response.elapsedMs,
      };
      this.lastParse = { query: trimmed, result };
      return result;
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) {
        console.warn(
          'Local query parse failed:',
          error instanceof Error ? error.message : String(error)
        );
      }
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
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
