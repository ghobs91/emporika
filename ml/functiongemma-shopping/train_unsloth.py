#!/usr/bin/env python3
"""Fine-tune FunctionGemma-270M-it into a retail-agnostic shopping query planner.

Run with the Unsloth Studio Python environment:
  ~/.unsloth/studio/unsloth_studio/bin/python3 train_unsloth.py

On Apple Silicon Unsloth uses its MLX backend (FastModel + MLXTrainer); on a
CUDA host the same public calls dispatch to the PyTorch/Unsloth trainer.  The
dataset rows are already in FunctionGemma chat-template schema, so we render
each row with the tokenizer's own tool-calling template and mask everything
except the function-call completion.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent


# ---------------------------------------------------------------------------
# FunctionGemma response parsing (same grammar the TS parser will consume)
# ---------------------------------------------------------------------------

class _CallParser:
    """Tiny recursive parser for ``call:name{key:<escape>value<escape>,...}``."""

    def __init__(self, text: str) -> None:
        self.text = text
        self.i = 0
        self.n = len(text)

    def _ws(self) -> None:
        while self.i < self.n and self.text[self.i].isspace():
            self.i += 1

    def _peek(self, token: str) -> bool:
        self._ws()
        return self.text.startswith(token, self.i)

    def _take(self, token: str) -> None:
        self._ws()
        if not self.text.startswith(token, self.i):
            raise ValueError(f"expected {token!r} at {self.i}: {self.text[self.i:self.i + 60]!r}")
        self.i += len(token)

    def parse_call(self) -> tuple[str, dict[str, Any]]:
        self._take("<start_function_call>")
        self._take("call:")
        m = re.match(r"[A-Za-z_][A-Za-z0-9_]*", self.text[self.i:])
        if not m:
            raise ValueError("missing function name")
        name = m.group(0)
        self.i += len(name)
        value = self.parse_value()
        if not isinstance(value, dict):
            raise ValueError("function arguments are not an object")
        self._ws()
        if self.text.startswith("<end_function_call>", self.i):
            self.i += len("<end_function_call>")
        else:
            # Some checkpoints omit the control token when generation stops at
            # the chat turn boundary; the object is still complete.
            pass
        return name, value

    def parse_value(self) -> Any:
        self._ws()
        if self.text.startswith("<escape>", self.i):
            self.i += len("<escape>")
            end = self.text.find("<escape>", self.i)
            if end < 0:
                raise ValueError("unterminated <escape> string")
            value = self.text[self.i:end]
            self.i = end + len("<escape>")
            return value
        ch = self.text[self.i:self.i + 1]
        if ch == "{":
            return self.parse_object()
        if ch == "[":
            return self.parse_array()
        if ch == '"':
            return self.parse_json_string()
        m = re.match(r"[^,}\]\s]+", self.text[self.i:])
        if not m:
            raise ValueError(f"missing value at {self.i}")
        raw = m.group(0)
        self.i += len(raw)
        if raw == "true":
            return True
        if raw == "false":
            return False
        if raw in ("null", "none", "None"):
            return None
        try:
            if re.fullmatch(r"-?\d+", raw):
                return int(raw)
            if re.fullmatch(r"-?\d+\.\d+", raw):
                return float(raw)
        except ValueError:
            pass
        return raw.strip("'\"")

    def parse_json_string(self) -> str:
        end = self.i + 1
        escaped = False
        while end < self.n:
            c = self.text[end]
            if escaped:
                escaped = False
            elif c == "\\":
                escaped = True
            elif c == '"':
                break
            end += 1
        raw = self.text[self.i:end + 1]
        self.i = end + 1
        return json.loads(raw)

    def parse_array(self) -> list[Any]:
        self._take("[")
        out: list[Any] = []
        if self._peek("]"):
            self._take("]")
            return out
        while True:
            out.append(self.parse_value())
            if self._peek(","):
                self._take(",")
                continue
            self._take("]")
            return out

    def parse_object(self) -> dict[str, Any]:
        self._take("{")
        out: dict[str, Any] = {}
        if self._peek("}"):
            self._take("}")
            return out
        while True:
            self._ws()
            if self.text.startswith("<escape>", self.i):
                key = self.parse_value()
            elif self.text[self.i:self.i + 1] == '"':
                key = self.parse_json_string()
            else:
                m = re.match(r"[A-Za-z_][A-Za-z0-9_]*", self.text[self.i:])
                if not m:
                    raise ValueError(f"missing object key at {self.i}: {self.text[self.i:self.i + 50]!r}")
                key = m.group(0)
                self.i += len(key)
            self._take(":")
            out[str(key)] = self.parse_value()
            if self._peek(","):
                self._take(",")
                continue
            self._take("}")
            return out


def parse_function_call(text: str, expected_name: str = "plan_shopping_search") -> dict[str, Any] | None:
    start = text.find("<start_function_call>")
    if start < 0:
        # Tolerate a model that omitted the opening control token.
        start = text.find(f"call:{expected_name}")
        if start < 0:
            return None
        text = "<start_function_call>" + text[start:]
    try:
        name, args = _CallParser(text[start:]).parse_call()
    except Exception:
        return None
    if name != expected_name or not isinstance(args, dict):
        return None
    return args


# ---------------------------------------------------------------------------
# Dataset + evaluation helpers
# ---------------------------------------------------------------------------

def read_jsonl(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    with path.open() as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def normalize_plan(args: dict[str, Any]) -> dict[str, Any]:
    def _list(v: Any) -> list[str]:
        if isinstance(v, list):
            return sorted({str(x).strip().lower() for x in v if str(x).strip()})
        if isinstance(v, str) and v.strip():
            return [v.strip().lower()]
        return []

    out: dict[str, Any] = {
        "clean_query": str(args.get("clean_query", "")).strip().lower(),
        "include": _list(args.get("include", [])),
        "exclude": _list(args.get("exclude", [])),
        "condition": str(args.get("condition", "any")).strip().lower() or "any",
        "sort": str(args.get("sort", "relevance")).strip().lower() or "relevance",
    }
    for key in ("brand", "identifier"):
        v = args.get(key)
        if isinstance(v, str) and v.strip():
            out[key] = v.strip().lower()
    for key in ("price_min", "price_max"):
        v = args.get(key)
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            out[key] = float(v)
    return out


SLOT_KEYS = ("clean_query", "include", "exclude", "brand", "identifier",
             "condition", "sort", "price_min", "price_max")


def score_plans(gold_rows: list[dict[str, Any]], pred_rows: list[dict[str, Any] | None]) -> dict[str, Any]:
    exact = 0
    tp = fp = fn = 0
    per_key = {k: {"correct": 0, "total": 0} for k in SLOT_KEYS}
    for row, pred in zip(gold_rows, pred_rows):
        gold = normalize_plan(row["messages"][-1]["tool_calls"][0]["function"]["arguments"])
        p = normalize_plan(pred) if pred else None
        if p is not None and p == gold:
            exact += 1
        for key in SLOT_KEYS:
            gv, pv = gold.get(key), (p or {}).get(key)
            # clean_query/condition/sort are always present; other slots are
            # present only when the query actually asks for them.
            g_present = gv not in (None, [], "")
            p_present = pv not in (None, [], "")
            if g_present or p_present:
                per_key[key]["total"] += 1
                if g_present and p_present and gv == pv:
                    per_key[key]["correct"] += 1
                    tp += 1
                else:
                    if p_present and pv != gv:
                        fp += 1
                    if g_present and pv != gv:
                        fn += 1
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "rows": len(gold_rows),
        "exact_match": exact / len(gold_rows) if gold_rows else 0.0,
        "slot_precision": precision,
        "slot_recall": recall,
        "slot_f1": f1,
        "per_slot": {
            k: (v["correct"] / v["total"] if v["total"] else None)
            for k, v in per_key.items()
        },
        "per_slot_counts": per_key,
    }


def eval_generate(model: Any, tokenizer: Any, eval_rows: list[dict[str, Any]], max_tokens: int = 160) -> tuple[list[dict[str, Any] | None], float]:
    from mlx_lm.generate import generate

    tpl = getattr(tokenizer, "apply_chat_template", None)
    if tpl is None:
        tpl = tokenizer._tokenizer.apply_chat_template
    preds: list[dict[str, Any] | None] = []
    t0 = time.time()
    for row in eval_rows:
        prompt = tpl(
            row["messages"][:2],
            tools=row["tools"],
            tokenize=False,
            add_generation_prompt=True,
        )
        out = generate(model, tokenizer, prompt, max_tokens=max_tokens, verbose=False)
        preds.append(parse_function_call(out))
    return preds, time.time() - t0


def print_metrics(label: str, metrics: dict[str, Any]) -> None:
    print(f"\n=== {label} ===")
    print(f"rows={metrics['rows']}  exact_match={metrics['exact_match']:.4f}  "
          f"slot_precision={metrics['slot_precision']:.4f}  "
          f"slot_recall={metrics['slot_recall']:.4f}  slot_f1={metrics['slot_f1']:.4f}")
    for k, v in metrics["per_slot"].items():
        if v is not None:
            c = metrics["per_slot_counts"][k]
            print(f"  {k:14s} {v:.4f}  ({c['correct']}/{c['total']})")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="unsloth/functiongemma-270m-it")
    ap.add_argument("--data-dir", default=str(HERE / "data"))
    ap.add_argument("--train-file", default="train.jsonl")
    ap.add_argument("--eval-file", default="eval.jsonl")
    ap.add_argument("--output-dir", default=str(HERE / "artifacts"))
    ap.add_argument("--epochs", type=float, default=3.0)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--batch-size", type=int, default=4)
    ap.add_argument("--grad-accum", type=int, default=4)
    ap.add_argument("--max-seq-length", type=int, default=1024)
    ap.add_argument("--max-tokens", type=int, default=160)
    ap.add_argument("--eval-limit", type=int, default=0, help="0 = all eval rows")
    ap.add_argument("--skip-base-eval", action="store_true")
    ap.add_argument("--skip-train", action="store_true")
    ap.add_argument("--dtype", default="float16", choices=["float16", "bfloat16", "float32"])
    ap.add_argument("--seed", type=int, default=3407)
    args = ap.parse_args()

    import torch  # noqa: F401  (imported by Unsloth; verifies the env)
    from datasets import Dataset
    from unsloth import FastModel
    from unsloth.chat_templates import train_on_responses_only
    from unsloth_zoo.mlx.trainer import MLXTrainer, MLXTrainingConfig

    data_dir = Path(args.data_dir)
    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    merged_dir = out_dir / "functiongemma-270m-shopping-merged"

    train_rows = read_jsonl(data_dir / args.train_file)
    eval_rows = read_jsonl(data_dir / args.eval_file)
    if args.eval_limit:
        eval_rows = eval_rows[:args.eval_limit]
    print(f"loaded train={len(train_rows)} eval={len(eval_rows)}")

    # Load base model and tokenizer through Unsloth.
    model, tokenizer = FastModel.from_pretrained(
        model_name=args.model,
        max_seq_length=args.max_seq_length,
        load_in_4bit=False,
        load_in_8bit=False,
        dtype=args.dtype,
    )

    tpl = getattr(tokenizer, "apply_chat_template", None)
    if tpl is None:
        tpl = tokenizer._tokenizer.apply_chat_template

    # Verify the exact FunctionGemma control tokens render on sample 0.
    sample_text = tpl(train_rows[0]["messages"], tools=train_rows[0]["tools"],
                      tokenize=False, add_generation_prompt=False)
    required_tokens = ("<start_of_turn>developer", "<start_function_declaration>",
                       "<start_function_call>", "<escape>")
    missing = [t for t in required_tokens if t not in sample_text]
    if missing:
        raise RuntimeError(f"FunctionGemma template missing control tokens: {missing}")
    print("sample0 control tokens OK:", ", ".join(required_tokens))
    print("sample0 tail:", repr(sample_text[-260:]))

    # Render all rows with FunctionGemma's tools-aware chat template.
    def to_text(row: dict[str, Any]) -> dict[str, str]:
        return {"text": tpl(row["messages"], tools=row["tools"], tokenize=False,
                            add_generation_prompt=False)}

    train_ds = Dataset.from_list(train_rows).map(to_text, remove_columns=list(train_rows[0].keys()))
    print("rendered train dataset:", len(train_ds), "rows")

    if not args.skip_base_eval:
        print("running base evaluation...")
        base_preds, secs = eval_generate(model, tokenizer, eval_rows, args.max_tokens)
        base_metrics = score_plans(eval_rows, base_preds)
        print_metrics(f"BASE ({secs:.1f}s)", base_metrics)
        (out_dir / "eval_base.json").write_text(json.dumps(base_metrics, indent=2))
        with (out_dir / "eval_base_predictions.jsonl").open("w") as f:
            for r, p in zip(eval_rows, base_preds):
                f.write(json.dumps({"query": r["messages"][1]["content"], "pred": p}) + "\n")
    else:
        base_metrics = None

    if args.skip_train:
        return 0

    # Apply LoRA exactly as specified (r=16, alpha=32, dropout=0, all seven
    # projection families; no quantization on the 270M base).
    model = FastModel.get_peft_model(
        model,
        r=16,
        lora_alpha=32,
        lora_dropout=0,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj",
                        "gate_proj", "up_proj", "down_proj"],
        use_gradient_checkpointing="mlx" if hasattr(FastModel, "__module__") and "unsloth" in FastModel.__module__ else True,
        max_seq_length=args.max_seq_length,
        random_state=args.seed,
    )

    train_cfg = MLXTrainingConfig(
        output_dir=str(out_dir / "lora-checkpoints"),
        # MLXTrainingConfig defaults max_steps=60, which takes precedence over
        # num_train_epochs; -1 makes the 3-epoch schedule authoritative.
        max_steps=-1,
        per_device_train_batch_size=args.batch_size,
        gradient_accumulation_steps=args.grad_accum,
        num_train_epochs=args.epochs,
        learning_rate=args.lr,
        lr_scheduler_type="cosine",
        warmup_ratio=0.05,
        logging_steps=10,
        save_steps=0,
        max_seq_length=args.max_seq_length,
        dataset_text_field="text",
        packing=False,
        seed=args.seed,
        report_to="none",
    )
    trainer = MLXTrainer(
        model=model,
        tokenizer=tokenizer,
        train_dataset=train_ds,
        eval_dataset=None,
        dataset_text_field="text",
        max_seq_length=args.max_seq_length,
        packing=False,
        args=train_cfg,
    )
    train_on_responses_only(
        trainer,
        instruction_part="<start_of_turn>user\n",
        response_part="<start_of_turn>model\n",
    )
    print("starting training...")
    t0 = time.time()
    trainer.train()
    print(f"training finished in {time.time() - t0:.1f}s")

    # Evaluate the fine-tuned adapter on the held-out eval split.
    print("running fine-tuned evaluation...")
    ft_preds, secs = eval_generate(model, tokenizer, eval_rows, args.max_tokens)
    ft_metrics = score_plans(eval_rows, ft_preds)
    print_metrics(f"FINE-TUNED ({secs:.1f}s)", ft_metrics)
    (out_dir / "eval_finetuned.json").write_text(json.dumps(ft_metrics, indent=2))
    with (out_dir / "eval_finetuned_predictions.jsonl").open("w") as f:
        for r, p in zip(eval_rows, ft_preds):
            f.write(json.dumps({"query": r["messages"][1]["content"], "pred": p}) + "\n")
    if base_metrics:
        delta = ft_metrics["slot_f1"] - base_metrics["slot_f1"]
        print(f"\nslot_f1 delta (fine-tuned - base): {delta:+.4f}")
        print(f"exact_match delta: {ft_metrics['exact_match'] - base_metrics['exact_match']:+.4f}")

    # Export merged 16-bit Hugging Face weights for MLC compilation.
    print(f"exporting merged 16-bit weights to {merged_dir}")
    if hasattr(model, "save_pretrained_merged"):
        model.save_pretrained_merged(str(merged_dir), tokenizer=tokenizer, save_method="merged_16bit")
    else:
        from unsloth_zoo.mlx.utils import save_pretrained_merged
        save_pretrained_merged(model, tokenizer, str(merged_dir), save_method="merged_16bit")
    print("saved:", merged_dir)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
