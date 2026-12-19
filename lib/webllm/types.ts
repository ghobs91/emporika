// ── WebLLM-specific types ──────────────────────────────────────────────

import type { SearchPlan, LocalPlannerInput, ResultExplanationInput, SearchExplanation } from '@/search/types';
import { FUNCTIONGEMMA_MODEL_ID } from '@/lib/queryPlanner/model';

/** Status of the local WebLLM engine. */
export type WebLLMState = 'idle' | 'loading' | 'ready' | 'error';

/** Model configuration for WebLLM. */
export interface WebLLMModelConfig {
  /** Default model ID used for planning and explanation. */
  defaultModel: string;
  /** Lower-memory fallback model ID. */
  lowMemoryModel: string;
  /** Optional enhanced model for higher-quality planning. */
  enhancedModel?: string;
  /** Enable/disable WebLLM entirely. */
  enabled: boolean;
}

/** WebLLM status response from the adapter. */
export interface WebLLMStatus {
  available: boolean;
  supported: boolean;
  state: WebLLMState;
  modelId?: string;
  error?: string;
}

/** Result of one raw local-model completion in the browser worker. */
export interface WebLLMParseResult {
  text: string;
  elapsedMs: number;
  finishReason?: string | null;
}

/** The WebLLM adapter interface — browser-side. */
export interface WebLLMAdapter {
  /** Get current engine status. */
  status(): Promise<WebLLMStatus>;

  /** Initialize the model (lazy, called on first search). */
  initialize(options?: {
    preferredModel?: string;
    signal?: AbortSignal;
    onProgress?: (progress: number, text: string) => void;
  }): Promise<void>;

  /**
   * Run the local query parser on a shopper query and return the raw
   * tool-call text plus how long inference took.
   */
  parseQuery(query: string, signal?: AbortSignal): Promise<WebLLMParseResult>;

  /** Generate a SearchPlan from a natural-language query. */
  createSearchPlan(
    input: LocalPlannerInput,
    signal?: AbortSignal,
  ): Promise<{ source: 'webllm'; plan: SearchPlan }>;

  /** Generate a natural-language explanation of ranked results. */
  explainResults(
    input: ResultExplanationInput,
    signal?: AbortSignal,
  ): Promise<{ source: 'webllm'; explanation: SearchExplanation }>;
}

export const QWEN_MODEL_ID = 'onnx-community/Qwen3-0.6B-ONNX';
/** The in-browser FunctionGemma shopping planner model ID. */
export const DEFAULT_LOCAL_MODEL_ID = FUNCTIONGEMMA_MODEL_ID;

/** Default model configuration (overridable via env vars). */
export function getDefaultModelConfig(): WebLLMModelConfig {
  return {
    defaultModel:
      process.env.NEXT_PUBLIC_WEBLLM_DEFAULT_MODEL || DEFAULT_LOCAL_MODEL_ID,
    lowMemoryModel:
      process.env.NEXT_PUBLIC_WEBLLM_LOW_MEMORY_MODEL || DEFAULT_LOCAL_MODEL_ID,
    enhancedModel:
      process.env.NEXT_PUBLIC_WEBLLM_ENHANCED_MODEL || DEFAULT_LOCAL_MODEL_ID,
    enabled: process.env.NEXT_PUBLIC_WEBLLM_ENABLED !== 'false',
  };
}
