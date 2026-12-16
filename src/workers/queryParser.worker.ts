/// <reference lib="webworker" />
// ── Dedicated FunctionGemma query-parser worker ───────────────────────
//
// Runs the fine-tuned 270M model through WebLLM/WebGPU off the main thread so
// model download and inference never block the Emporika UI. The worker only
// loads the model and performs raw text completion; prompt construction,
// output parsing, Zod validation and server dispatch live in the main-thread
// modules `lib/webllm/functiongemma.ts` / `lib/webllm/functiongemma-prompt.ts`.

import {
  CreateMLCEngine,
  type InitProgressReport,
  type MLCEngine,
} from '@mlc-ai/web-llm';
import { FUNCTIONGEMMA_MODEL_ID } from '@/lib/webllm/functiongemma';

type WorkerRequest =
  | { type: 'init'; modelId?: string; modelBaseUrl?: string }
  | {
      type: 'parse';
      id: number;
      prompt: string;
      maxTokens?: number;
    }
  | { type: 'abort'; id: number };

type WorkerResponse =
  | { type: 'progress'; progress: number; text: string }
  | { type: 'ready'; modelId: string }
  | { type: 'error'; message: string; id?: number }
  | { type: 'result'; id: number; text: string; elapsedMs: number; finishReason: string | null }
  | { type: 'aborted'; id: number };

const ctx = self as DedicatedWorkerGlobalScope;
let engine: MLCEngine | null = null;
let loading: Promise<void> | null = null;
let activeId: number | null = null;

function post(message: WorkerResponse) {
  ctx.postMessage(message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function initEngine(modelId: string, modelBaseUrl?: string): Promise<void> {
  if (engine) return;
  if (loading) return loading;

  loading = (async () => {
    const origin = ctx.location?.origin ?? globalThis.location.origin;
    // WebLLM appends `/resolve/main/` when a model URL lacks it; the Next
    // rewrite in next.config.ts maps that virtual path back to
    // `/models/<model>/...` so files stay in the documented directory.
    const modelUrl =
      modelBaseUrl ?? `${origin}/models/${modelId}/resolve/main/`;
    const appConfig = {
      model_list: [
        {
          model: modelUrl,
          model_id: modelId,
          model_lib: `${modelUrl}emporika-webgpu.wasm`,
          vram_required_MB: 350,
          low_resource_required: false,
          required_features: ['shader-f16'],
          // Match the model's per-layer sliding window while keeping enough total
          // KV-cache capacity for the 900+ token tool-schema prompt.
          overrides: {
            context_window_size: 2048,
            sliding_window_size: 512,
            attention_sink_size: 0,
          },
        },
      ],
    };

    engine = await CreateMLCEngine(modelId, {
      appConfig,
      initProgressCallback: (report: InitProgressReport) => {
        post({
          type: 'progress',
          progress: Number.isFinite(report.progress) ? report.progress : 0,
          text: report.text || 'Loading local model…',
        });
      },
    });
    post({ type: 'ready', modelId });
  })().catch((error) => {
    engine = null;
    loading = null;
    post({ type: 'error', message: errorMessage(error) });
    throw error;
  });

  await loading;
  loading = null;
}

ctx.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;

  if (message.type === 'init') {
    try {
      await initEngine(message.modelId ?? FUNCTIONGEMMA_MODEL_ID, message.modelBaseUrl);
    } catch {
      // Error already posted from initEngine.
    }
    return;
  }

  if (message.type === 'abort') {
    if (activeId === message.id && engine) {
      engine.interruptGenerate();
    }
    return;
  }

  if (message.type === 'parse') {
    if (!engine) {
      post({ type: 'error', id: message.id, message: 'Local model is not loaded yet' });
      return;
    }
    activeId = message.id;
    const startedAt = performance.now();
    try {
      const completion = await engine.completions.create({
        prompt: message.prompt,
        temperature: 0,
        max_tokens: message.maxTokens ?? 192,
        stop: ['<end_function_call>', '<start_function_response>'],
      });
      const choice = completion.choices[0];
      const elapsedMs = Math.round(performance.now() - startedAt);
      if (choice?.finish_reason === 'abort' || activeId !== message.id) {
        post({ type: 'aborted', id: message.id });
        return;
      }
      const text = choice?.text ?? '';
      post({
        type: 'result',
        id: message.id,
        // WebLLM's stop strings are excluded from the returned text; restore
        // the closing marker so downstream parsing sees a complete call.
        text: text.includes('<end_function_call>')
          ? text
          : `${text}<end_function_call>`,
        elapsedMs,
        finishReason: choice?.finish_reason ?? null,
      });
    } catch (error) {
      if (activeId !== message.id) {
        post({ type: 'aborted', id: message.id });
      } else {
        post({ type: 'error', id: message.id, message: errorMessage(error) });
      }
    } finally {
      if (activeId === message.id) activeId = null;
    }
  }
};

export {};
