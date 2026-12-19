/// <reference lib="webworker" />
// ── Dedicated local query-parser worker ───────────────────────────────
//
// Runs the fine-tuned FunctionGemma-270M shopping planner through WebLLM
// (MLC/WebGPU) off the main thread so model download and inference never block
// the Emporika UI. The worker only loads the model and performs raw completion;
// prompt construction, output parsing, Zod validation and server dispatch live
// on the main thread in `lib/queryPlanner/`.

import { CreateMLCEngine, type MLCEngine } from '@mlc-ai/web-llm';
import {
  FUNCTIONGEMMA_MODEL_ID,
  buildQueryPlannerAppConfig,
} from '@/lib/queryPlanner/model';
import { buildShoppingPlanPrompt } from '@/lib/queryPlanner/prompt';

type WorkerRequest =
  | { type: 'init'; modelId?: string }
  | {
      type: 'parse';
      id: number;
      query: string;
      maxTokens?: number;
    }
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

async function initEngine(modelId: string): Promise<void> {
  if (engine) return;
  if (loading) return loading;

  loading = (async () => {
    engine = await CreateMLCEngine(
      modelId,
      {
        appConfig: buildQueryPlannerAppConfig(ctx.location.origin),
        initProgressCallback: (report) => {
          post({
            type: 'progress',
            progress: Math.max(0, Math.min(1, report.progress)),
            text: report.text || 'Loading local model…',
          });
        },
      },
      {
        context_window_size: 2048,
      },
    );
    post({ type: 'ready', modelId });
  })().catch((error) => {
    engine = null;
    post({ type: 'error', message: errorMessage(error) });
    throw error;
  });

  try {
    await loading;
  } finally {
    loading = null;
  }
}

ctx.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;

  if (message.type === 'init') {
    try {
      await initEngine(message.modelId ?? FUNCTIONGEMMA_MODEL_ID);
    } catch {
      // Error already posted from initEngine.
    }
    return;
  }

  if (message.type === 'abort') {
    if (activeId === message.id) {
      activeId = null;
      engine?.interruptGenerate();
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
      const reply = await engine.completions.create({
        prompt: buildShoppingPlanPrompt(message.query),
        max_tokens: message.maxTokens ?? 256,
        temperature: 0,
        stop: ['<end_of_turn>', '<end_function_call>'],
      });
      if (activeId !== message.id) {
        post({ type: 'aborted', id: message.id });
        return;
      }

      const choice = reply.choices[0];
      const text = choice?.text ?? '';
      const elapsedMs = Math.round(performance.now() - startedAt);
      post({
        type: 'result',
        id: message.id,
        text,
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
