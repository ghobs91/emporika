#!/usr/bin/env bash
# Convert the merged FunctionGemma shopping planner to WebLLM (MLC)
# q4e8f16_1 mixed-precision weights (4-bit embedding, 8-bit linears) and a
# WebGPU .wasm model library. The embedding stays 4-bit so every weight shard
# fits GitHub Pages' 100 MB file limit; linears stay 8-bit because the 270M
# model degrades badly at 4-bit quantisation.
#
# Usage: ./compile_webllm.sh
#   MLC_PYTHON   optional path to the Python with mlc_llm installed
#   MERGED_DIR   optional path to merged 16-bit HF weights
#   OUTPUT_DIR   optional WebLLM model directory
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
export ROOT

if [[ -z "${MLC_PYTHON:-}" ]]; then
  if [[ -x "$HERE/.venv-mlc-stable/bin/python" ]]; then
    # mlc-llm 0.20 + apache-tvm-ffi 0.1.10 is the combination verified to
    # convert q4f16_1 weights on this Apple Silicon machine (0.26 nightly and
    # tvm-ffi 0.1.16 segfault while compiling the quantize kernel).
    MLC_PYTHON="$HERE/.venv-mlc-stable/bin/python"
  elif [[ -x "$HERE/.venv-mlc/bin/python" ]]; then
    MLC_PYTHON="$HERE/.venv-mlc/bin/python"
  elif [[ -x "$ROOT/.venv-mlc/bin/python" ]]; then
    MLC_PYTHON="$ROOT/.venv-mlc/bin/python"
  else
    MLC_PYTHON="python3"
  fi
fi

# Model graph compilation needs TVM's newer TVM-FFI wasm runtime (the one
# shipped with @mlc-ai/web-llm 0.2.84). The stable 0.20 MLC wheel can convert
# weights, but its wasm imports legacy TVMBackendGetFuncFromEnv; use the root
# nightly toolchain for `mlc_llm compile` when it is available.
if [[ -z "${COMPILE_PYTHON:-}" ]]; then
  if [[ -x "$ROOT/.venv-mlc/bin/python" ]]; then
    COMPILE_PYTHON="$ROOT/.venv-mlc/bin/python"
  else
    COMPILE_PYTHON="$MLC_PYTHON"
  fi
fi

QUANTIZATION="${QUANTIZATION:-q4e8f16_1}"
MERGED_DIR="${MERGED_DIR:-$HERE/artifacts/functiongemma-270m-shopping-merged}"
MODEL_NAME="functiongemma-270m-shopping-${QUANTIZATION}"
OUTPUT_DIR="${OUTPUT_DIR:-$ROOT/public/models/${MODEL_NAME}-MLC}"
WASM_NAME="${MODEL_NAME}-webgpu.wasm"

if [[ ! -f "$MERGED_DIR/config.json" ]]; then
  echo "ERROR: merged HF model not found at $MERGED_DIR (run train_unsloth.py first)" >&2
  exit 1
fi

# The MLC wheels downloaded on this machine carry code signatures that macOS
# rejects on load ("invalid signature"). Ad-hoc re-signing them in place keeps
# the local toolchain importable without changing package contents.
MLC_VENV="$(cd "$(dirname "$MLC_PYTHON")/.." 2>/dev/null && pwd || true)"
if [[ -n "$MLC_VENV" && -d "$MLC_VENV/lib" ]]; then
  find "$MLC_VENV/lib" -type f \( -name '*.dylib' -o -name '*.so' \) 2>/dev/null \
    | while read -r f; do
        if ! codesign --verify --quiet "$f" 2>/dev/null; then
          codesign --force --sign - "$f" >/dev/null 2>&1 || true
        fi
      done
fi

if [[ -d "$OUTPUT_DIR" ]]; then
  chmod -R u+w "$OUTPUT_DIR" 2>/dev/null || true
  rm -rf "$OUTPUT_DIR"
fi
mkdir -p "$OUTPUT_DIR"
echo "[compile] merged model: $MERGED_DIR"
echo "[compile] output:       $OUTPUT_DIR"
echo "[compile] python:       $MLC_PYTHON"

# mlc-llm wheels can pass TVM DataType objects directly to NumPy's astype(),
# which newer NumPy rejects ("Could not convert T.float16 to a NumPy dtype").
# Normalize them to NumPy dtypes in the loader before conversion.
LOADER_PY="$("$MLC_PYTHON" - <<'PY2'
import pathlib
try:
    import mlc_llm.loader.standard_loader as m
    print(pathlib.Path(m.__file__))
except Exception:
    print("")
PY2
)"
if [[ -n "$LOADER_PY" && -f "$LOADER_PY" ]]; then
  "$MLC_PYTHON" - "$LOADER_PY" <<'PY2'
import sys
from pathlib import Path
import mlc_llm
import tvm
root = Path(mlc_llm.__file__).parent
old = ".astype(dtype)"
new = ".astype(np.dtype(str(dtype)))"
patched = 0
for p in root.rglob("*.py"):
    s = p.read_text()
    changed = False
    if old in s:
        s = s.replace(old, new)
        changed = True
    if new in s and "import numpy" not in s:
        s = "import numpy as np\n" + s
        changed = True
    if changed:
        p.write_text(s)
        patched += 1
if patched:
    print("[compile] patched NumPy dtype conversion in", patched, "files")

# TVM's wasm linker invokes `emcc` by default, which does not link the C++
# standard library; the model runtime is C++, so use `em++` when available.
emcc_py = Path(tvm.__file__).parent / "contrib" / "emcc.py"
if emcc_py.exists():
    s = emcc_py.read_text()
    if 'cc="emcc"' in s:
        emcc_py.write_text(s.replace('cc="emcc"', 'cc="em++"'))
        print("[compile] patched TVM wasm linker to use em++")

# Ensure the prebuilt TVM/MLC wasm runtime bitcode is discoverable.
src_bc = None
candidates = [
    Path.cwd() / "web" / "dist" / "wasm",
    Path(__import__("os").environ.get("MLC_LLM_SOURCE_DIR", "")) / "web" / "dist" / "wasm",
    Path(__import__("os").environ.get("ROOT", "")) / ".venv-mlc" / "lib" / "python3.12" / "site-packages" / "mlc_llm" / "web" / "dist" / "wasm",
]
for c in candidates:
    if (c / "mlc_wasm_runtime.bc").exists():
        src_bc = c
        break
if src_bc is not None:
    dst_mlc = root / "web" / "dist" / "wasm"
    dst_mlc.mkdir(parents=True, exist_ok=True)
    dst_tvm = Path(tvm.__file__).parent / "lib"
    dst_tvm.mkdir(parents=True, exist_ok=True)
    import shutil
    for f in src_bc.glob("*.bc"):
        if not (dst_mlc / f.name).exists():
            shutil.copy2(f, dst_mlc / f.name)
        if not (dst_tvm / f.name).exists():
            shutil.copy2(f, dst_tvm / f.name)
PY2
fi

if [[ -z "${MLC_LLM_SOURCE_DIR:-}" ]]; then
  MLC_LLM_SOURCE_DIR="$("$MLC_PYTHON" - <<'PY2'
import pathlib, mlc_llm
print(pathlib.Path(mlc_llm.__file__).parent)
PY2
)"
  export MLC_LLM_SOURCE_DIR
fi
echo "[compile] MLC source:   $MLC_LLM_SOURCE_DIR"

# Prepare the compile toolchain: patch NumPy dtype handling, make TVM link the
# wasm runtime with em++ (C++ stdlib), and place the prebuilt TVM-FFI bitcode
# where TVM's emscripten linker searches for it.
echo "[compile] compile python: $COMPILE_PYTHON"
COMPILE_MLC_SOURCE=$("$COMPILE_PYTHON" - "$ROOT/.venv-mlc/lib/python3.12/site-packages/mlc_llm/web/dist/wasm" <<'PY2'
import os, shutil, sys
from pathlib import Path
import mlc_llm, tvm

root = Path(mlc_llm.__file__).parent
# Prepend a missing NumPy import to any patched module that uses np.*.
for p in root.rglob("*.py"):
    s = p.read_text(errors="ignore")
    if "np." in s and "import numpy" not in s:
        p.write_text("import numpy as np\n" + s)
# TVM emscripten driver defaults to emcc, which does not link C++ stdlib.
for p in root.parent.rglob("*emcc.py"):
    s = p.read_text(errors="ignore")
    if 'cc="emcc"' in s or "cc='emcc'" in s:
        p.write_text(s.replace('cc="emcc"', 'cc="em++"').replace("cc='emcc'", "cc='em++'"))
# Copy the TVM-FFI wasm runtime bitcode into every location TVM searches.
sources = [Path(x) for x in sys.argv[1:] if x]
for extra in (root / "web" / "dist" / "wasm",):
    sources.append(extra)
bc_src = next((p for p in sources if (p / "mlc_wasm_runtime.bc").exists()), None)
if bc_src is None:
    raise SystemExit("Cannot find prebuilt TVM wasm runtime .bc files")
tvm_dir = Path(tvm.__file__).parent
destinations = [
    root / "web" / "dist" / "wasm",
    tvm_dir / "lib",
    tvm_dir.parent / "web" / "dist" / "wasm",
    tvm_dir.parent.parent / "web" / "dist" / "wasm",
]
for dst in destinations:
    dst.mkdir(parents=True, exist_ok=True)
    for f in bc_src.glob("*.bc"):
        if not (dst / f.name).exists():
            shutil.copy2(f, dst / f.name)
print(root)
PY2
)
echo "[compile] compile MLC source: $COMPILE_MLC_SOURCE"

MLC_PATCH_PATH="$HERE/mlc_patches${PYTHONPATH:+:$PYTHONPATH}"

echo "[compile] 1/4 convert_weight -> $QUANTIZATION"
PYTHONPATH="$MLC_PATCH_PATH" "$MLC_PYTHON" -m mlc_llm convert_weight "$MERGED_DIR" \
  --quantization "$QUANTIZATION" \
  --model-type auto \
  --device "${MLC_DEVICE:-cpu}" \
  --source-format huggingface-safetensor \
  --output "$OUTPUT_DIR"

echo "[compile] 2/4 gen_config -> gemma_instruction"
PYTHONPATH="$MLC_PATCH_PATH" "$MLC_PYTHON" -m mlc_llm gen_config "$MERGED_DIR" \
  --quantization "$QUANTIZATION" \
  --model-type auto \
  --conv-template gemma_instruction \
  --output "$OUTPUT_DIR"

echo "[compile] 3/4 patch stop tokens in mlc-chat-config.json"
"$MLC_PYTHON" - "$MERGED_DIR" "$OUTPUT_DIR" <<'PY'
import json
import sys
from pathlib import Path

merged = Path(sys.argv[1])
out_dir = Path(sys.argv[2])
cfg_path = out_dir / "mlc-chat-config.json"
cfg = json.loads(cfg_path.read_text())

stop_strings = ["<end_of_turn>", "<end_function_call>"]
ids: list[int] = []
tok_path = merged / "tokenizer.json"
if tok_path.exists():
    try:
        from tokenizers import Tokenizer
        tokenizer = Tokenizer.from_file(str(tok_path))
        for s in stop_strings:
            tid = tokenizer.token_to_id(s)
            if tid is not None:
                ids.append(int(tid))
    except Exception as exc:  # noqa: BLE001
        print(f"[compile] warning: tokenizer lookup failed: {exc}", file=sys.stderr)
# fallback: keep config's existing eos id
if "eos_token_id" in cfg and isinstance(cfg["eos_token_id"], int):
    ids.append(int(cfg["eos_token_id"]))
if isinstance(cfg.get("model_config"), dict) and isinstance(cfg["model_config"].get("eos_token_id"), int):
    ids.append(int(cfg["model_config"]["eos_token_id"]))

existing_ids = cfg.get("stop_token_ids") or []
if not isinstance(existing_ids, list):
    existing_ids = [existing_ids]
merged_ids: list[int] = []
for x in [*existing_ids, *ids]:
    try:
        xi = int(x)
    except (TypeError, ValueError):
        continue
    if xi not in merged_ids:
        merged_ids.append(xi)
cfg["stop_token_ids"] = merged_ids

existing_str = cfg.get("stop_str") or []
if isinstance(existing_str, str):
    existing_str = [existing_str]
merged_str: list[str] = []
for s in [*existing_str, *stop_strings]:
    if s not in merged_str:
        merged_str.append(s)
cfg["stop_str"] = merged_str

# Keep the runtime config aligned with the compile-time --overrides below.
cfg["context_window_size"] = 2048
cfg["prefill_chunk_size"] = 128
cfg["max_batch_size"] = 1
mc = cfg.get("model_config")
if isinstance(mc, dict):
    mc["context_window_size"] = 2048
    mc["prefill_chunk_size"] = 128
    mc["max_batch_size"] = 1

cfg_path.write_text(json.dumps(cfg, indent=2) + "\n")
print("[compile] stop_token_ids:", cfg["stop_token_ids"])
print("[compile] stop_str:", cfg["stop_str"])
print("[compile] runtime overrides:", {"context_window_size": 2048, "prefill_chunk_size": 128, "max_batch_size": 1})
PY

echo "[compile] 4/4 compile WebGPU model library -> $WASM_NAME"
MLC_LLM_SOURCE_DIR="$COMPILE_MLC_SOURCE" PYTHONPATH="$MLC_PATCH_PATH" "$COMPILE_PYTHON" -m mlc_llm compile "$OUTPUT_DIR/mlc-chat-config.json" \
  --quantization "$QUANTIZATION" \
  --model-type auto \
  --device webgpu \
  --host wasm32-unknown-unknown-wasm \
  --output "$OUTPUT_DIR/$WASM_NAME" \
  --overrides "context_window_size=2048;prefill_chunk_size=128;max_batch_size=1;tensor_parallel_shards=1"

echo "[compile] done:"
ls -lh "$OUTPUT_DIR" | sed 's/^/[compile]   /'
