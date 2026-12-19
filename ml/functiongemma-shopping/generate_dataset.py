#!/usr/bin/env python3
"""Generate a validated FunctionGemma shopping-planner dataset via an OpenAI-compatible local LLM.

Runs parallel batches against an OpenAI-compatible endpoint (default: local Unsloth Studio
qwen2.5:3b on :8889), validates every row deterministically, deduplicates normalized user
queries, stratifies the holdout, and writes train/eval JSONL.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
LOG = ROOT / "logs"
CHECKPOINT = DATA / "checkpoint.jsonl"
DATA.mkdir(parents=True, exist_ok=True)
LOG.mkdir(parents=True, exist_ok=True)

TOOLS = [{
    "type": "function",
    "function": {
        "name": "plan_shopping_search",
        "description": "Decompose a natural language shopping query into normalized, retailer-agnostic search parameters.",
        "parameters": {
            "type": "object",
            "properties": {
                "clean_query": {"type": "string", "description": "Core product noun phrase for lexical and semantic catalog search, stripped of price, condition, and exclusion clauses."},
                "include": {"type": "array", "items": {"type": "string"}, "description": "Required attributes, materials, specs, or compatibility terms."},
                "exclude": {"type": "array", "items": {"type": "string"}, "description": "Explicitly excluded terms, materials, or brands (from 'no', 'not', 'without', 'non-', 'skip')."},
                "brand": {"type": "string", "description": "Explicitly requested brand name, if any."},
                "identifier": {"type": "string", "description": "Exact UPC, GTIN, ISBN, SKU, or manufacturer model number if present."},
                "condition": {"type": "string", "enum": ["any", "new", "open_box", "refurbished", "used"], "description": "Item condition preference. Default to 'any' unless specified."},
                "price_min": {"type": "number", "description": "Minimum price in USD if specified."},
                "price_max": {"type": "number", "description": "Maximum price in USD if specified."},
                "sort": {"type": "string", "enum": ["relevance", "price_asc", "price_desc", "rating"], "description": "Requested result ordering. Default to 'relevance'."},
            },
            "required": ["clean_query", "condition", "sort"],
        },
    },
}]

CATEGORIES = [
    "electronics", "pc-parts", "home-appliances", "footwear-apparel", "tools",
    "baby-kids", "kitchen", "outdoor-sports",
]
STYLES = [
    ("clean", 30), ("typo_shorthand", 30), ("negation_constraint", 20),
    ("condition_price_sort", 10), ("short_ambiguous_sku", 10),
]
STYLE_WEIGHTS = {k: w for k, w in STYLES}
CATEGORY_WEIGHTS = {k: 12.5 for k in CATEGORIES}

SYSTEM_PROMPT = """You generate synthetic shopping queries and normalized search plans for training a 270M function-calling model. Follow the user's JSON schema exactly and return only valid JSON."""
STYLE_DESC = {
    "clean": "clean natural queries with clear product + attributes",
    "typo_shorthand": "typos, lowercase shorthand, abbreviations, and price shorthand like 1.5k or u100",
    "negation_constraint": "heavy negations/constraints: no/not/without/non-/skip terms plus required attributes",
    "condition_price_sort": "condition, price bounds, and sort preferences (cheapest, best rated, under/over)",
    "short_ambiguous_sku": "short ambiguous queries or exact SKU/UPC/model-number queries",
}

PRODUCT_IDEAS = {
    "electronics": ["wireless headphones", "noise cancelling earbuds", "bluetooth speaker", "smartwatch", "4k action camera", "usb-c charger", "soundbar", "mirrorless camera", "tablet", "portable power bank", "gaming console", "smart tv", "webcam", "microphone", "wireless mouse", "mechanical keyboard", "blu-ray player", "carry-on electronics organizer", "digital voice recorder", "e-reader", "smart doorbell", "security camera", "portable projector", "dash cam"],
    "pc-parts": ["gaming laptop", "graphics card", "ryzen processor", "ddr5 ram kit", "nvme ssd", "motherboard", "power supply", "pc case", "cpu cooler", "gaming monitor", "mini pc", "thermal paste", "network switch", "wi-fi router", "external hard drive", "usb hub", "laptop dock", "case fan", "capture card", "soldering station"],
    "home-appliances": ["cordless vacuum", "robot vacuum", "air purifier", "dehumidifier", "humidifier", "stand mixer", "air fryer", "espresso machine", "electric kettle", "toaster oven", "dishwasher", "clothes dryer", "ceiling fan", "tower fan", "space heater", "microwave", "blender", "food processor", "sewing machine", "steam iron", "garment steamer", "water filter pitcher", "electric blanket", "evaporative cooler"],
    "footwear-apparel": ["running shoes", "hiking boots", "leather sneakers", "slip-on sandals", "rain jacket", "fleece hoodie", "merino wool socks", "denim jeans", "down coat", "yoga leggings", "baseball cap", "work gloves", "sports bra", "flannel shirt", "dress pants", "winter beanie", "trench coat", "trail shoes", "cycling shorts", "compression socks", "safety boots", "canvas tote bag", "swim goggles", "sun hat"],
    "tools": ["cordless drill", "circular saw", "miter saw", "impact driver", "random orbital sander", "angle grinder", "wrench set", "screwdriver set", "hammer", "toolbox", "workbench", "pipe wrench", "pliers set", "laser level", "tape measure", "stud finder", "heat gun", "jigsaw", "router table", "shop vac", "clamp set", "wire stripper", "socket set", "garden hose"],
    "baby-kids": ["convertible car seat", "stroller", "portable crib", "diaper bag", "baby monitor", "breast pump", "baby bottle set", "high chair", "toddler shoes", "building blocks", "lego set", "jigsaw puzzle", "board game", "kids bike helmet", "scooter", "play tent", "storybook set", "kids backpack", "sippy cups", "baby bath tub", "nursing pillow", "changing pad", "kids desk", "toy kitchen"],
    "kitchen": ["nonstick frying pan", "cast iron skillet", "dutch oven", "chef knife", "cutting board", "coffee grinder", "pour over kettle", "electric griddle", "rice cooker", "slow cooker", "pressure cooker", "baking sheet", "mixing bowls", "measuring cups", "spice rack", "food storage containers", "dish rack", "insulated tumbler", "wine glasses", "dinnerware set", "utensil set", "mandoline slicer", "vacuum sealer", "pizza stone"],
    "outdoor-sports": ["camping tent", "hiking backpack", "sleeping bag", "camping stove", "portable cooler", "folding chair", "hiking poles", "water bottle", "yoga mat", "dumbbell set", "resistance bands", "bicycle helmet", "bike lock", "kayak paddle", "fishing rod", "golf balls", "treadmill", "jump rope", "climbing harness", "headlamp", "binoculars", "picnic blanket", "snowshoes", "surfboard bag"],
}
STYLE_ORDER = ["clean", "typo_shorthand", "negation_constraint", "clean", "typo_shorthand", "condition_price_sort", "clean", "negation_constraint", "typo_shorthand", "short_ambiguous_sku"]

BATCH_PROMPT = """Generate exactly {n} DISTINCT shopping search rows inside a JSON object: {{"items":[ ... ]}}.
Category: {category}. Use these product ideas as seeds (invent variations, don't copy the same query): {ideas}.
Style for ALL rows in this batch: {style}.
Each item is an object with COMPACT keys:
{{"q":"realistic shopper query","cq":"core product noun phrase only","in":["required terms"],"ex":["excluded terms"],"br":"brand","id":"SKU/UPC/model"}}
Rules:
- Required keys: q, cq. Omit unset optional keys completely; never null or empty arrays.
- clean_query (cq) is ONLY the core product phrase: strip price, condition, sort, retailer, and exclusion clauses.
- Include the query's condition, price, sort, and negative wording in q when the style asks for them; the trainer derives those plan fields deterministically.
- Negations ("no X", "not X", "without X", "non-X", "skip X") go ONLY in ex as clean terms; never put negated terms in in or cq.
- in = required attributes/materials/specs/compatibility terms. ex = explicitly excluded terms.
- br = explicit brand only if the query names a brand. id = exact UPC/GTIN/ISBN/SKU/model number only if it literally appears in q.
- Never invent brands or ids, never repeat a product or query, never output retailer names.
- Format examples (never copy these queries): {{"q":"no leather running shoes size 10","cq":"running shoes","in":["size 10"],"ex":["leather"]}} and {{"q":"used wh1000xm5 headphones not refurbished","cq":"headphones","id":"WH1000XM5","ex":["refurbished"]}}.
Return ONLY that JSON object with exactly {n} distinct items, no markdown."""
NEGATION_RE = re.compile(
    r"\b(?:no|not|without|skip|excluding|except)\s+([a-z0-9][a-z0-9 /\-]{1,40})"
    r"|\bnon(?:-\s*|\s+)([a-z0-9][a-z0-9/\-]{1,40})",
    re.I,
)
PRICE_RE = re.compile(r"(?:\$|\bunder\b|\bbelow\b|\bover\b|\babove\b|\bu\d|\b\d+(?:\.\d+)?k\b)", re.I)
SORT_WORDS = re.compile(r"\b(cheapest|lowest\s+price|most\s+expensive|highest\s+price|top\s+rated|best\s+rated|sort\s+by)\b", re.I)
CONDITION_SYNONYMS = {
    "any": "any", "new": "new", "sealed": "new", "bnib": "new",
    "open_box": "open_box", "open box": "open_box", "openbox": "open_box", "ob": "open_box",
    "refurbished": "refurbished", "renewed": "refurbished", "refurb": "refurbished",
    "certified refurbished": "refurbished",
    "used": "used", "pre-owned": "used", "preowned": "used", "secondhand": "used",
}


def norm_key(q: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9$% ]+", " ", q.lower())).strip()


def call_llm(endpoint: str, model: str, api_key: str | None, messages: list[dict], max_tokens: int = 4096, temperature: float = 0.9) -> str:
    payload = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "top_p": 0.95,
        "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
        "chat_template_kwargs": {"enable_thinking": False},
    }
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    req = urllib.request.Request(endpoint.rstrip("/") + "/chat/completions", data=json.dumps(payload).encode(), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=180) as resp:
        data = json.loads(resp.read().decode())
    return data["choices"][0]["message"]["content"]


def extract_array(text: str) -> list[dict]:
    text = text.strip()
    text = re.sub(r"^```(?:json)?\s*", "", text)
    text = re.sub(r"\s*```$", "", text)
    try:
        obj = json.loads(text)
    except Exception:
        start = text.find("["); end = text.rfind("]")
        if start == -1 or end == -1: return []
        try:
            obj = json.loads(text[start:end+1])
        except Exception:
            return []
    if isinstance(obj, dict):
        for key in ("rows", "items", "data", "queries", "query_array", "results"):
            if isinstance(obj.get(key), list):
                return [x for x in obj[key] if isinstance(x, dict)]
        for val in obj.values():
            if isinstance(val, list) and all(isinstance(x, dict) for x in val):
                return val
        return []
    return [x for x in obj if isinstance(x, dict)] if isinstance(obj, list) else []


def _clean_terms(val: Any) -> list[str] | None:
    if val is None:
        return None
    if isinstance(val, str):
        val = re.split(r"[;,]", val)
    if not isinstance(val, list):
        return None
    out: list[str] = []
    for item in val:
        if item is None:
            continue
        if not isinstance(item, str):
            return None
        s = re.sub(r"\s+", " ", item.strip().lower()).strip(" .,-")
        if not s or s in {"none", "n/a", "na", "any", "null", "all"}:
            continue
        if s.startswith(("no ", "not ", "without ", "non-", "non ")):
            continue
        if s not in out:
            out.append(s)
    return out


def _clean_price(val: Any) -> tuple[float | int | None, bool]:
    if val is None:
        return None, True
    if isinstance(val, bool):
        return None, False
    if isinstance(val, (int, float)):
        v = float(val)
        if not (0 < v < 1_000_000):
            return None, True
        return (int(v) if v.is_integer() else v), True
    if isinstance(val, str):
        s = val.strip().lower().replace(",", "")
        s = re.sub(r"^(?:under|below|less than|over|above|at least|from|to|up to|max|min)\s+", "", s)
        s = s.replace("$", "").strip()
        if not s:
            return None, True
        m = re.match(r"^(\d+(?:\.\d+)?)\s*k$", s)
        if m:
            v = float(m.group(1)) * 1000
        else:
            try:
                v = float(s)
            except ValueError:
                return None, True
        if not (0 < v < 1_000_000):
            return None, True
        return (int(v) if v.is_integer() else v), True
    return None, False


def normalize_args(raw: Any) -> dict | None:
    if not isinstance(raw, dict):
        return None
    args: dict[str, Any] = {}
    cq = raw.get("clean_query")
    if not isinstance(cq, str) or not cq.strip():
        return None
    args["clean_query"] = re.sub(r"\s+", " ", cq.strip())

    cond = raw.get("condition", "any")
    if not isinstance(cond, str):
        cond = "any"
    ckey = cond.strip().lower().replace("-", " ")
    cond = CONDITION_SYNONYMS.get(ckey, CONDITION_SYNONYMS.get(ckey.replace(" ", "_"), "any"))
    if cond not in {"any", "new", "open_box", "refurbished", "used"}:
        cond = "any"
    args["condition"] = cond

    sort = raw.get("sort", "relevance")
    if not isinstance(sort, str):
        sort = "relevance"
    skey = sort.strip().lower().replace(" ", "_")
    sort_map = {
        "relevance": "relevance", "price_asc": "price_asc", "price_low_to_high": "price_asc",
        "price_ascending": "price_asc", "price_desc": "price_desc", "price_high_to_low": "price_desc",
        "price_descending": "price_desc", "rating": "rating", "best_rating": "rating",
    }
    args["sort"] = sort_map.get(skey, "relevance")

    inc = _clean_terms(raw.get("include"))
    if inc:
        if len(inc) > 10:
            return None
        args["include"] = inc
    exc = _clean_terms(raw.get("exclude"))
    if exc:
        if len(exc) > 10:
            return None
        args["exclude"] = exc

    for key, src in (("brand", "brand"), ("identifier", "identifier")):
        if src in raw and raw[src] is not None:
            if not isinstance(raw[src], str):
                continue
            s = raw[src].strip().strip(".,;")
            if not s or s.lower() in {"any", "none", "no", "n/a", "na", "null", "unknown"}:
                continue
            if len(s) > 80:
                continue
            args[key] = s

    pmin, ok1 = _clean_price(raw.get("price_min"))
    pmax, ok2 = _clean_price(raw.get("price_max"))
    if not (ok1 and ok2):
        return None
    # Some models put a single bound in price_min; map it to price_max if only max-like clue.
    if pmin is not None and pmax is None:
        args["price_min"] = pmin
    if pmax is not None:
        args["price_max"] = pmax
    if "price_min" in args and "price_max" in args and args["price_min"] > args["price_max"]:
        return None
    return args


def detect_condition(q: str) -> str:
    # Ignore negated condition words ("used ... not refurbished" is used,
    # "new but not sealed" is new, "not refurbished" is any).
    positive = NEGATION_RE.sub(" ", q)
    if re.search(r"\b(?:open\s*box|openbox|\bob\b)\b", positive, re.I):
        return "open_box"
    if re.search(r"\b(?:certified\s+)?(?:refurbished|renewed|refurb)\b", positive, re.I):
        return "refurbished"
    if re.search(r"\b(?:used|pre-?owned|secondhand|second-hand)\b", positive, re.I):
        return "used"
    if re.search(r"\b(?:sealed|bnib|brand\s+new|factory\s+new)\b", positive, re.I):
        return "new"
    if re.search(r"(?<!new balance )\bnew\b(?!\s+balance\b)", positive, re.I):
        return "new"
    return "any"


def detect_sort(q: str) -> str:
    if re.search(r"\b(?:cheapest|lowest\s+price|lowest|price\s+low\s+to\s+high)\b", q, re.I):
        return "price_asc"
    if re.search(r"\b(?:most\s+expensive|highest\s+price|price\s+high\s+to\s+low)\b", q, re.I):
        return "price_desc"
    if re.search(r"\b(?:best\s+rated|top\s+rated|highest\s+rated|best\s+rating|top\s+rating)\b", q, re.I):
        return "rating"
    return "relevance"


def parse_price_bounds(q: str) -> tuple[float | int | None, float | int | None, bool]:
    """Return (min, max, has_price_cue). Handles $, under/over/between and k shorthand."""
    ql = q.lower().replace(",", "")
    def num(s: str):
        s = s.strip().lstrip("$")
        m = re.match(r"^(\d+(?:\.\d+)?)\s*k$", s)
        if m: return float(m.group(1)) * 1000
        try: return float(s)
        except ValueError: return None
    has = bool(re.search(r"(?:\$|\b(?:under|below|less\s+than|no\s+more\s+than|over|above|at\s+least|between|from|up\s+to|max|min)\s*\$?\s*\d|\bu\s*\$?\d|\b\d+(?:\.\d+)?k\b)", ql))
    pmin = pmax = None
    m = re.search(r"\bbetween\s*\$?\s*(\d+(?:\.\d+)?k?)\s*(?:and|to|-)\s*\$?\s*(\d+(?:\.\d+)?k?)", ql)
    if m:
        pmin, pmax = num(m.group(1)), num(m.group(2))
    else:
        m = re.search(r"(?:\bunder|\bbelow|\bless\s+than|\bno\s+more\s+than|\bup\s+to|\bmax(?:imum)?|\bu)\s*\$?\s*(\d+(?:\.\d+)?k?)", ql) or re.search(r"\$\s*(\d+(?:\.\d+)?k?)\s*(?:or\s+less|max)", ql)
        if m: pmax = num(m.group(1))
        m = re.search(r"(?:\bover|\babove|\bat\s+least|\bmin(?:imum)?)\s*\$?\s*(\d+(?:\.\d+)?k?)", ql)
        if m: pmin = num(m.group(1))
        m = re.search(r"\$\s*(\d+(?:\.\d+)?k?)\s*(?:-|to)\s*\$?\s*(\d+(?:\.\d+)?k?)", ql)
        if m: pmin, pmax = num(m.group(1)), num(m.group(2))
    if pmin is not None and pmax is not None and pmin > pmax:
        pmin, pmax = pmax, pmin
    return pmin, pmax, has


def neg_tails(q: str) -> list[str]:
    return [(m.group(1) or m.group(2) or "").lower() for m in NEGATION_RE.finditer(q)]


def has_negation(q: str) -> bool:
    return bool(NEGATION_RE.search(q))


def repair_plan(q: str, args: dict) -> dict:
    # Condition and sort are deterministic properties of the query; the 3B
    # generator frequently invents both when none were stated.
    args["condition"] = detect_condition(q)
    args["sort"] = detect_sort(q)

    # Prices: only trust them when the query actually states a price cue; parse the
    # cue directly so "u100"/"1.5k"/"under $150" are exact.
    pmin, pmax, has_cue = parse_price_bounds(q)
    args.pop("price_min", None)
    args.pop("price_max", None)
    if has_cue:
        if pmin is not None: args["price_min"] = pmin
        if pmax is not None: args["price_max"] = pmax
    if "price_min" in args and "price_max" in args and args["price_min"] > args["price_max"]:
        return None

    # Identifier must actually occur in the query, otherwise drop the hallucinated field.
    if "identifier" in args:
        ident = re.sub(r"[^a-z0-9]", "", args["identifier"].lower())
        qn = re.sub(r"[^a-z0-9]", "", q.lower())
        if len(ident) < 3 or ident not in qn:
            args.pop("identifier", None)
    # Brand must appear in the query; drop placeholders / hallucinated brands.
    if "brand" in args:
        b = re.sub(r"[^a-z0-9]", "", args["brand"].lower())
        qn = re.sub(r"[^a-z0-9]", "", q.lower())
        if len(b) < 2 or b not in qn:
            args.pop("brand", None)

    inc = list(args.get("include", []))
    exc = list(args.get("exclude", []))
    tails = neg_tails(q)
    # Keep only exclusions the shopper actually requested.
    exc = [e for e in exc if any(e.lower().strip() in t for t in tails)]
    # If a negation was stated but the model failed to list its term, take the
    # first content word after the negation cue (e.g. "no leather shoes" -> leather).
    # Skip price clauses and junk tails so we never invent an "exclude" word.
    if tails and not exc:
        skip_first = {"more", "less", "than", "too", "very", "really", "made", "with", "of",
                      "over", "under", "higher", "lower", "cheaper", "larger", "smaller", "bigger"}
        for t in tails:
            if re.search(r"[\d$]", t):
                continue
            words = re.findall(r"[a-z0-9][a-z0-9\-]+", t.lower())
            words = [w for w in words if w not in {"the", "a", "an", "any", "size", "with", "for", "and"}]
            if words and words[0] not in skip_first:
                exc.append(words[0])
                break
    exc = list(dict.fromkeys([e.strip().lower() for e in exc if e.strip()]))
    if len(exc) > 10:
        exc = exc[:10]

    cq = args["clean_query"]
    # Anything the query explicitly negates must not stay in include/clean_query.
    for term in exc:
        tl = term.lower().strip()
        if not tl:
            continue
        cq = re.sub(rf"(?i)\b{re.escape(tl)}\b", "", cq)
        inc = [x for x in inc if x.lower() != tl and not re.search(rf"(?i)\b{re.escape(tl)}\b", x)]
    # If a negated phrase appears in include, move that term over.
    for t in tails:
        for x in list(inc):
            xl = x.lower()
            if xl and xl in t and xl not in [e.lower() for e in exc]:
                inc = [y for y in inc if y != x]
                exc.append(xl)
    # Keep only include terms supported by the query text (at least one content token).
    q_words = set(re.findall(r"[a-z0-9]+", q.lower()))
    kept_inc = []
    for x in inc:
        toks = [w for w in re.findall(r"[a-z0-9]+", x.lower()) if len(w) > 1]
        if not toks or any(w in q_words for w in toks):
            kept_inc.append(x)
    inc = list(dict.fromkeys(kept_inc))

    cq = re.sub(r"\b(?:no|not|without|skip|excluding|except)\b", " ", cq, flags=re.I)
    cq = re.sub(r"\s+", " ", cq).strip(" ,;-")
    if not cq:
        return None
    args["clean_query"] = cq
    if inc: args["include"] = inc
    else: args.pop("include", None)
    if exc: args["exclude"] = exc
    else: args.pop("exclude", None)
    return args


def validate_row(query: Any, raw_args: Any) -> tuple[dict | None, str | None]:
    if not isinstance(query, str):
        return None, "query-not-string"
    q = re.sub(r"\s+", " ", query.strip())
    if not (2 <= len(q) <= 240):
        return None, "query-length"
    args = normalize_args(raw_args)
    if args is None:
        return None, "args-invalid"
    args = repair_plan(q, args)
    if args is None:
        return None, "repair-empty"
    cq = args["clean_query"]
    if len(cq) < 2 or len(cq) > 160 or not re.search(r"[a-z0-9]", cq, re.I):
        return None, "clean-query-invalid"
    # No negations left in clean_query or include.
    if re.search(r"\b(?:no|not|without|non[- ]|skip)\b", cq, re.I):
        return None, "negation-in-clean-query"
    for term in args.get("include", []):
        if re.search(r"^(?:no|not|without|non[- ]|skip)\b", term, re.I):
            return None, "negation-in-include"
    # Excluded terms must not appear in clean_query or include.
    cq_l = cq.lower()
    inc_l = [x.lower() for x in args.get("include", [])]
    for term in args.get("exclude", []):
        tl = term.lower()
        if tl and (re.search(rf"\b{re.escape(tl)}\b", cq_l) or any(tl == x or tl in x.split() for x in inc_l)):
            return None, "exclude-overlap"
    # Identifier should appear in the query (for SKU/upc/model rows).
    if "identifier" in args:
        ident = re.sub(r"[^a-z0-9]", "", args["identifier"].lower())
        qn = re.sub(r"[^a-z0-9]", "", q.lower())
        if len(ident) < 3 or ident not in qn:
            return None, "identifier-not-in-query"
    # 12-14 digit UPC/GTIN in query must be captured as identifier.
    gtin = re.search(r"\b\d{12,14}\b", q)
    if gtin and args.get("identifier", "") != gtin.group(0):
        return None, "missing-gtin-identifier"
    # Price/condition/sort clauses must not remain in clean_query.
    if PRICE_RE.search(cq) or SORT_WORDS.search(cq):
        return None, "clause-in-clean-query"
    if re.search(r"\b(?:under|below|over|above|between)\s*\$?\s*\d", cq, re.I):
        return None, "price-clause-in-clean-query"
    # If query has an explicit negation, exclude should not be empty.
    if has_negation(q) and not args.get("exclude"):
        return None, "missing-exclusion"
    # Condition must reflect the query's non-negated condition phrase (e.g.
    # "used ... not refurbished" is used, not refurbished).
    if args["condition"] != detect_condition(q):
        return None, "condition-mismatch"

    row = {
        "tools": TOOLS,
        "messages": [
            {"role": "developer", "content": "You are a model that can do function calling with the following functions"},
            {"role": "user", "content": q},
            {"role": "assistant", "tool_calls": [{"type": "function", "function": {"name": "plan_shopping_search", "arguments": args}}]},
        ],
    }
    row["_category"] = ""
    row["_style"] = ""
    return row, None


def worker_batch(args_tuple: tuple) -> tuple[list[dict], list[str]]:
    idx, endpoint, model, api_key, n, cats, styles, temperature = args_tuple
    category = cats[0] if cats else "electronics"
    style_key = styles[0][0] if styles else "clean"
    ideas_pool = PRODUCT_IDEAS.get(category, PRODUCT_IDEAS["electronics"])
    ideas = random.sample(ideas_pool, k=min(len(ideas_pool), max(10, min(n, 16))))
    style_str = f"{STYLE_DESC.get(style_key, style_key)} — all {n} rows must follow this style"
    prompt = BATCH_PROMPT.format(n=n, category=category, ideas="; ".join(ideas), style=style_str)
    messages = [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": prompt}]
    last_err = None
    for attempt in range(3):
        try:
            content = call_llm(endpoint, model, api_key, messages, max_tokens=min(4096, 180 + n * 120), temperature=temperature + attempt * 0.05)
            items = extract_array(content)
            good, bad = [], []
            for item in items[:n + 4]:
                if not isinstance(item, dict): continue
                if "q" in item and "args" not in item and "arguments" not in item:
                    q = item.get("q")
                    raw_args = {
                        "clean_query": item.get("cq"),
                        "include": item.get("in"),
                        "exclude": item.get("ex"),
                        "brand": item.get("br"),
                        "identifier": item.get("id"),
                        "condition": item.get("cd", "any"),
                        "price_min": item.get("mn"),
                        "price_max": item.get("mx"),
                        "sort": item.get("so", "relevance"),
                    }
                else:
                    q = item.get("query")
                    raw_args = item.get("args", item.get("arguments"))
                row, err = validate_row(q, raw_args)
                if row is not None:
                    row["_category"] = category
                    row["_requested_style"] = style_key
                    good.append(row)
                elif err:
                    bad.append(f"b{idx}:{err}")
                    if os.environ.get("DEBUG_GEN") and err in {"condition-mismatch", "missing-exclusion", "exclude-overlap", "clause-in-clean-query"}:
                        print(f"[debug] {err}: q={q!r} cond={raw_args.get('condition')!r} ex={raw_args.get('exclude')!r}", file=sys.stderr)
            if good:
                return good, bad
            last_err = f"no valid rows (items={len(items)})"
        except Exception as e:
            last_err = repr(e)
            time.sleep(1 + attempt)
    return [], [f"b{idx}:failed:{last_err}"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--endpoint", default=os.environ.get("LLM_ENDPOINT", "http://127.0.0.1:8889/v1"))
    ap.add_argument("--model", default=os.environ.get("LLM_MODEL", "ollama/qwen2.5:3b"))
    ap.add_argument("--api-key", default=os.environ.get("LLM_API_KEY") or os.environ.get("OPENAI_API_KEY"))
    ap.add_argument("--target", type=int, default=5000)
    ap.add_argument("--eval-size", type=int, default=250)
    ap.add_argument("--batch-size", type=int, default=18)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--max-batches", type=int, default=600)
    ap.add_argument("--seed", type=int, default=3407)
    ap.add_argument("--temperatures", default="0.9,1.0,1.1")
    ap.add_argument("--endpoints", default="", help="Optional comma-separated URL|MODEL pairs for parallel servers")
    opts = ap.parse_args()

    random.seed(opts.seed)
    temps = [float(x) for x in opts.temperatures.split(",")]
    if opts.endpoints.strip():
        endpoints = []
        pairs = [p.strip() for p in opts.endpoints.split(",") if p.strip()]
        for pair in pairs:
            parts = [x.strip() for x in pair.split("|")]
            url = parts[0]
            model = parts[1] if len(parts) > 1 and parts[1] else opts.model
            key = parts[2] if len(parts) > 2 and parts[2] else (opts.api_key if (len(pairs) == 1 or model.startswith("Qwen4")) else None)
            endpoints.append((url, model, key))
    else:
        endpoints = [(opts.endpoint, opts.model, opts.api_key)]
    rows: list[dict] = []
    seen: set[str] = set()
    errors: Counter[str] = Counter()
    started = time.time()
    if CHECKPOINT.exists():
        for line in CHECKPOINT.read_text().splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
                key = norm_key(row["messages"][1]["content"])
            except Exception:
                continue
            if key in seen:
                continue
            seen.add(key)
            rows.append(row)
        print(f"[gen] resumed {len(rows)} rows from checkpoint", flush=True)

    style_names = [s for s, _ in STYLES]
    style_weights = [w for _, w in STYLES]

    def make_batch(i: int):
        rng = random.Random(opts.seed * 1000003 + i * 7919)
        category = rng.choice(CATEGORIES)
        style = rng.choices(style_names, weights=style_weights, k=1)[0]
        url, model, key = endpoints[i % len(endpoints)]
        return (i, url, model, key, opts.batch_size, [category], [(style, opts.batch_size)], temps[i % len(temps)])

    ex = concurrent.futures.ThreadPoolExecutor(max_workers=opts.workers)
    next_i = 0
    pending = set()
    for _ in range(min(opts.workers * 2, opts.max_batches)):
        pending.add(ex.submit(worker_batch, make_batch(next_i)))
        next_i += 1
    try:
        while pending and len(rows) < opts.target:
            done, pending = concurrent.futures.wait(pending, return_when=concurrent.futures.FIRST_COMPLETED)
            for fut in done:
                good, bad = fut.result()
                for b in bad:
                    errors[b.split(":", 2)[-1]] += 1
                for row in good:
                    key = norm_key(row["messages"][1]["content"])
                    if key in seen:
                        errors["duplicate"] += 1
                        continue
                    seen.add(key)
                    rows.append(row)
                    with CHECKPOINT.open("a") as checkpoint_file:
                        checkpoint_file.write(json.dumps(row, ensure_ascii=False) + "\n")
                    if len(rows) >= opts.target:
                        break
                if len(rows) < opts.target and next_i < opts.max_batches:
                    pending.add(ex.submit(worker_batch, make_batch(next_i)))
                    next_i += 1
            if len(rows) % 100 < 10 or next_i % 30 == 0:
                print(f"[gen] valid={len(rows)}/{opts.target} batches={next_i} errors={dict(errors.most_common(5))} elapsed={time.time()-started:.1f}s", flush=True)
    finally:
        for f in pending:
            f.cancel()
        ex.shutdown(wait=False, cancel_futures=True)

    print(f"[gen] collected {len(rows)} valid rows; errors={dict(errors.most_common(12))}", flush=True)
    if len(rows) < opts.target:
        print(f"ERROR: only {len(rows)} rows", file=sys.stderr)
        return 1
    rows = rows[:opts.target]

    # Normalize category/style labels deterministically: classify from query text + plan.
    def classify(row: dict) -> tuple[str, str]:
        q = row["messages"][1]["content"].lower()
        a = row["messages"][2]["tool_calls"][0]["function"]["arguments"]
        text = " ".join([q, a.get("clean_query", ""), " ".join(a.get("include", []))])
        rules = [
            ("pc-parts", r"rtx|gpu|cpu|ram|ddr|ssd|nvme|motherboard|psu|case|keyboard|mouse|laptop|monitor"),
            ("electronics", r"headphone|earbud|speaker|phone|tv|television|camera|tablet|charger|smartwatch|cable|console|soundbar"),
            ("home-appliances", r"vacuum|refrigerator|fridge|washer|dryer|dishwasher|air purifier|fan|heater|microwave|blender|humidifier|dehumidifier|iron"),
            ("footwear-apparel", r"shoe|sneaker|boot|sandal|jacket|hoodie|shirt|jeans|dress|pants|socks|hat|coat|leggings"),
            ("tools", r"drill|saw|wrench|screwdriver|hammer|toolbox|sander|grinder|router|workbench|pliers|level|tape measure"),
            ("baby-kids", r"stroller|car seat|crib|diaper|bottle|toy|lego|puzzle|baby|toddler|kids"),
            ("kitchen", r"pan|pot|knife|blender|mixer|coffee|espresso|kettle|toaster|oven|air fryer|cookware|cutting board|mug"),
            ("outdoor-sports", r"tent|backpack|hiking|camping|bike|bicycle|kayak|sleeping bag|cooler|fishing|golf|yoga|dumbbell|treadmill"),
        ]
        cat = next((c for c, pat in rules if re.search(pat, text)), "electronics")
        if "identifier" in a or len(q.split()) <= 3:
            style = "short_ambiguous_sku"
        elif a.get("exclude"):
            style = "negation_constraint"
        elif "price_min" in a or "price_max" in a or a.get("condition", "any") != "any" or a.get("sort", "relevance") != "relevance":
            style = "condition_price_sort"
        elif re.search(r"\b(?:u\d|k\b|[a-z]{1,3}\d{2,}|[0-9]\.[0-9])", q) or len(q.split()) <= 4:
            style = "typo_shorthand"
        else:
            style = "clean"
        return cat, style

    for r in rows:
        cat, style = classify(r)
        r["_category"] = r.get("_category") or cat
        req = r.get("_requested_style")
        r["_style"] = req if req in {"clean", "typo_shorthand", "negation_constraint", "condition_price_sort", "short_ambiguous_sku"} else style

    # Stratified holdout: 250 rows across category x style as evenly as available.
    by_stratum: dict[tuple[str, str], list[int]] = defaultdict(list)
    for i, r in enumerate(rows):
        by_stratum[(r["_category"], r["_style"])].append(i)
    rng = random.Random(opts.seed)
    for key in by_stratum:
        rng.shuffle(by_stratum[key])
    eval_idx: list[int] = []
    strata = sorted(by_stratum, key=lambda k: (-len(by_stratum[k]), k))
    # Round-robin pick from all strata until eval size reached.
    while len(eval_idx) < opts.eval_size:
        progressed = False
        for key in strata:
            if by_stratum[key] and len(eval_idx) < opts.eval_size:
                eval_idx.append(by_stratum[key].pop())
                progressed = True
        if not progressed:
            break
    if len(eval_idx) < opts.eval_size:
        print(f"ERROR: could only stratify {len(eval_idx)} eval rows", file=sys.stderr)
        return 1
    eval_set = set(eval_idx)
    train = [r for i, r in enumerate(rows) if i not in eval_set]
    evals = [r for i, r in enumerate(rows) if i in eval_set]

    def public(r: dict) -> dict:
        return {"tools": r["tools"], "messages": r["messages"]}

    train_path = DATA / "train.jsonl"
    eval_path = DATA / "eval.jsonl"
    all_path = DATA / "shopping_queries_5k.jsonl"
    for path, items in ((train_path, train), (eval_path, evals), (all_path, rows)):
        with path.open("w") as f:
            for r in items:
                f.write(json.dumps(public(r), ensure_ascii=False) + "\n")

    stats = {
        "target": opts.target, "train": len(train), "eval": len(evals),
        "categories": dict(Counter(r["_category"] for r in rows).most_common()),
        "styles": dict(Counter(r["_style"] for r in rows).most_common()),
        "errors_dropped": dict(errors.most_common(20)),
        "elapsed_sec": round(time.time() - started, 1),
    }
    (LOG / "dataset_stats.json").write_text(json.dumps(stats, indent=2))
    print(json.dumps(stats, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    code = main()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(code)
