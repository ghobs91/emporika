#!/usr/bin/env python3
"""Evaluate FunctionGemma base vs fine-tuned checkpoints on data/eval.jsonl.

Runs the exact browser prompt (FunctionGemma chat template with the Emporika
merchant tools) through mlx_lm, parses the generated native function call or
JSON tool_calls payload, validates it against the tool JSON schema, and scores
exact tool-name + argument match against the held-out expected call.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path
from typing import Any

import jsonschema


# ── FunctionGemma output parsing (mirrors lib/webllm/functiongemma.ts) ──

CALL_START = "<start_function_call>"
CALL_END = "<end_function_call>"


class _Parser:
    def __init__(self, text: str, index: int):
        self.s = text
        self.i = index

    def ws(self) -> None:
        while self.i < len(self.s) and self.s[self.i] in " \t\r\n":
            self.i += 1

    def peek(self) -> str | None:
        return self.s[self.i] if self.i < len(self.s) else None

    def key(self) -> str:
        self.ws()
        start = self.i
        while self.i < len(self.s) and self.s[self.i] not in ":,{}":
            self.i += 1
        return self.s[start:self.i].strip()

    def escaped(self) -> str:
        assert self.s[self.i:self.i + len("<escape>")] == "<escape>"
        start = self.i + len("<escape>")
        end = self.s.find("<escape>", start)
        if end == -1:
            raise ValueError("unterminated <escape>")
        value = self.s[start:end]
        self.i = end + len("<escape>")
        return value

    def scalar(self, raw: str) -> Any:
        raw = raw.strip()
        if raw == "true":
            return True
        if raw == "false":
            return False
        if raw == "null":
            return None
        try:
            if re.fullmatch(r"-?\d+", raw):
                return int(raw)
            if re.fullmatch(r"-?\d+\.\d+", raw):
                return float(raw)
        except ValueError:
            pass
        return raw

    def bare(self) -> Any:
        start = self.i
        while (
            self.i < len(self.s)
            and self.s[self.i] not in ",}]"
            and self.s[self.i] != "<"
        ):
            self.i += 1
        return self.scalar(self.s[start:self.i])

    def value(self) -> Any:
        ch = self.peek()
        if ch is None:
            raise ValueError("unexpected end")
        if ch == "<":
            return self.escaped()
        if ch == "{":
            return self.obj()
        if ch == "[":
            return self.arr()
        return self.bare()

    def obj(self) -> dict[str, Any]:
        self.ws()
        if self.s[self.i] != "{":
            raise ValueError("expected {")
        self.i += 1
        out: dict[str, Any] = {}
        self.ws()
        if self.peek() == "}":
            self.i += 1
            return out
        while self.i < len(self.s):
            self.ws()
            k = self.key()
            self.ws()
            if self.peek() != ":":
                raise ValueError("expected :")
            self.i += 1
            out[k] = self.value()
            nxt = self.peek()
            if nxt == ",":
                self.i += 1
                continue
            if nxt == "}":
                self.i += 1
                return out
            raise ValueError(f"unexpected {nxt}")
        raise ValueError("unterminated object")

    def arr(self) -> list[Any]:
        self.ws()
        if self.s[self.i] != "[":
            raise ValueError("expected [")
        self.i += 1
        out: list[Any] = []
        self.ws()
        if self.peek() == "]":
            self.i += 1
            return out
        while self.i < len(self.s):
            out.append(self.value())
            nxt = self.peek()
            if nxt == ",":
                self.i += 1
                continue
            if nxt == "]":
                self.i += 1
                return out
            raise ValueError(f"unexpected {nxt}")
        raise ValueError("unterminated array")


def parse_native(raw: str) -> dict[str, Any] | None:
    start = raw.find(CALL_START)
    if start == -1:
        return None
    after = start + len(CALL_START)
    end = raw.find(CALL_END, after)
    body = raw[after:end if end != -1 else len(raw)].strip()
    if body.startswith("call:"):
        body = body[len("call:"):].strip()
    match = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*", body)
    if not match:
        return None
    name = match.group(1)
    rest = body[match.end():]
    if not rest:
        return {"name": name, "arguments": {}}
    try:
        if rest.startswith("{"):
            args = _Parser(rest, 0).obj()
        elif rest.startswith("["):
            args = _Parser(rest, 0).arr()
        else:
            args = {}
    except Exception:
        return None
    return {"name": name, "arguments": args}


def parse_json_calls(raw: str) -> list[dict[str, Any]]:
    text = raw.strip()
    if not text or text[0] not in "{[":
        return []
    try:
        parsed = json.loads(text)
    except Exception:
        return []
    candidates: list[Any] = []
    if isinstance(parsed, list):
        candidates = parsed
    elif isinstance(parsed, dict):
        if isinstance(parsed.get("tool_calls"), list):
            candidates = parsed["tool_calls"]
        elif isinstance(parsed.get("function"), dict):
            candidates = [parsed]
        elif isinstance(parsed.get("name"), str):
            candidates = [parsed]
    out: list[dict[str, Any]] = []
    for c in candidates:
        if not isinstance(c, dict):
            continue
        fn = c.get("function") if isinstance(c.get("function"), dict) else c
        name = fn.get("name")
        if not isinstance(name, str):
            continue
        args = fn.get("arguments", {})
        if isinstance(args, str):
            try:
                args = json.loads(args)
            except Exception:
                continue
        out.append({"name": name, "arguments": args})
    return out


def parse_output(raw: str) -> dict[str, Any] | None:
    candidates = []
    native = parse_native(raw)
    if native:
        candidates.append(native)
    candidates.extend(parse_json_calls(raw))
    return candidates[0] if candidates else None


def validate_call(call: dict[str, Any], tools: list[dict[str, Any]]) -> bool:
    for tool in tools:
        fn = tool.get("function", {})
        if fn.get("name") != call["name"]:
            continue
        schema = fn.get("parameters") or {"type": "object"}
        try:
            jsonschema.validate(call["arguments"], schema)
            return True
        except jsonschema.ValidationError:
            return False
    return False


def canonical(obj: Any) -> Any:
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, (int, float)):
        return float(obj)
    if isinstance(obj, list):
        # Argument arrays (features, brands, retailers, exclusions...) are
        # sets semantically: compare them independent of emitted order.
        items = [canonical(v) for v in obj]
        try:
            return sorted(items)
        except TypeError:
            return items
    if isinstance(obj, dict):
        return {k: canonical(v) for k, v in sorted(obj.items())}
    return obj


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, help="Base HF repo/path or merged model directory")
    ap.add_argument("--adapter", default="", help="Optional LoRA adapter checkpoint directory")
    ap.add_argument("--dataset", default="data/eval.jsonl")
    ap.add_argument("--limit", type=int, default=0, help="Evaluate only first N rows (0 = all)")
    ap.add_argument("--max-tokens", type=int, default=192)
    ap.add_argument("--out", default="", help="Optional JSON report path")
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--max-failures", type=int, default=25)
    args = ap.parse_args()

    from mlx_lm import generate, load

    rows = [json.loads(line) for line in Path(args.dataset).read_text().splitlines() if line.strip()]
    if args.limit > 0:
        rows = rows[:args.limit]

    print(f"Loading {args.model} ...", flush=True)
    model, tokenizer = load(args.model, adapter_path=args.adapter or None)

    total = len(rows)
    exact = 0
    parsed_ok = 0
    schema_ok = 0
    tool_ok = 0
    failures: list[dict[str, Any]] = []
    t0 = time.time()

    for idx, row in enumerate(rows):
        messages = row["messages"]
        prompt = tokenizer.apply_chat_template(
            messages[:-1],
            tools=row.get("tools"),
            add_generation_prompt=True,
            tokenize=False,
        )
        # The Gemma tokenizer prepends BOS on encode, and the template's
        # rendered string already starts with <bos>: feeding it verbatim
        # double-encodes BOS ([2, 2, ...]) and diverges from training.
        prompt = prompt.removeprefix(tokenizer.bos_token or "")
        raw = generate(
            model,
            tokenizer,
            prompt=prompt,
            max_tokens=args.max_tokens,
            verbose=False,
        )
        expected_call = messages[-1]["tool_calls"][0]["function"]
        parsed = parse_output(raw)
        ok_parse = parsed is not None
        ok_schema = bool(parsed and validate_call(parsed, row.get("tools", [])))
        ok_tool = bool(parsed and parsed["name"] == expected_call["name"])
        ok_exact = bool(
            ok_tool
            and canonical(parsed["arguments"]) == canonical(expected_call["arguments"])
        )
        parsed_ok += int(ok_parse)
        schema_ok += int(ok_schema)
        tool_ok += int(ok_tool)
        exact += int(ok_exact)
        if not ok_exact and len(failures) < args.max_failures:
            failures.append(
                {
                    "index": idx,
                    "user": messages[1]["content"],
                    "expected": expected_call,
                    "raw": raw,
                    "parsed": parsed,
                    "parse_ok": ok_parse,
                    "schema_ok": ok_schema,
                    "tool_ok": ok_tool,
                }
            )
        if (idx + 1) % 25 == 0 or idx + 1 == total:
            elapsed = time.time() - t0
            print(
                f"  [{idx + 1}/{total}] exact={exact}/{idx + 1} "
                f"({exact / (idx + 1):.1%}) parse={parsed_ok}/{idx + 1} "
                f"schema={schema_ok}/{idx + 1} elapsed={elapsed:.1f}s",
                flush=True,
            )

    elapsed = time.time() - t0
    report = {
        "model": args.model,
        "adapter": args.adapter or None,
        "dataset": args.dataset,
        "total": total,
        "exact_tool_arg_match": exact,
        "exact_accuracy": exact / total if total else 0.0,
        "parse_valid": parsed_ok,
        "schema_valid": schema_ok,
        "tool_name_match": tool_ok,
        "elapsed_s": elapsed,
        "avg_latency_ms": (elapsed / total * 1000) if total else 0.0,
        "failures": failures if not args.quiet else [],
    }
    print(json.dumps({k: v for k, v in report.items() if k != "failures"}, indent=2))
    if args.out:
        Path(args.out).write_text(json.dumps(report, indent=2))
        print(f"Wrote {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
