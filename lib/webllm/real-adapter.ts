// ── Real WebLLM adapter ─────────────────────────────────────────────────
//
// Spawns the dedicated Web Worker that runs the fine-tuned FunctionGemma
// 270M query parser with @mlc-ai/web-llm on WebGPU. The worker only loads the
// local model from `/models/emporika-functiongemma-270m-q8f16_1-MLC/` and
// performs raw completions; validation and dispatch stay on the main thread.

import type {
  WebLLMAdapter,
  WebLLMStatus,
  WebLLMState,
  WebLLMParseResult,
} from './types';
import type {
  SearchPlan,
  LocalPlannerInput,
  ResultExplanationInput,
  SearchExplanation,
} from '@/search/types';
import { FUNCTIONGEMMA_MODEL_ID } from './functiongemma';

type WorkerMessage =
  | { type: 'init'; modelId: string; modelBaseUrl?: string }
  | { type: 'parse'; id: number; prompt: string; maxTokens?: number }
  | { type: 'abort'; id: number };

type WorkerResponse =
  | { type: 'progress'; progress: number; text: string }
  | { type: 'ready'; modelId: string }
  | { type: 'error'; message: string; id?: number }
  | {
      type: 'result';
      id: number;
      text: string;
      elapsedMs: number;
      finishReason: string | null;
    }
  | { type: 'aborted'; id: number };

interface PendingParse {
  resolve: (result: WebLLMParseResult) => void;
  reject: (error: Error) => void;
}

export class RealWebLLMAdapter implements WebLLMAdapter {
  private worker: Worker | null = null;
  private state: WebLLMState = 'idle';
  private modelId: string | null = null;
  private errorMessage: string | null = null;
  private pendingRequests = new Map<number, PendingParse>();
  private nextId = 0;

  /** Check if WebGPU is supported in this browser. */
  static isSupported(): boolean {
    if (typeof navigator === 'undefined') return false;
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter?: unknown } }).gpu;
    // `'gpu' in navigator` alone is not enough: some builds expose a stub.
    return Boolean(gpu && typeof gpu.requestAdapter === 'function');
  }

  async status(): Promise<WebLLMStatus> {
    return {
      available: this.state === 'ready',
      supported: RealWebLLMAdapter.isSupported(),
      state: this.state,
      modelId: this.modelId ?? undefined,
      error: this.errorMessage ?? undefined,
    };
  }

  async initialize(options?: {
    preferredModel?: string;
    signal?: AbortSignal;
    onProgress?: (progress: number, text: string) => void;
  }): Promise<void> {
    if (this.worker && this.state === 'ready') return;

    const modelId = options?.preferredModel || FUNCTIONGEMMA_MODEL_ID;

    if (!RealWebLLMAdapter.isSupported()) {
      this.state = 'error';
      this.errorMessage = 'WebGPU not supported in this browser';
      throw new Error(this.errorMessage);
    }

    this.state = 'loading';
    this.modelId = modelId;
    this.errorMessage = null;

    try {
      this.worker = new Worker(
        new URL('../../src/workers/queryParser.worker.ts', import.meta.url),
        { type: 'module' }
      );

      this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        switch (msg.type) {
          case 'progress':
            options?.onProgress?.(msg.progress, msg.text);
            break;
          case 'ready':
            this.state = 'ready';
            break;
          case 'error': {
            if (msg.id !== undefined) {
              const pending = this.pendingRequests.get(msg.id);
              if (pending) {
                this.pendingRequests.delete(msg.id);
                pending.reject(new Error(msg.message));
              }
              break;
            }
            this.state = 'error';
            this.errorMessage = msg.message || 'Local model failed to load';
            for (const [, pending] of this.pendingRequests) {
              pending.reject(new Error(this.errorMessage));
            }
            this.pendingRequests.clear();
            break;
          }
          case 'result': {
            const pending = this.pendingRequests.get(msg.id);
            if (pending) {
              this.pendingRequests.delete(msg.id);
              pending.resolve({
                text: msg.text,
                elapsedMs: msg.elapsedMs,
                finishReason: msg.finishReason,
              });
            }
            break;
          }
          case 'aborted': {
            const pending = this.pendingRequests.get(msg.id);
            if (pending) {
              this.pendingRequests.delete(msg.id);
              pending.reject(new DOMException('Aborted', 'AbortError'));
            }
            break;
          }
        }
      };

      this.worker.onerror = (event) => {
        this.state = 'error';
        this.errorMessage = event.message || 'Local model worker error';
        for (const [, pending] of this.pendingRequests) {
          pending.reject(new Error(this.errorMessage));
        }
        this.pendingRequests.clear();
      };

      this.worker.postMessage({ type: 'init', modelId } satisfies WorkerMessage);

      await new Promise<void>((resolve, reject) => {
        const check = () => {
          if (this.state === 'ready') {
            resolve();
          } else if (this.state === 'error') {
            reject(new Error(this.errorMessage || 'Model failed to load'));
          } else {
            setTimeout(check, 100);
          }
        };
        check();
        options?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        );
      });
    } catch (error) {
      this.state = 'error';
      this.errorMessage = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  async parseQuery(prompt: string, signal?: AbortSignal): Promise<WebLLMParseResult> {
    if (!this.worker || this.state !== 'ready') {
      throw new Error('Local model is not ready');
    }

    return new Promise<WebLLMParseResult>((resolve, reject) => {
      const id = ++this.nextId;
      this.pendingRequests.set(id, { resolve, reject });
      this.worker!.postMessage({ type: 'parse', id, prompt } satisfies WorkerMessage);

      if (!signal) return;
      if (signal.aborted) {
        this.pendingRequests.delete(id);
        this.worker!.postMessage({ type: 'abort', id } satisfies WorkerMessage);
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          if (!this.pendingRequests.has(id)) return;
          this.pendingRequests.delete(id);
          this.worker?.postMessage({ type: 'abort', id } satisfies WorkerMessage);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    });
  }

  async createSearchPlan(
    _input: LocalPlannerInput,
    _signal?: AbortSignal
  ): Promise<{ source: 'webllm'; plan: SearchPlan }> {
    // The local model is a function-calling query parser; deterministic
    // planning lives in search/planner.ts.
    throw new Error('Local model does not produce SearchPlan JSON directly');
  }

  async explainResults(
    _input: ResultExplanationInput,
    _signal?: AbortSignal
  ): Promise<{ source: 'webllm'; explanation: SearchExplanation }> {
    throw new Error('Local model does not provide result explanations');
  }
}
