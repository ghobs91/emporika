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
import { applyExplicitSortCue, parseShoppingSearchPlan } from '@/lib/queryPlanner/parser';
import { errorDetail, localAIError, type LocalAIError } from './status';

export interface LocalQueryParse {
  query: string;
  call: FunctionGemmaToolCall;
  raw: string;
  elapsedMs: number;
}

export type LocalParseOutcome =
  | { ok: true; parse: LocalQueryParse }
  | { ok: false; error: LocalAIError };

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
  /** Shared in-flight load, so search can wait for a warm-up already underway. */
  private initPromise: Promise<void> | null = null;
  private progressListeners = new Set<(progress: number, text: string) => void>();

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

  /** True while the model is loading (cached warm-up or an explicit download). */
  isInitializing(): boolean {
    return this.initPromise !== null;
  }

  /** Wait for an initialization already in progress without starting another. */
  async waitForInitialization(): Promise<void> {
    if (this.initPromise) await this.initPromise;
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

    if (this.initPromise) {
      if (onProgress) this.progressListeners.add(onProgress);
      try {
        await this.initPromise;
      } finally {
        if (onProgress) this.progressListeners.delete(onProgress);
      }
      return;
    }

    if (onProgress) this.progressListeners.add(onProgress);
    const reportProgress = (progress: number, text: string) => {
      for (const listener of this.progressListeners) listener(progress, text);
    };

    this.initPromise = (async () => {
      try {
        const capability = await this.getCapabilities();
        if (!capability.supported) {
          this.unavailableReason = capability.reason;
          return;
        }
        if (!capability.modelCached && !options?.allowDownload) {
          this.unavailableReason =
            capability.reason === 'data-saver' ? 'data-saver' : 'download-needed';
          return;
        }

        try {
          await this.adapter.initialize({
            preferredModel: this.modelConfig.defaultModel,
            onProgress: reportProgress,
          });
          this.initialized = true;
          this.unavailableReason = null;
        } catch (error) {
          this.initError = errorDetail(error) || 'Unknown error';
          // Don't throw — the app continues with fallback planning, but the
          // failure is now preserved and shown to the shopper.
          console.warn('WebLLM initialization failed:', this.initError);
        }
      } finally {
        if (onProgress) this.progressListeners.delete(onProgress);
      }
    })().finally(() => {
      this.initPromise = null;
    });

    await this.initPromise;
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
    const result = await this.parseQueryDetailed(query, signal);
    return result.ok ? result.parse : null;
  }

  /**
   * Parse a query and return the exact reason when the on-device model could
   * not. Callers decide whether deterministic fallback is allowed, but the
   * failure is never silent.
   */
  async parseQueryDetailed(
    query: string,
    signal?: AbortSignal
  ): Promise<LocalParseOutcome> {
    if (!this.modelConfig.enabled) {
      return { ok: false, error: localAIError('disabled') };
    }
    if (this.initError) {
      return { ok: false, error: localAIError('init-failed', this.initError) };
    }
    if (!this.initialized) {
      const reason = this.unavailableReason;
      if (
        reason === 'webgpu' ||
        reason === 'memory' ||
        reason === 'data-saver' ||
        reason === 'download-needed'
      ) {
        return { ok: false, error: localAIError(reason) };
      }
      return { ok: false, error: localAIError('not-ready', reason ?? undefined) };
    }

    const trimmed = query.trim();
    if (!trimmed) {
      return { ok: false, error: localAIError('parse-failed', 'Empty query') };
    }
    if (signal?.aborted) {
      return { ok: false, error: localAIError('aborted') };
    }
    if (this.lastParse?.query === trimmed) {
      return { ok: true, parse: this.lastParse.result };
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, PARSE_TIMEOUT_MS);

    try {
      const response = await this.adapter.parseQuery(trimmed, controller.signal);
      let parsedCall = parseFunctionGemmaOutput(response.text);
      if (!parsedCall) {
        const plan = parseShoppingSearchPlan(response.text);
        if (plan) parsedCall = { tool: 'plan_shopping_search', arguments: plan };
      }
      if (!parsedCall) {
        const detail = response.finishReason
          ? `finish reason: ${response.finishReason}`
          : undefined;
        console.warn('Local query parse produced no valid tool call:', JSON.stringify(response.text.slice(0, 240)), 'finish:', response.finishReason);
        return { ok: false, error: localAIError('invalid-output', detail) };
      }
      const withSort: FunctionGemmaToolCall =
        parsedCall.tool === 'search_products' &&
        !parsedCall.arguments.sort &&
        /\b(?:cheapest|lowest\s+price|lowest|best\s+price)\b/i.test(trimmed)
          ? {
              ...parsedCall,
              arguments: { ...parsedCall.arguments, sort: 'price_low_to_high' },
            }
          : parsedCall.tool === 'plan_shopping_search'
            ? {
                ...parsedCall,
                arguments: applyExplicitSortCue(trimmed, parsedCall.arguments),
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
      return { ok: true, parse: result };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        if (timedOut) {
          console.warn('Local query parse timed out');
          return { ok: false, error: localAIError('timeout') };
        }
        return { ok: false, error: localAIError('aborted') };
      }
      const detail = errorDetail(error);
      console.warn('Local query parse failed:', detail);
      return { ok: false, error: localAIError('parse-failed', detail) };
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
