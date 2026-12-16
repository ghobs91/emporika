#!/usr/bin/env python3
"""Generate FunctionGemma tool-calling training data for Emporika.

The schemas below are the OpenAI-compatible projection of Emporika's real
merchant search contracts:

  * ``lib/mcp/server.ts`` / ``lib/mcp/search-tool.ts`` — ``search_products``,
    ``list_retailers`` and their argument limits (limit 1..30, condition enum,
    sort enum, PROVIDER_IDS retailers).
  * ``search/schemas.ts`` — budget bounds / currency, allowed conditions,
    included providers, hard-filter exclusions and feature hints.
  * ``lib/filters.ts`` — ``ProductFilters`` (free shipping, min rating, color,
    size, brands, exclusions) that the browser applies to returned offers.

Every row is validated with jsonschema against these exact declarations before
it is written. Invalid rows are discarded and regenerated (the loop asserts a
100% pass rate at the end).

Usage:
    python scripts/generate_training_data.py [--train 2500] [--eval 300]
"""
from __future__ import annotations

import argparse
import json
import random
import re
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"

RETAILERS = [
    "walmart",
    "bestbuy",
    "target",
    "ebay",
    "shopify",
    "etsy",
    "amazon",
    "lowes",
    "backmarket",
]

RETAILER_SURFACE = {
    "walmart": ["Walmart", "Walmart.com", "walmart"],
    "bestbuy": ["Best Buy", "BestBuy"],
    "target": ["Target", "Target.com"],
    "ebay": ["eBay", "ebay"],
    "shopify": ["Shopify", "Shopify storefronts", "Shopify merchants"],
    "etsy": ["Etsy", "Etsy.com"],
    "amazon": ["Amazon", "Amazon.com"],
    "lowes": ["Lowe's", "Lowes"],
    "backmarket": ["Back Market", "BackMarket", "backmarket"],
}

COLORS = [
    "black", "white", "red", "blue", "green", "gray", "silver",
    "gold", "pink", "purple", "brown", "beige", "navy",
]

COLOR_SURFACE = {
    "black": ["black", "blk"],
    "white": ["white"],
    "red": ["red"],
    "blue": ["blue"],
    "green": ["green"],
    "gray": ["gray", "grey"],
    "silver": ["silver"],
    "gold": ["gold"],
    "pink": ["pink"],
    "purple": ["purple"],
    "brown": ["brown"],
    "beige": ["beige", "cream"],
    "navy": ["navy", "navy blue"],
}

CONDITIONS = ["new", "used", "refurbished", "open_box", "any"]
SORTS = ["relevance", "price_low_to_high", "price_high_to_low", "rating"]
CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "JPY"]
COUNTRIES = ["US", "CA", "GB", "AU", "DE", "JP", "FR"]

# Common real-world misspellings. The user text carries the typo; the
# canonical query/feature argument carries the corrected word.
TYPO_MAP = {
    "running": "runing",
    "shoes": "shoos",
    "waterproof": "waterprof",
    "lightweight": "lightwieght",
    "headphones": "headfones",
    "monitor": "moniter",
    "backpack": "backpak",
    "jacket": "jaket",
    "sneakers": "sneekers",
    "stroller": "stroler",
    "keyboard": "keybord",
    "vacuum": "vacum",
    "mattress": "matress",
    "blender": "blendr",
    "sunglasses": "sunglases",
    "sweater": "sweater",
    "cheap": "cheep",
    "cheapest": "cheepest",
    "leather": "lether",
    "kitchen": "kitchn",
    "bottle": "bottel",
    "wireless": "wireles",
    "stainless": "stainles",
    "refurbished": "refurbished",
}

COMMON = {
    "query": {
        "type": "string",
        "minLength": 1,
        "maxLength": 300,
        "description": "Product search phrase, with price/sort/merchant words removed.",
    },
    "min_price": {
        "type": "number",
        "minimum": 0,
        "description": "Minimum price in the stated currency.",
    },
    "max_price": {
        "type": "number",
        "exclusiveMinimum": 0,
        "description": "Maximum price the shopper will pay.",
    },
    "currency": {
        "type": "string",
        "enum": CURRENCIES,
        "description": "Three-letter currency code when the shopper names one.",
    },
    "condition": {
        "type": "string",
        "enum": CONDITIONS,
        "description": "Product condition; omit unless the shopper asks for one.",
    },
    "retailers": {
        "type": "array",
        "items": {"type": "string", "enum": RETAILERS},
        "minItems": 1,
        "maxItems": 5,
        "uniqueItems": True,
        "description": "Stores the shopper named; omit to search all Emporika stores.",
    },
    "sort": {
        "type": "string",
        "enum": SORTS,
        "description": "Ordering requested by the shopper; omit for relevance.",
    },
    "limit": {
        "type": "integer",
        "minimum": 1,
        "maximum": 30,
        "description": "How many results the shopper asked for.",
    },
    "country": {
        "type": "string",
        "enum": COUNTRIES,
        "description": "Destination country if the shopper names where it ships.",
    },
    "postal_code": {
        "type": "string",
        "minLength": 2,
        "maxLength": 16,
        "description": "Postal code, only together with country.",
    },
    "details": {
        "type": "boolean",
        "description": "True only if full product details were requested.",
    },
    "brands": {
        "type": "array",
        "items": {"type": "string", "minLength": 1, "maxLength": 60},
        "minItems": 1,
        "maxItems": 5,
        "uniqueItems": True,
        "description": "Brands the shopper wants.",
    },
    "exclude_brands": {
        "type": "array",
        "items": {"type": "string", "minLength": 1, "maxLength": 60},
        "minItems": 1,
        "maxItems": 5,
        "uniqueItems": True,
        "description": "Brands the shopper refuses.",
    },
    "required_features": {
        "type": "array",
        "items": {"type": "string", "minLength": 1, "maxLength": 60},
        "minItems": 1,
        "maxItems": 10,
        "uniqueItems": True,
        "description": "Features the product must have.",
    },
    "exclusions": {
        "type": "array",
        "items": {"type": "string", "minLength": 1, "maxLength": 60},
        "minItems": 1,
        "maxItems": 10,
        "uniqueItems": True,
        "description": "Materials or attributes the product must not have.",
    },
    "color": {
        "type": "string",
        "enum": COLORS,
        "description": "Primary color requested.",
    },
    "size": {
        "type": "string",
        "minLength": 1,
        "maxLength": 20,
        "description": "Size requested (shoe/clothing/load size).",
    },
    "free_shipping": {
        "type": "boolean",
        "description": "True only when free shipping is required.",
    },
    "min_rating": {
        "type": "number",
        "minimum": 0,
        "maximum": 5,
        "description": "Minimum star rating.",
    },
}

TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "search_products",
            "description": (
                "Search Emporika's merchant catalog (Walmart, Best Buy, Target, eBay, "
                "Shopify, Etsy, Amazon, Lowe's, Back Market) for products matching a "
                "shopper's natural-language request. Extract every constraint the "
                "shopper states into its own argument; never invent constraints they "
                "did not state."
            ),
            "parameters": {
                "type": "object",
                "properties": COMMON,
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_retailers",
            "description": (
                "List the stores Emporika can currently search. Use only when the "
                "shopper asks which stores/retailers are available."
            ),
            "parameters": {
                "type": "object",
                "properties": {},
                "additionalProperties": False,
            },
        },
    },
]

TOOL_BY_NAME = {t["function"]["name"]: t["function"] for t in TOOLS}
VALIDATORS = {
    name: Draft202012Validator(tool["parameters"]) for name, tool in TOOL_BY_NAME.items()
}

DEVELOPER_PREFIX = "You are a model that can do function calling with the following functions"

# ── Product catalog ─────────────────────────────────────────────────────────
# Every entry is a real category in Emporika's catalog. `features` are drawn
# from ProductFilters feature tags / search attributes; `brands` come from the
# planner's KNOWN_BRANDS vocabulary; sizes mirror apparel / footwear / gear.
PRODUCTS: list[dict[str, Any]] = [
    {
        "noun": "running shoes",
        "features": ["waterproof", "breathable", "lightweight", "cushioned", "wide", "trail", "slip-resistant"],
        "brands": ["Nike", "Adidas", "Brooks", "Hoka", "Asics", "New Balance"],
        "colors": ["black", "white", "gray", "blue", "pink"],
        "sizes": ["7", "8", "8.5", "9", "9.5", "10", "10.5", "11", "12"],
        "audiences": ["men's", "women's", "kids'"],
    },
    {
        "noun": "nursing shoes",
        "features": ["slip-resistant", "cushioned", "lightweight", "arch support", "waterproof"],
        "brands": ["Skechers", "Hoka", "Dansko", "Brooks", "New Balance"],
        "colors": ["black", "white", "navy", "gray"],
        "sizes": ["6", "7", "8", "9", "10", "11"],
        "audiences": ["women's", "men's"],
    },
    {
        "noun": "hiking boots",
        "features": ["waterproof", "ankle support", "vibram sole", "lightweight", "insulated"],
        "brands": ["Merrell", "Salomon", "Keen", "Timberland"],
        "colors": ["brown", "black", "gray", "green"],
        "sizes": ["7", "8", "9", "10", "11", "12"],
        "audiences": ["men's", "women's"],
    },
    {
        "noun": "sneakers",
        "features": ["breathable", "slip-on", "lightweight", "cushioned"],
        "brands": ["Nike", "Adidas", "New Balance", "Vans", "Converse"],
        "colors": ["white", "black", "red", "blue", "green"],
        "sizes": ["6", "7", "8", "9", "10", "11", "12"],
        "audiences": ["men's", "women's"],
    },
    {
        "noun": "crossbody bag",
        "features": ["waterproof", "rfid-blocking", "adjustable strap", "lightweight", "crossbody"],
        "brands": ["Coach", "Fossil", "Kipling", "Baggu", "Patagonia"],
        "colors": ["black", "brown", "beige", "navy", "pink"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "laptop backpack",
        "features": ["waterproof", "anti-theft", "usb charging", "lightweight", "fits 16 inch laptop"],
        "brands": ["North Face", "Osprey", "SwissGear", "Patagonia"],
        "colors": ["black", "gray", "navy", "green"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "carry-on luggage",
        "features": ["hard shell", "spinner", "lightweight", "tsa lock", "expandable"],
        "brands": ["Away", "Samsonite", "Travelpro", "Monos"],
        "colors": ["black", "silver", "navy", "beige"],
        "sizes": ["20 inch", "22 inch", "24 inch"],
        "audiences": [],
    },
    {
        "noun": "grill accessories",
        "features": ["cast iron", "stainless steel", "dishwasher safe", "heavy duty", "nonstick"],
        "brands": ["Weber", "Traeger", "Blackstone", "Ooni"],
        "colors": ["black", "silver"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "air fryer",
        "features": ["dual basket", "dishwasher safe", "stainless steel", "compact", "digital"],
        "brands": ["Ninja", "Instant Pot", "Cosori", "Philips"],
        "colors": ["black", "white", "silver"],
        "sizes": ["4 quart", "6 quart", "8 quart"],
        "audiences": [],
    },
    {
        "noun": "cookware set",
        "features": ["nonstick", "dishwasher safe", "induction compatible", "stainless steel", "ceramic"],
        "brands": ["All-Clad", "Calphalon", "T-fal", "Caraway", "Lodge"],
        "colors": ["black", "silver", "cream"],
        "sizes": ["10 piece", "12 piece"],
        "audiences": [],
    },
    {
        "noun": "coffee maker",
        "features": ["espresso", "single serve", "programmable", "stainless steel", "burr grinder"],
        "brands": ["Breville", "De'Longhi", "Keurig", "Fellow"],
        "colors": ["black", "silver", "white"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "electric kettle",
        "features": ["stainless steel", "temperature control", "gooseneck", "cordless", "fast boil"],
        "brands": ["Fellow", "Breville", "Cosori", "Cuisinart"],
        "colors": ["black", "silver", "white"],
        "sizes": ["1 liter", "1.7 liter"],
        "audiences": [],
    },
    {
        "noun": "blender",
        "features": ["portable", "personal", "stainless steel", "quiet", "dishwasher safe"],
        "brands": ["Vitamix", "Ninja", "NutriBullet", "Blendtec"],
        "colors": ["black", "white", "red"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "4k monitor",
        "features": ["usb-c", "144hz", "hdr", "curved", "ips", "27 inch", "32 inch"],
        "brands": ["Dell", "LG", "Samsung", "ASUS", "AOC"],
        "colors": ["black", "silver"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "wireless headphones",
        "features": ["noise cancelling", "bluetooth", "over-ear", "waterproof", "long battery"],
        "brands": ["Sony", "Bose", "JBL", "Apple", "Anker"],
        "colors": ["black", "white", "silver", "blue"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "wireless earbuds",
        "features": ["noise cancelling", "waterproof", "bluetooth", "long battery", "wireless charging"],
        "brands": ["Sony", "Bose", "JBL", "Apple", "Anker"],
        "colors": ["black", "white", "blue"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "smartwatch",
        "features": ["gps", "heart rate", "waterproof", "long battery", "sleep tracking"],
        "brands": ["Apple", "Garmin", "Samsung", "Fitbit"],
        "colors": ["black", "silver", "gold", "pink"],
        "sizes": ["40mm", "44mm", "45mm"],
        "audiences": [],
    },
    {
        "noun": "mechanical keyboard",
        "features": ["hot swappable", "wireless", "rgb", "tactile", "compact"],
        "brands": ["Keychron", "Logitech", "Razer", "SteelSeries"],
        "colors": ["black", "white", "gray"],
        "sizes": ["60%", "75%", "full size"],
        "audiences": [],
    },
    {
        "noun": "gaming mouse",
        "features": ["wireless", "lightweight", "rgb", "high dpi", "programmable"],
        "brands": ["Logitech", "Razer", "SteelSeries", "Glorious"],
        "colors": ["black", "white", "pink"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "office chair",
        "features": ["ergonomic", "lumbar support", "mesh", "adjustable armrests", "seat cushion"],
        "brands": ["Herman Miller", "Steelcase", "Branch", "Flash Furniture"],
        "colors": ["black", "gray", "white"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "standing desk",
        "features": ["adjustable height", "electric", "memory preset", "wireless charging", "solid wood"],
        "brands": ["Uplift", "Fully", "Flexispot", "Vari"],
        "colors": ["black", "white", "brown"],
        "sizes": ["48 inch", "55 inch", "60 inch"],
        "audiences": [],
    },
    {
        "noun": "yoga mat",
        "features": ["non-slip", "thick", "eco-friendly", "extra long", "lightweight"],
        "brands": ["Manduka", "Lululemon", "Gaiam", "Jade"],
        "colors": ["purple", "green", "black", "blue"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "water bottle",
        "features": ["insulated", "leak proof", "stainless steel", "bpa-free", "wide mouth"],
        "brands": ["Hydro Flask", "Yeti", "Owala", "Stanley"],
        "colors": ["black", "white", "pink", "green", "blue"],
        "sizes": ["20 oz", "32 oz", "40 oz"],
        "audiences": [],
    },
    {
        "noun": "phone case",
        "features": ["magsafe", "rugged", "slim", "waterproof", "shockproof"],
        "brands": ["OtterBox", "Spigen", "Peak Design", "Apple"],
        "colors": ["black", "clear", "blue", "pink"],
        "sizes": ["iPhone 16", "iPhone 15", "Galaxy S24"],
        "audiences": [],
    },
    {
        "noun": "jeans",
        "features": ["stretch", "high rise", "straight leg", "slim fit", "organic cotton"],
        "brands": ["Levi's", "Wrangler", "Madewell", "Everlane"],
        "colors": ["blue", "black", "gray", "navy"],
        "sizes": ["28", "30", "32", "34", "36"],
        "audiences": ["men's", "women's"],
    },
    {
        "noun": "rain jacket",
        "features": ["waterproof", "windproof", "packable", "fleece lined", "reflective"],
        "brands": ["Patagonia", "Columbia", "The North Face", "Arc'teryx"],
        "colors": ["black", "yellow", "green", "blue", "red"],
        "sizes": ["S", "M", "L", "XL"],
        "audiences": ["men's", "women's"],
    },
    {
        "noun": "winter coat",
        "features": ["down", "waterproof", "hooded", "insulated", "packable"],
        "brands": ["Canada Goose", "The North Face", "Patagonia", "Columbia"],
        "colors": ["black", "navy", "green", "brown"],
        "sizes": ["S", "M", "L", "XL"],
        "audiences": ["men's", "women's"],
    },
    {
        "noun": "wedding guest dress",
        "features": ["floral", "midi", "satin", "plus size", "sleeveless"],
        "brands": ["Reformation", "Zara", "Lulus", "ASOS"],
        "colors": ["green", "blue", "pink", "red", "black"],
        "sizes": ["XS", "S", "M", "L", "XL"],
        "audiences": ["women's"],
    },
    {
        "noun": "camping tent",
        "features": ["waterproof", "4 person", "ultralight", "easy setup", "screen porch"],
        "brands": ["REI", "Coleman", "Big Agnes", "MSR"],
        "colors": ["green", "orange", "gray"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "robot vacuum",
        "features": ["self-emptying", "mop", "lidar", "quiet", "pet hair"],
        "brands": ["Roborock", "Roomba", "Shark", "Eufy"],
        "colors": ["black", "white"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "mattress",
        "features": ["memory foam", "hybrid", "firm", "cooling"],
        "brands": ["Casper", "Purple", "Saatva", "Tempur-Pedic"],
        "colors": ["white", "gray"],
        "sizes": ["twin", "full", "queen", "king"],
        "audiences": [],
    },
    {
        "noun": "stroller",
        "features": ["lightweight", "compact", "car seat compatible", "reclining", "all-terrain"],
        "brands": ["UPPAbaby", "Graco", "Chicco", "Nuna"],
        "colors": ["black", "gray", "navy"],
        "sizes": [],
        "audiences": [],
    },
    {
        "noun": "bike helmet",
        "features": ["mips", "lightweight", "vented", "adjustable", "reflective"],
        "brands": ["Giro", "Specialized", "Bell", "POC"],
        "colors": ["black", "white", "red", "blue"],
        "sizes": ["S", "M", "L"],
        "audiences": [],
    },
    {
        "noun": "dog food",
        "features": ["grain-free", "salmon", "senior", "high protein", "organic"],
        "brands": ["Blue Buffalo", "Purina", "Orijen", "Hill's"],
        "colors": [],
        "sizes": ["5 lb", "12 lb", "24 lb"],
        "audiences": [],
    },
    {
        "noun": "sofa",
        "features": ["velvet", "mid-century", "convertible", "pet friendly"],
        "brands": ["Article", "Wayfair", "West Elm", "IKEA"],
        "colors": ["gray", "beige", "green", "navy"],
        "sizes": ["loveseat", "3 seater", "sectional"],
        "audiences": [],
    },
    {
        "noun": "printer",
        "features": ["wireless", "laser", "color printing", "duplex", "airprint"],
        "brands": ["Brother", "HP", "Canon", "Epson"],
        "colors": ["black", "white"],
        "sizes": [],
        "audiences": [],
    },
]

# Implicit / semantic shopper intents. The shopper describes a need; the label
# is the deterministic structured query and feature set.
IMPLICIT_INTENTS: list[dict[str, Any]] = [
    {
        "surfaces": [
            "gift for a dad who loves grilling",
            "present for my dad who is obsessed with bbq",
            "something for father's day since he loves smoking meat",
        ],
        "args": {"query": "cast iron grill accessories", "required_features": ["cast iron"]},
    },
    {
        "surfaces": [
            "shoes for standing 12 hours on hospital floors",
            "footwear for a nurse on her feet all shift",
            "work shoes for long hospital shifts",
        ],
        "args": {"query": "slip-resistant nursing shoes", "required_features": ["slip-resistant", "arch support"]},
    },
    {
        "surfaces": [
            "something to keep my coffee hot on a long hike",
            "a bottle that keeps drinks icy at the beach all day",
            "need a flask that stays cold during summer camp",
        ],
        "args": {"query": "insulated water bottle", "required_features": ["insulated", "leak proof"]},
    },
    {
        "surfaces": [
            "my back hurts working from home all day",
            "best way to work from home without back pain",
            "need a chair for long work from home days",
        ],
        "args": {"query": "ergonomic office chair", "required_features": ["ergonomic", "lumbar support"]},
    },
    {
        "surfaces": [
            "present for a new mom",
            "gift for friends having a baby",
            "something useful for a baby shower",
        ],
        "args": {"query": "baby stroller"},
    },
    {
        "surfaces": [
            "for my apartment with no counter space",
            "cooking appliance for a tiny kitchen",
            "small fryer for one person in a dorm",
        ],
        "args": {"query": "compact air fryer", "required_features": ["compact"]},
    },
    {
        "surfaces": [
            "need music for my morning run that won't fall out",
            "earbuds for running that stay in my ears",
            "workout earbuds for the gym",
        ],
        "args": {"query": "waterproof wireless earbuds", "required_features": ["waterproof"]},
    },
    {
        "surfaces": [
            "laptop bag that won't get wet in the rain",
            "bag for my commute that protects my 16 inch laptop",
            "waterproof bag for carrying my computer",
        ],
        "args": {"query": "waterproof laptop backpack", "required_features": ["waterproof"]},
    },
    {
        "surfaces": [
            "cooking for a big family every night",
            "need pots and pans for a family of six",
            "starter cookware for my first apartment",
        ],
        "args": {"query": "dishwasher safe cookware set", "required_features": ["dishwasher safe"]},
    },
    {
        "surfaces": [
            "a birthday gift for a coffee nerd",
            "present for someone who grinds their own beans",
            "coffee setup for a espresso snob",
        ],
        "args": {"query": "burr grinder coffee maker", "required_features": ["burr grinder"]},
    },
    {
        "surfaces": [
            "clean my floors while I'm at work",
            "vacuum that runs by itself with two dogs in the house",
            "floor cleaner for pet hair I don't have to push",
        ],
        "args": {"query": "self-emptying robot vacuum", "required_features": ["self-emptying", "lidar"]},
    },
    {
        "surfaces": [
            "for my kid's first camping trip",
            "tent for a family of four going camping",
            "shelter for weekend camping in the mountains",
        ],
        "args": {"query": "waterproof camping tent", "required_features": ["waterproof"]},
    },
    {
        "surfaces": [
            "a warm jacket for Chicago winter",
            "coat for freezing weather and snow",
            "something to keep me warm in a cold commute",
        ],
        "args": {"query": "insulated winter coat", "required_features": ["insulated", "hooded"]},
    },
    {
        "surfaces": [
            "printer for my home office that works over wifi",
            "need a printer my iphone can print to",
            "wireless printer for the spare room office",
        ],
        "args": {"query": "wireless printer", "required_features": ["wireless"]},
    },
    {
        "surfaces": [
            "keeps drinks icy at the beach all day",
            "bottle that doesn't sweat on my desk",
            "insulated cup for hot tea at work",
        ],
        "args": {"query": "insulated water bottle", "required_features": ["insulated", "leak proof"]},
    },
    {
        "surfaces": [
            "shoes for a marathon runner who overpronates",
            "running shoes with lots of cushion for long runs",
            "supportive running shoes for my flat feet",
        ],
        "args": {"query": "cushioned running shoes", "required_features": ["cushioned", "wide"]},
    },
    {
        "surfaces": [
            "gift for a dad who is into smoking meat",
            "grilling set for someone who loves barbecue",
            "bbq tools for my dad's birthday",
        ],
        "args": {"query": "cast iron grill accessories", "required_features": ["cast iron"]},
    },
    {
        "surfaces": [
            "something to charge my laptop and phone at the airport",
            "wall charger for my macbook and iphone",
            "fast charger for travel",
        ],
        "args": {"query": "fast charging usb-c charger", "required_features": ["fast charging"]},
    },
    {
        "surfaces": [
            "pick me up some cheap socks for the gym",
            "workout socks that don't slide down",
            "ankle socks for running cheap",
        ],
        "args": {"query": "athletic socks", "sort": "price_low_to_high"},
    },
    {
        "surfaces": [
            "need to block noise while I sleep on planes",
            "headphones for flying that cancel engine noise",
            "something quiet for open office work",
        ],
        "args": {"query": "noise cancelling wireless headphones", "required_features": ["noise cancelling"]},
    },
    {
        "surfaces": [
            "desk setup that lets me stand while I code",
            "adjustable desk for my home office",
            "standing desk for working from home",
        ],
        "args": {"query": "electric standing desk", "required_features": ["adjustable height", "electric"]},
    },
    {
        "surfaces": [
            "gift for a friend who does yoga every morning",
            "mat for hot yoga that doesn't slip",
            "eco friendly yoga mat for my gf",
        ],
        "args": {"query": "non-slip yoga mat", "required_features": ["non-slip"]},
    },
]

# Negative constraint surface → structured exclusions / exclude_brands
EXCLUSION_SURFACES = [
    ("no leather", {"exclusions": ["leather"]}),
    ("leather-free", {"exclusions": ["leather"]}),
    ("without leather", {"exclusions": ["leather"]}),
    ("not leather", {"exclusions": ["leather"]}),
    ("vegan", {"exclusions": ["leather"]}),
    ("no polyester", {"exclusions": ["polyester"]}),
    ("polyester-free", {"exclusions": ["polyester"]}),
    ("no plastic", {"exclusions": ["plastic"]}),
    ("plastic-free", {"exclusions": ["plastic"]}),
    ("no synthetic fabric", {"exclusions": ["synthetic"]}),
    ("no wool", {"exclusions": ["wool"]}),
]
BRAND_EXCLUSION_SURFACES = [
    ("anything but {b}", "anything but {b}"),
    ("don't show me {b}", "don't show me {b}"),
    ("exclude {b}", "exclude {b}"),
    ("avoid {b}", "avoid {b}"),
    ("skip {b}", "skip {b}"),
]

SORT_SURFACES = {
    "price_low_to_high": [
        "cheapest",
        "cheapest first",
        "sort by price low to high",
        "lowest price first",
        "most affordable",
        "from low to high",
        "sort: cheapest",
    ],
    "price_high_to_low": [
        "most expensive first",
        "highest price first",
        "sort by price high to low",
        "most expensive",
    ],
    "rating": [
        "best rated",
        "highest rated first",
        "sort by rating",
        "best reviews",
    ],
    "relevance": [
        "most relevant",
        "sort by relevance",
    ],
}

PREFIXES = [
    "",
    "hey, ",
    "looking for ",
    "i need ",
    "help me find ",
    "can you find ",
    "find me ",
    "search for ",
    "shop for ",
    "I'm looking for ",
    "idk, ",
    "yo, ",
    "please find ",
    "where can I get ",
]

PRICE_SURFACES_MAX = [
    "under ${v}",
    "below ${v}",
    "less than ${v}",
    "max ${v}",
    "up to ${v} dollars",
    "no more than ${v} bucks",
    "budget is ${v}",
    "at most ${v}",
]
PRICE_SURFACES_MIN = [
    "over ${v}",
    "at least ${v}",
    "more than ${v}",
    "minimum ${v} dollars",
    "${v} or more",
    "no less than ${v}",
]
PRICE_SURFACES_RANGE = [
    "between ${min} and ${max} dollars",
    "${min} to ${max} dollars",
    "costing ${min} to ${max} dollars",
    "in the ${min} to ${max} dollar range",
]

SHIPPING_SURFACES = [
    "with free shipping",
    "free shipping only",
    "ships free",
    "with free delivery",
    "and free shipping please",
]
RATING_SURFACES = [
    "at least {v} stars",
    "rated {v} stars or higher",
    "with {v} stars or higher",
    "rated at least {v} stars",
    "{v} stars and up",
]
CONDITION_SURFACES = {
    "new": ["brand new", "new condition", "only new"],
    "used": ["used", "secondhand", "pre-owned", "preowned"],
    "refurbished": ["refurbished", "refurb", "refurbished only"],
    "open_box": ["open box", "open-box", "opened box"],
    "any": ["any condition", "whatever condition"],
}
LIMIT_SURFACES = [
    "top {n}",
    "show me the top {n}",
    "show {n} results",
    "give me the top {n}",
    "only {n} results please",
    "limit to {n} results",
]
OPENERS_IMPLICIT = [
    "{s}",
    "hey, {s}",
    "looking for {s}",
    "i need {s}",
    "help me find {s}",
    "any ideas for {s}?",
    "{s} - any suggestions?",
    "can you find {s}?",
]
LIST_RETAILER_SURFACES = [
    "which stores do you search?",
    "what retailers are available?",
    "list the stores you can shop from",
    "where can I buy from on here?",
    "which merchants do you support?",
    "what shops do you compare prices from?",
    "show me the list of retailers",
    "can you tell me which stores are available?",
    "which online stores can I search?",
    "what stores does emporika search?",
]


def apply_typo(text: str, rng: random.Random, probability: float) -> str:
    if rng.random() >= probability:
        return text
    words = text.split(" ")
    candidates = [i for i, w in enumerate(words) if w.lower() in TYPO_MAP]
    if not candidates:
        return text
    i = rng.choice(candidates)
    words[i] = TYPO_MAP[words[i].lower()]
    return " ".join(words)


def pick_subset(items: list[str], rng: random.Random, min_n: int, max_n: int) -> list[str]:
    if not items:
        return []
    n = rng.randint(min_n, max_n)
    n = min(n, len(items))
    return rng.sample(items, n)


def join_words(words: list[str], style: int) -> str:
    if not words:
        return ""
    if len(words) == 1:
        return words[0]
    # Never join distinct features with bare spaces: "mesh" + "lumbar support"
    # and the single feature "mesh lumbar support" would render identically and
    # make the expected required_features list ambiguous.
    if style % 2 == 0:
        return ", ".join(words[:-1]) + " and " + words[-1]
    return " and ".join(words)


LIST_RETAILER_CORES = [
    "which stores do you search",
    "what retailers are available",
    "list the stores you can shop from",
    "where can I buy from on here",
    "which merchants do you support",
    "what shops do you compare prices from",
    "show me the list of retailers",
    "can you tell me which stores are available",
    "which online stores can I search",
    "what stores does emporika search",
    "which retailers can you search right now",
    "what stores can I compare prices across",
]
LIST_RETAILER_PREFIXES = ["", "hey ", "quick question - ", "please tell me ", "can you tell me ", "i want to know ", "so ", "um ", "hi, ", "hello, "]
LIST_RETAILER_SUFFIXES = ["", "?", " please?", " thanks", " on emporika?"]


def list_retailer_surface(rng: random.Random) -> str:
    if rng.random() < 0.25:
        return rng.choice(LIST_RETAILER_SURFACES)
    core = rng.choice(LIST_RETAILER_CORES)
    prefix = rng.choice(LIST_RETAILER_PREFIXES)
    suffix = rng.choice(LIST_RETAILER_SUFFIXES)
    return (prefix + core + suffix).strip()


def make_list_retailers_row(rng: random.Random) -> dict[str, Any]:
    content = list_retailer_surface(rng)
    return {
        "messages": [
            {"role": "developer", "content": DEVELOPER_PREFIX},
            {"role": "user", "content": content},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "type": "function",
                        "function": {"name": "list_retailers", "arguments": {}},
                    }
                ],
            },
        ],
        "tools": TOOLS,
    }


def make_search_row(
    rng: random.Random,
    product: dict[str, Any],
    retailer_mode: str,
    *,
    eval_mode: bool = False,
) -> dict[str, Any]:
    args: dict[str, Any] = {}
    pieces: list[str] = []

    audience = rng.choice(product["audiences"]) if product["audiences"] else ""
    noun = product["noun"]
    query = f"{audience} {noun}".strip()
    args["query"] = query

    # ---- color -----------------------------------------------------------
    color = None
    available_colors = [c for c in product["colors"] if c in COLOR_SURFACE]
    if available_colors and rng.random() < 0.42:
        color = rng.choice(available_colors)
        args["color"] = color

    # ---- features --------------------------------------------------------
    features: list[str] = []
    if product["features"] and rng.random() < 0.50:
        min_n = 1
        max_n = 2
        features = pick_subset(product["features"], rng, min_n, max_n)
        args["required_features"] = features

    # ---- brand(s) --------------------------------------------------------
    brand = None
    if product["brands"] and rng.random() < 0.30:
        brand = rng.choice(product["brands"])
        args["brands"] = [brand]

    # ---- size ------------------------------------------------------------
    size = None
    if product["sizes"] and rng.random() < 0.30:
        size = rng.choice(product["sizes"])
        args["size"] = size

    # ---- negative exclusions --------------------------------------------
    exclusions: list[str] = []
    if rng.random() < 0.15:
        excl_surface, excl_args = rng.choice(EXCLUSION_SURFACES)
        exclusions = list(excl_args.get("exclusions", []))
        # avoid contradiction with selected features
        if any(e in f for f in features for e in exclusions):
            exclusions = []
        else:
            args["exclusions"] = exclusions
    excl_brand = None
    if product["brands"] and rng.random() < 0.10:
        b = rng.choice(product["brands"])
        if b != brand:
            excl_brand = b
            for tmpl in ["no {b}", "anything but {b}", "don't show me {b}", "exclude {b}"]:
                pass
            args["exclude_brands"] = [b]

    # ---- price -----------------------------------------------------------
    price_mode = rng.random()
    min_price = None
    max_price = None
    if price_mode < 0.42:
        max_price = rng.choice([20, 25, 30, 35, 40, 50, 60, 75, 80, 100, 120, 140, 150, 200, 250, 300, 400, 500, 750, 1000])
        args["max_price"] = max_price
    elif price_mode < 0.64:
        min_price = rng.choice([20, 30, 40, 50, 75, 100, 150, 200])
        args["min_price"] = min_price
    elif price_mode < 0.80:
        min_price = rng.choice([20, 30, 40, 50, 75, 100])
        max_price = min_price + rng.choice([30, 50, 75, 100, 150, 200])
        args["min_price"] = min_price
        args["max_price"] = max_price

    # ---- currency --------------------------------------------------------
    currency = None
    if "max_price" in args or "min_price" in args:
        if rng.random() < 0.10:
            currency = rng.choice(["CAD", "GBP", "EUR", "AUD"])
            args["currency"] = currency

    # ---- sort / deal-seeking --------------------------------------------
    sort = None
    free_shipping = False
    if rng.random() < 0.20:
        sort = rng.choices(
            ["price_low_to_high", "price_high_to_low", "rating", "relevance"],
            weights=[5, 1, 2, 1],
        )[0]
        args["sort"] = sort
    if rng.random() < 0.18:
        free_shipping = True
        args["free_shipping"] = True

    # ---- min rating ------------------------------------------------------
    min_rating = None
    if rng.random() < 0.12:
        min_rating = rng.choice([3.5, 4, 4.5])
        args["min_rating"] = min_rating

    # ---- condition -------------------------------------------------------
    condition = None
    if rng.random() < 0.15:
        condition = rng.choices(
            ["new", "used", "refurbished", "open_box", "any"],
            weights=[2, 2, 2, 1, 1],
        )[0]
        args["condition"] = condition

    # ---- limit -----------------------------------------------------------
    limit = None
    if rng.random() < 0.12:
        limit = rng.choice([3, 5, 10, 15, 20, 30])
        args["limit"] = limit

    # ---- retailers -------------------------------------------------------
    retailers: list[str] = []
    if retailer_mode == "single":
        retailers = [rng.choice(RETAILERS)]
    elif retailer_mode == "multi":
        n = rng.choice([2, 2, 3])
        retailers = rng.sample(RETAILERS, n)
    elif retailer_mode == "none":
        retailers = []
    else:
        raise ValueError(retailer_mode)
    if retailers:
        args["retailers"] = retailers

    # ---- country / postal code (shopify-heavy) ---------------------------
    country = None
    postal_code = None
    if "shopify" in retailers and rng.random() < 0.28:
        country = rng.choice(["CA", "GB", "AU", "DE", "JP", "FR"])
        args["country"] = country
        if rng.random() < 0.4:
            postal_code = rng.choice(["M5V 1A1", "SW1A 1AA", "2000", "10115", "150-0002", "75001"])
            args["postal_code"] = postal_code

    # ---- details ---------------------------------------------------------
    if rng.random() < 0.03:
        args["details"] = True

    # ── Render the messy natural-language surface ─────────────────────────
    prefix = rng.choice(PREFIXES)

    # Subject: audience + color + brand + features + noun
    subject_words: list[str] = []
    if audience:
        subject_words.append(audience)
    if color:
        color_word = rng.choice(COLOR_SURFACE[color])
        subject_words.append(color_word)
    brand_suffix = ""
    if brand:
        if (not audience and not color) or rng.random() < 0.5:
            brand_suffix = f" from {brand}"
        else:
            subject_words.append(brand)
    subject_words.append(noun)
    subject = " ".join(subject_words) + brand_suffix

    # Features are always rendered behind an explicit marker ("with ...",
    # "that is ...") and separated from each other, so the surface never
    # looks like a feature could be a size or a single multi-word phrase.
    feat_clause = ""
    if features:
        marker = rng.choice([" with ", " that has ", " that is ", " featuring "])
        feat_clause = marker + join_words(features, rng.randint(0, 1))

    size_clause = ""
    if size:
        size_tmpl = rng.choice([" size {s}", " in size {s}", ", size {s}"])
        size_clause = size_tmpl.format(s=size)

    excl_clause = ""
    if exclusions:
        # pick a matching surface from EXCLUSION_SURFACES whose args match
        matches = [s for s, a in EXCLUSION_SURFACES if a.get("exclusions") == exclusions]
        excl_clause = f" {rng.choice(matches)}"
    if excl_brand:
        tmpl = rng.choice([" anything but {b}", " don't show me {b}", " exclude {b}", " avoid {b}", " skip {b}"])
        excl_clause += tmpl.format(b=excl_brand)

    price_clause = ""
    if min_price is not None and max_price is not None:
        tmpl = rng.choice(PRICE_SURFACES_RANGE)
        if currency:
            tmpl = tmpl.replace("${min}", "${min} " + currency).replace("${max}", "${max} " + currency)
            price_clause = " " + tmpl.format(min=min_price, max=max_price)
        else:
            price_clause = " " + tmpl.format(min=min_price, max=max_price)
    elif max_price is not None:
        tmpl = rng.choice(PRICE_SURFACES_MAX).replace("${v}", "{v}")
        if currency:
            price_clause = " " + tmpl.format(v=f"{max_price} {currency}")
        else:
            price_clause = " " + tmpl.format(v=max_price)
    elif min_price is not None:
        tmpl = rng.choice(PRICE_SURFACES_MIN).replace("${v}", "{v}")
        if currency:
            price_clause = " " + tmpl.format(v=f"{min_price} {currency}")
        else:
            price_clause = " " + tmpl.format(v=min_price)

    extra_clauses: list[str] = []
    if free_shipping:
        extra_clauses.append(rng.choice(SHIPPING_SURFACES))
    if min_rating is not None:
        extra_clauses.append(rng.choice(RATING_SURFACES).format(v=min_rating))
    if condition:
        extra_clauses.append(rng.choice(CONDITION_SURFACES[condition]))

    sort_clause = ""
    if sort:
        sort_phrase = rng.choice(SORT_SURFACES[sort])
        if rng.random() < 0.5:
            sort_clause = " " + sort_phrase
        else:
            # put sort phrase right before the noun: "cheapest running shoes"
            subject = f"{sort_phrase} {subject}"

    limit_clause = ""
    if limit:
        limit_clause = " " + rng.choice(LIMIT_SURFACES).format(n=limit)

    merchant_clause = ""
    if retailers:
        if len(retailers) == 1:
            r = retailers[0]
            rname = rng.choice(RETAILER_SURFACE[r])
            tmpl = rng.choice([" on {r}", " from {r}", " at {r}", " via {r}"])
            merchant_clause = tmpl.format(r=rname)
        elif len(retailers) == 2:
            names = [rng.choice(RETAILER_SURFACE[r]) for r in retailers]
            tmpl = rng.choice([
                " on {a} and {b}",
                " from {a} or {b}",
                " compare {a} vs {b}",
                " check {a} and {b}",
            ])
            merchant_clause = tmpl.format(a=names[0], b=names[1])
        else:
            names = [rng.choice(RETAILER_SURFACE[r]) for r in retailers]
            tmpl = rng.choice([
                " on {a}, {b}, and {c}",
                " check {a}, {b}, and {c}",
                " compare {a}, {b} and {c}",
            ])
            merchant_clause = tmpl.format(a=names[0], b=names[1], c=names[2])

    country_clause = ""
    if country:
        country_name = {
            "US": "the US", "CA": "Canada", "GB": "the UK", "AU": "Australia",
            "DE": "Germany", "JP": "Japan", "FR": "France",
        }[country]
        country_clause = f" shipping to {country_name}"
        if postal_code:
            country_clause += f" postal code {postal_code}"

    details_clause = " and include detailed specs" if args.get("details") else ""

    # Order the pieces in a few natural ways
    order = rng.randint(0, 4)
    clauses = [
        subject + feat_clause + size_clause + excl_clause,
        price_clause.strip(),
        " ".join(extra_clauses).strip(),
        sort_clause.strip(),
        merchant_clause.strip() + country_clause + details_clause,
        limit_clause.strip(),
    ]
    if order == 0:
        body = " ".join(c for c in clauses if c)
    elif order == 1:
        body = " ".join(c for c in [subject + feat_clause + size_clause + excl_clause, *extra_clauses, price_clause.strip(), sort_clause.strip(), merchant_clause.strip() + country_clause + details_clause, limit_clause.strip()] if c)
    elif order == 2:
        body = " ".join(c for c in [sort_clause.strip(), subject + feat_clause + size_clause + excl_clause, price_clause.strip(), *extra_clauses, merchant_clause.strip() + country_clause + details_clause, limit_clause.strip()] if c)
    elif order == 3:
        # merchant first
        body = " ".join(c for c in [merchant_clause.strip() + country_clause, subject + feat_clause + size_clause + excl_clause, price_clause.strip(), *extra_clauses, sort_clause.strip(), details_clause.strip(), limit_clause.strip()] if c)
    else:
        body = " ".join(c for c in [subject + feat_clause + size_clause + excl_clause, merchant_clause.strip() + country_clause, price_clause.strip(), *extra_clauses, sort_clause.strip(), limit_clause.strip()] if c)

    content = (prefix + body).strip()
    # normalize whitespace
    content = re.sub(r"\s+", " ", content).strip()
    if not content:
        content = noun

    # Messiness: typo injection (keep it modest so a 270M model can learn it)
    content = apply_typo(content, rng, 0.16 if not eval_mode else 0.10)
    if rng.random() < 0.25:
        content = content[0].upper() + content[1:]
    if rng.random() < 0.15 and not content.endswith("?"):
        content += rng.choice(["?", "!", "."])
    if eval_mode and rng.random() < 0.1:
        content = content.replace(",", " ")

    return {
        "messages": [
            {"role": "developer", "content": DEVELOPER_PREFIX},
            {"role": "user", "content": content},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "type": "function",
                        "function": {"name": "search_products", "arguments": args},
                    }
                ],
            },
        ],
        "tools": TOOLS,
    }


def make_implicit_row(
    rng: random.Random,
    intent: dict[str, Any],
    retailer_mode: str,
    *,
    eval_mode: bool = False,
) -> dict[str, Any]:
    args: dict[str, Any] = dict(intent["args"])
    # drop non-schema helper keys
    args.pop("features_note", None)
    surface = rng.choice(intent["surfaces"])
    content = rng.choice(OPENERS_IMPLICIT).format(s=surface)

    # Add a venue mention if requested
    if retailer_mode == "single":
        r = rng.choice(RETAILERS)
        rname = rng.choice(RETAILER_SURFACE[r])
        content += rng.choice([" on {r}", " from {r}", " at {r}"]).format(r=rname)
        args["retailers"] = [r]
    elif retailer_mode == "multi":
        rs = rng.sample(RETAILERS, 2)
        names = [rng.choice(RETAILER_SURFACE[r]) for r in rs]
        content += rng.choice([" on {a} and {b}", " from {a} or {b}", " compare {a} and {b}"]).format(a=names[0], b=names[1])
        args["retailers"] = rs
    else:
        # no named retailer → omit; search all stores
        pass

    # Optional price / shipping / sort / extras, all consistent with args
    if rng.random() < 0.35 and "max_price" not in args:
        max_price = rng.choice([50, 75, 100, 150, 200, 300])
        args["max_price"] = max_price
        content += " " + rng.choice([f"under ${max_price}", f"below ${max_price}", f"max ${max_price}"])
    if rng.random() < 0.25 and "free_shipping" not in args:
        args["free_shipping"] = True
        content += " " + rng.choice(SHIPPING_SURFACES)
    if rng.random() < 0.2 and "sort" not in args:
        args["sort"] = "price_low_to_high"
        content += " cheapest"
    if rng.random() < 0.15 and "limit" not in args:
        limit = rng.choice([3, 5, 10])
        args["limit"] = limit
        content += f" top {limit}"
    if rng.random() < 0.12 and "brands" not in args and "exclude_brands" not in args:
        # explicit negative brand is rare on semantic queries
        pass

    content = apply_typo(content, rng, 0.06 if not eval_mode else 0.03)
    if rng.random() < 0.2:
        content = content[0].upper() + content[1:]
    if not content.endswith(("?", "!", ".")):
        content += rng.choice(["?", ".", ""])

    return {
        "messages": [
            {"role": "developer", "content": DEVELOPER_PREFIX},
            {"role": "user", "content": content},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "type": "function",
                        "function": {"name": "search_products", "arguments": args},
                    }
                ],
            },
        ],
        "tools": TOOLS,
    }


def validate_row(row: dict[str, Any]) -> list[str]:
    """Return a list of validation problems (empty means valid)."""
    problems: list[str] = []
    if not isinstance(row, dict):
        return ["row is not an object"]
    if set(row.keys()) != {"messages", "tools"}:
        problems.append(f"unexpected top-level keys: {sorted(row.keys())}")
    msgs = row.get("messages")
    if not isinstance(msgs, list) or len(msgs) != 3:
        problems.append("messages must be a 3-item list")
        return problems
    if msgs[0].get("role") != "developer" or msgs[0].get("content") != DEVELOPER_PREFIX:
        problems.append("first message must be developer with the required prefix")
    if msgs[1].get("role") != "user" or not isinstance(msgs[1].get("content"), str) or not msgs[1]["content"].strip():
        problems.append("second message must be a non-empty user message")
    if msgs[2].get("role") != "assistant" or not isinstance(msgs[2].get("tool_calls"), list) or not msgs[2]["tool_calls"]:
        problems.append("third message must be assistant with tool_calls")
        return problems
    if row.get("tools") != TOOLS:
        problems.append("tools array does not match canonical declarations")
    for tc in msgs[2]["tool_calls"]:
        if tc.get("type") != "function":
            problems.append("tool_call.type must be function")
            continue
        fn = tc.get("function", {})
        name = fn.get("name")
        if name not in TOOL_BY_NAME:
            problems.append(f"unknown function {name!r}")
            continue
        args = fn.get("arguments")
        if not isinstance(args, dict):
            problems.append(f"{name}: arguments must be an object")
            continue
        validator = VALIDATORS[name]
        for err in validator.iter_errors(args):
            problems.append(f"{name}: {'/'.join(str(p) for p in err.path) or '<root>'}: {err.message}")
        # semantic checks not expressible in JSON Schema
        if name == "search_products":
            q = args.get("query", "")
            if not isinstance(q, str) or not q.strip():
                problems.append("search_products: empty query")
            mn, mx = args.get("min_price"), args.get("max_price")
            if mn is not None and mx is not None and mn > mx:
                problems.append("search_products: min_price > max_price")
            if args.get("postal_code") and not args.get("country"):
                problems.append("search_products: postal_code without country")
            rs = args.get("retailers")
            if rs is not None and len(set(rs)) != len(rs):
                problems.append("search_products: duplicate retailers")
            brands = set(args.get("brands", []) or [])
            ex = set(args.get("exclude_brands", []) or [])
            if brands & ex:
                problems.append("search_products: brand both included and excluded")
        else:
            if args:
                problems.append("list_retailers: expected empty arguments object")
    return problems


def generate_dataset(
    n_train: int,
    n_eval: int,
    seed: int = 20261215,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, int]]:
    rng = random.Random(seed)
    stats = {"rejected": 0, "accepted": 0}

    def build(n: int, eval_mode: bool) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        seen_surface: set[str] = set()
        attempts = 0
        max_attempts = n * 20
        while len(rows) < n and attempts < max_attempts:
            attempts += 1
            r = rng.random()
            if r < 0.04:
                row = make_list_retailers_row(rng)
            elif r < 0.62:
                product = rng.choice(PRODUCTS)
                mode = rng.choices(["single", "multi", "none"], weights=[55, 22, 23])[0]
                row = make_search_row(rng, product, mode, eval_mode=eval_mode)
            else:
                intent = rng.choice(IMPLICIT_INTENTS)
                mode = rng.choices(["single", "multi", "none"], weights=[45, 15, 40])[0]
                row = make_implicit_row(rng, intent, mode, eval_mode=eval_mode)

            # Keep individual queries within a learnable complexity budget for a
            # 270M model: at most 5 constraint arguments besides the query.
            row_args = row["messages"][2]["tool_calls"][0]["function"]["arguments"]
            if len(row_args) > 6:
                stats["rejected"] += 1
                continue

            problems = validate_row(row)
            if problems:
                stats["rejected"] += 1
                continue

            surface = row["messages"][1]["content"]
            # avoid near-duplicate prompts; keep a balanced vocabulary
            if surface in seen_surface:
                stats["rejected"] += 1
                continue
            seen_surface.add(surface)
            rows.append(row)
            stats["accepted"] += 1
        if len(rows) < n:
            raise RuntimeError(
                f"only generated {len(rows)}/{n} valid unique rows after {attempts} attempts"
            )
        return rows

    train = build(n_train, eval_mode=False)
    eval_rows = build(n_eval, eval_mode=True)

    # Re-validate 100% of written rows (requirement: strict programmatic validation)
    for split_name, rows in (("train", train), ("eval", eval_rows)):
        for i, row in enumerate(rows):
            problems = validate_row(row)
            if problems:
                raise AssertionError(f"{split_name}[{i}] invalid after generation: {problems}")

    return train, eval_rows, stats


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    tools: dict[str, int] = {}
    retailer_counts: dict[str, int] = {}
    multi = 0
    implicitish = 0
    for row in rows:
        for tc in row["messages"][2]["tool_calls"]:
            name = tc["function"]["name"]
            tools[name] = tools.get(name, 0) + 1
            args = tc["function"]["arguments"]
            for r in args.get("retailers", []) or []:
                retailer_counts[r] = retailer_counts.get(r, 0) + 1
            if len(args.get("retailers", []) or []) > 1:
                multi += 1
    return {
        "rows": len(rows),
        "tools": tools,
        "retailers": retailer_counts,
        "multi_retailer_rows": multi,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--train", type=int, default=2500)
    ap.add_argument("--eval", type=int, default=300)
    ap.add_argument("--seed", type=int, default=20261215)
    args = ap.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    train, eval_rows, stats = generate_dataset(args.train, args.eval, args.seed)

    tools_path = DATA_DIR / "tools.json"
    tools_path.write_text(json.dumps(TOOLS, indent=2) + "\n")

    for name, rows in (("train.jsonl", train), ("eval.jsonl", eval_rows)):
        with (DATA_DIR / name).open("w") as f:
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")

    print(f"Wrote {len(train)} rows -> data/train.jsonl")
    print(f"Wrote {len(eval_rows)} rows -> data/eval.jsonl")
    print(f"Wrote {len(TOOLS)} tool declarations -> data/tools.json")
    print("Generation stats:", json.dumps(stats))
    print("Train summary:", json.dumps(summarize(train), indent=2))
    print("Eval summary:", json.dumps(summarize(eval_rows), indent=2))


if __name__ == "__main__":
    main()
