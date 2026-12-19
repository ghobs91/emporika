// Registration for the compiled in-browser FunctionGemma shopping planner.
//
// The model is fine-tuned by `ml/functiongemma-shopping/train_unsloth.py` and
// compiled to WebLLM/MLC format by `ml/functiongemma-shopping/compile_webllm.sh`
// into `public/models/functiongemma-270m-shopping-q4f16_1-MLC`.

import type { AppConfig, ModelRecord } from '@mlc-ai/web-llm';

export const FUNCTIONGEMMA_MODEL_ID = 'functiongemma-270m-shopping-q4f16_1-MLC';
export const FUNCTIONGEMMA_MODEL_PATH = '/models/functiongemma-270m-shopping-q4f16_1-MLC';
export const FUNCTIONGEMMA_MODEL_LIB = `${FUNCTIONGEMMA_MODEL_PATH}/functiongemma-270m-shopping-q4f16_1-webgpu.wasm`;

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
 * WebLLM resolves the model URL with `new URL(model)`, so self-hosted static
 * assets must be absolute URLs. Build the AppConfig at runtime from the
 * page/worker origin rather than baking a relative path into the record.
 */
export function buildQueryPlannerAppConfig(origin: string): AppConfig {
  const base = origin.replace(/\/$/, '');
  return {
    model_list: [
      {
        ...FUNCTIONGEMMA_MODEL_RECORD,
        model: `${base}${FUNCTIONGEMMA_MODEL_PATH}`,
        model_lib: `${base}${FUNCTIONGEMMA_MODEL_LIB}`,
      },
    ],
  };
}
