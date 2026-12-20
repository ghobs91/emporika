// Registration for the compiled in-browser FunctionGemma shopping planner.
//
// The model is fine-tuned by `ml/functiongemma-shopping/train_unsloth.py` and
// compiled to WebLLM/MLC format by `ml/functiongemma-shopping/compile_webllm.sh`.
// The compiled runtime is hosted on GitHub Pages (the repository
// `emporika-functiongemma-model`) so the browser fetches it directly without
// bundling ~234 MB into the app's own deployment. The `resolve/main` path
// segment is required because WebLLM appends it to model URLs that do not
// already look like Hugging Face model URLs.
//
// Set `NEXT_PUBLIC_FUNCTIONGEMMA_MODEL_BASE` to the exact model directory URL
// to override the hosted location (for example a local test host).

import type { AppConfig, ModelRecord } from '@mlc-ai/web-llm';

export const FUNCTIONGEMMA_MODEL_ID = 'functiongemma-270m-shopping-q4e8f16_1-MLC';
export const FUNCTIONGEMMA_MODEL_HOSTED_BASE =
  'https://ghobs91.github.io/emporika-functiongemma-model';
export const FUNCTIONGEMMA_MODEL_HOSTED_PATH =
  `${FUNCTIONGEMMA_MODEL_HOSTED_BASE}/resolve/main/${FUNCTIONGEMMA_MODEL_ID}`;

export const FUNCTIONGEMMA_MODEL_PATH = (() => {
  const configured = process.env.NEXT_PUBLIC_FUNCTIONGEMMA_MODEL_BASE?.trim();
  return configured ? configured.replace(/\/$/, '') : FUNCTIONGEMMA_MODEL_HOSTED_PATH;
})();
export const FUNCTIONGEMMA_MODEL_WASM_NAME =
  `${FUNCTIONGEMMA_MODEL_ID.replace(/-MLC$/, '')}-webgpu.wasm`;
export const FUNCTIONGEMMA_MODEL_LIB =
  `${FUNCTIONGEMMA_MODEL_PATH}/${FUNCTIONGEMMA_MODEL_WASM_NAME}`;

export const FUNCTIONGEMMA_MODEL_RECORD: ModelRecord = {
  model: FUNCTIONGEMMA_MODEL_PATH,
  model_id: FUNCTIONGEMMA_MODEL_ID,
  model_lib: FUNCTIONGEMMA_MODEL_LIB,
  vram_required_MB: 220,
  low_resource_required: true,
  buffer_size_required_bytes: 268435456,
  required_features: ['shader-f16'],
  overrides: {
    attention_sink_size: 0,
  },
};

/**
 * WebLLM resolves the model URL with `new URL(model)`, so the model base must
 * resolve to an absolute URL. The hosted GitHub Pages base is already absolute;
 * relative overrides (such as `/models`) are joined to the page/worker origin.
 */
export function buildQueryPlannerAppConfig(origin: string): AppConfig {
  const base = origin.replace(/\/$/, '');
  const resolve = (url: string) => (/^https?:\/\//i.test(url) ? url : `${base}${url.startsWith('/') ? '' : '/'}${url}`);
  return {
    model_list: [
      {
        ...FUNCTIONGEMMA_MODEL_RECORD,
        model: resolve(FUNCTIONGEMMA_MODEL_PATH),
        model_lib: resolve(FUNCTIONGEMMA_MODEL_LIB),
      },
    ],
  };
}
