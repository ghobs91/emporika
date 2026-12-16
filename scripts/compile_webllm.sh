#!/usr/bin/env bash
# Compile the merged 16-bit FunctionGemma checkpoint into WebLLM/WebGPU format.
#
# Usage:
#   scripts/compile_webllm.sh [--convert] [--quant q4f16_1] [--merged DIR] [--out DIR]
#
# Notes:
# - Uses the .venv-mlc environment (mlc_llm + TVM).
# - Applies the vendored Gemma3 model patch (per-layer RoPE + per-layer 512
#   sliding-window attention) and, when rebuilding the TVM runtime bitcode, the
#   vendored patched runtime files. The runtime files fix a shared-aux-buffer bug
#   that made autoregressive decode diverge after the sliding window filled.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

QUANT="q4f16_1"
MERGED="./artifacts/emporika-functiongemma-270m-merged"
OUT=""
DO_CONVERT=0
REBUILD_TVM=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --convert) DO_CONVERT=1; shift ;;
    --rebuild-tvm) REBUILD_TVM=1; shift ;;
    --quant) QUANT="$2"; shift 2 ;;
    --merged) MERGED="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$OUT" ]]; then
  if [[ "$QUANT" == "q8f16_1" ]]; then
    OUT="./public/models/emporika-functiongemma-270m-q8f16_1-MLC"
  else
    OUT="./public/models/emporika-functiongemma-270m-q4f16_1-MLC"
  fi
fi

VENV="${MLC_VENV:-$ROOT/.venv-mlc}"
PY="$VENV/bin/python"
if [[ ! -x "$PY" ]]; then
  echo "Missing $PY. Create the MLC environment first (see README/AGENTS notes)." >&2
  exit 1
fi

# The browser runtime needs to allow sliding_window_size + a larger total KV
# capacity at the same time. Idempotent; also runs from npm postinstall.
node "$ROOT/scripts/patch-webllm.mjs"

# 1. Install the patched Gemma3 model implementation into mlc_llm.
MLC_LLM_EFF="$(cd "$ROOT" && "$PY" - <<'PY'
import mlc_llm, pathlib
print(pathlib.Path(mlc_llm.__file__).resolve().parent)
PY
)"
cp "$ROOT/scripts/patches/gemma3_model.py" \
   "$MLC_LLM_EFF/model/gemma3/gemma3_model.py"

# 2. Optionally rebuild the TVM WebGPU runtime bitcode with the vendored
#    sliding-window auxiliary-buffer fix (requires a TVM source checkout and
#    Emscripten, e.g. /tmp/tvm-src + /tmp/emsdk).
if [[ "$REBUILD_TVM" == "1" ]]; then
  TVM_HOME="${TVM_HOME:-/tmp/tvm-src}"
  if [[ -d "$TVM_HOME/src/runtime/vm" ]]; then
    cp "$ROOT/scripts/patches/tvm/attn_utils.h" "$TVM_HOME/src/runtime/vm/attn_utils.h"
    cp "$ROOT/scripts/patches/tvm/paged_kv_cache.cc" "$TVM_HOME/src/runtime/vm/paged_kv_cache.cc"
    if [[ -f /tmp/emsdk/emsdk_env.sh ]]; then
      # shellcheck disable=SC1091
      source /tmp/emsdk/emsdk_env.sh >/dev/null 2>&1 || true
    fi
    export PATH="/tmp/emxx:$PATH"
    (cd "$TVM_HOME/web" && make dist/wasm/wasm_runtime.bc)
  else
    echo "TVM source not found at $TVM_HOME; skipping runtime bitcode rebuild." >&2
  fi
fi

# 3. Optionally convert the merged safetensors into WebLLM weight shards.
if [[ "$DO_CONVERT" == "1" || ! -f "$OUT/mlc-chat-config.json" ]]; then
  mkdir -p "$OUT"
  # mlc_llm's model constructors expose nn.Tensor.dtype as a TVM dtype object;
  # the weight loader passes it to NumPy, so normalize it to a string first.
  "$PY" -u - "$MERGED" "$QUANT" "$OUT" <<'PY'
import runpy, sys
from tvm.relax.frontend.nn import core as nn
from tvm import tirx

nn.Tensor.dtype = property(lambda self: str(self._expr.ty.dtype))
tirx.is_buffer_var = lambda _x: False

merged, quant, out_dir = sys.argv[1:4]
sys.argv = [
    "mlc_llm", "convert_weight", merged,
    "--quantization", quant, "-o", out_dir,
]
runpy.run_module("mlc_llm", run_name="__main__")
PY
fi

# 4. Compile the WebGPU shader library. MLC-LLM's installed version expects a
#    couple of TVM-FFI compatibility shims on this machine; apply them in the
#    compile wrapper without modifying site-packages.
export TVM_HOME="${TVM_HOME:-/tmp/tvm-src}"
export MLC_LLM_SOURCE_DIR="$MLC_LLM_EFF"
if [[ -f /tmp/emsdk/emsdk_env.sh ]]; then
  # shellcheck disable=SC1091
  source /tmp/emsdk/emsdk_env.sh >/dev/null 2>&1 || true
fi
export PATH="/tmp/emxx:$PATH"

"$PY" -u - "$OUT" <<'PY'
import sys, runpy
from tvm.relax.frontend.nn import core as nn
from tvm import tirx

nn.Tensor.dtype = property(lambda self: str(self._expr.ty.dtype))
tirx.is_buffer_var = lambda _x: False

out_dir = sys.argv[1]
sys.argv = [
    "mlc_llm", "compile", f"{out_dir}/mlc-chat-config.json",
    "--device", "webgpu", "-o", f"{out_dir}/emporika-webgpu.wasm",
]
runpy.run_module("mlc_llm", run_name="__main__")
PY

ls -lh "$OUT/emporika-webgpu.wasm" "$OUT"/params_shard_*.bin
