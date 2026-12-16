/// <reference lib="webworker" />
// ── Dedicated local query-parser worker ───────────────────────────────
//
// Runs the Qwen3 0.6B ONNX model through Transformers.js/WebGPU off the
// main thread so model download and inference never block the Emporika UI.
// The worker only loads the model and performs tool-call generation; prompt
// construction, output parsing, Zod validation and server dispatch live in
// the main-thread modules `lib/webllm/functiongemma.ts` / `qwen-prompt.ts`.

import {
  env,
  pipeline,
  type ProgressInfo,
  type TextGenerationPipeline,
} from '@huggingface/transformers';
import { QWEN_MODEL_ID } from '@/lib/webllm/types';
import { buildQwenMessages, QWEN_TOOLS } from '@/lib/webllm/qwen-prompt';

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
let generator: TextGenerationPipeline | null = null;
let loading: Promise<void> | null = null;
let activeId: number | null = null;

function post(message: WorkerResponse) {
  ctx.postMessage(message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function initEngine(modelId: string): Promise<void> {
  if (generator) return;
  if (loading) return loading;

  loading = (async () => {
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.useBrowserCache = true;
    env.cacheKey = 'transformers-cache';

    let lastProgress = 0;
    const onProgress: (info: ProgressInfo) => void = (info) => {
      if (info.status === 'progress_total') {
        lastProgress = Math.max(0, Math.min(1, info.progress / 100));
        post({
          type: 'progress',
          progress: lastProgress,
          text: `Downloading local model… ${Math.round(info.progress)}%`,
        });
      } else if (info.status === 'download' || info.status === 'initiate') {
        post({
          type: 'progress',
          progress: lastProgress,
          text:
            info.status === 'download'
              ? `Downloading ${info.file}`
              : `Preparing ${info.file}`,
        });
      } else if (info.status === 'ready') {
        lastProgress = 1;
        post({
          type: 'progress',
          progress: 1,
          text: `Local model ready (${info.model})`,
        });
      }
    };

    generator = await pipeline('text-generation', modelId, {
      device: 'webgpu',
      dtype: 'q4f16',
      progress_callback: onProgress,
    });
    post({ type: 'ready', modelId });
  })().catch((error) => {
    generator = null;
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
      await initEngine(message.modelId ?? QWEN_MODEL_ID);
    } catch {
      // Error already posted from initEngine.
    }
    return;
  }

  if (message.type === 'abort') {
    if (activeId === message.id) activeId = null;
    return;
  }

  if (message.type === 'parse') {
    if (!generator) {
      post({ type: 'error', id: message.id, message: 'Local model is not loaded yet' });
      return;
    }
    activeId = message.id;
    const startedAt = performance.now();
    try {
      const output = await generator(buildQwenMessages(message.query), {
        tools: QWEN_TOOLS,
        max_new_tokens: message.maxTokens ?? 192,
        do_sample: false,
        tokenizer_encode_kwargs: { enable_thinking: false },
      });
      if (activeId !== message.id) {
        post({ type: 'aborted', id: message.id });
        return;
      }

      const first = Array.isArray(output) ? output[0] : null;
      const generated = (first as { generated_text?: unknown } | null)?.generated_text;
      let text = '';
      if (Array.isArray(generated)) {
        const last = generated[generated.length - 1] as
          | { content?: unknown; tool_calls?: unknown }
          | undefined;
        if (typeof last?.content === 'string') {
          text = last.content;
        } else if (Array.isArray(last?.tool_calls)) {
          text = JSON.stringify({ tool_calls: last.tool_calls });
        }
      } else if (typeof generated === 'string') {
        text = generated;
      }

      const elapsedMs = Math.round(performance.now() - startedAt);
      post({
        type: 'result',
        id: message.id,
        text,
        elapsedMs,
        finishReason: null,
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
