// ── Local model tool-call parsing & Emporika dispatch ──────────────────
//
// Supports the Qwen3 JSON tool-call syntax, Qwen3.5 XML tool-call syntax,
// and the legacy FunctionGemma syntax:
//
//   <tool_call>
//   {"name":"search_products","arguments":{"query":"running shoes","max_price":100}}
//   </tool_call>
//
//   <tool_call>
//   <function=search_products>
//   <parameter=query>running shoes</parameter>
//   <parameter=max_price>100</parameter>
//   </function>
//   </tool_call>
//
// Legacy FunctionGemma syntax remains supported for tests/training artifacts:
//
//   <start_function_call>call:search_products{max_price:100,query:<escape>running shoes<escape>}<end_function_call>
//
// This module is pure (no browser APIs) so the exact same parser/validator is
// used by the Web Worker adapter, the UI dispatch layer and Node tests.
//
// Every argument is validated against the same JSON Schema / Zod contract the
// training data was generated against (data/tools.json + scripts/generate_training_data.py).
// A call that fails validation is rejected — callers fall back to the existing
// server-side planner instead of sending guessed parameters to retailers.

import { z } from 'zod';
import type {
  ProviderId,
  SearchPlan,
  SearchRequest,
  SearchSort,
  ShopperPreferences,
} from '@/search/types';
import type { ProductFilters } from '@/lib/filters';
import {
  PLAN_SHOPPING_SEARCH_FUNCTION,
  shoppingSearchPlanSchema,
  type ShoppingSearchPlan,
} from '@/lib/queryPlanner/types';

export { FUNCTIONGEMMA_MODEL_ID } from '@/lib/queryPlanner/model';

const QWEN_ARRAY_ARGS = new Set([
  'retailers',
  'brands',
  'exclude_brands',
  'required_features',
  'exclusions',
]);
const QWEN_NUMBER_ARGS = new Set(['min_price', 'max_price', 'min_rating', 'limit']);
const QWEN_BOOLEAN_ARGS = new Set(['details', 'free_shipping']);

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY'] as const;
const CONDITIONS = ['new', 'used', 'refurbished', 'open_box', 'any'] as const;
const PROVIDER_VALUES = [
  'walmart',
  'bestbuy',
  'target',
  'ebay',
  'shopify',
  'etsy',
  'amazon',
  'lowes',
  'backmarket',
] as const satisfies readonly ProviderId[];
const SORTS = ['relevance', 'price_low_to_high', 'price_high_to_low', 'rating'] as const;
const COUNTRIES = ['US', 'CA', 'GB', 'AU', 'DE', 'JP', 'FR'] as const;
const COLORS = [
  'black', 'white', 'red', 'blue', 'green', 'gray', 'silver',
  'gold', 'pink', 'purple', 'brown', 'beige', 'navy',
] as const;

const stringList = (max: number) =>
  z
    .array(z.string().trim().min(1).max(60))
    .min(1)
    .max(max)
    .refine((items) => new Set(items).size === items.length, 'items must be unique');

export const searchProductsArgsSchema = z
  .object({
    query: z.string().trim().min(1).max(300),
    min_price: z.number().finite().nonnegative().optional(),
    max_price: z.number().finite().positive().optional(),
    currency: z.enum(CURRENCIES).optional(),
    condition: z.enum(CONDITIONS).optional(),
    retailers: z
      .array(z.enum(PROVIDER_VALUES))
      .min(1)
      .max(5)
      .refine((items) => new Set(items).size === items.length, 'retailers must be unique')
      .optional(),
    sort: z.enum(SORTS).optional(),
    limit: z.number().int().min(1).max(30).optional(),
    country: z.enum(COUNTRIES).optional(),
    postal_code: z.string().min(2).max(16).optional(),
    details: z.boolean().optional(),
    brands: stringList(5).optional(),
    exclude_brands: stringList(5).optional(),
    required_features: stringList(10).optional(),
    exclusions: stringList(10).optional(),
    color: z.enum(COLORS).optional(),
    size: z.string().trim().min(1).max(20).optional(),
    free_shipping: z.boolean().optional(),
    min_rating: z.number().finite().min(0).max(5).optional(),
  })
  .strict()
  .superRefine((args, ctx) => {
    if (
      args.min_price !== undefined &&
      args.max_price !== undefined &&
      args.min_price > args.max_price
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['min_price'],
        message: 'min_price must be less than or equal to max_price',
      });
    }
    if (args.postal_code && !args.country) {
      ctx.addIssue({
        code: 'custom',
        path: ['postal_code'],
        message: 'postal_code requires country',
      });
    }
    if (args.brands && args.exclude_brands) {
      const excluded = new Set(args.exclude_brands.map((b) => b.toLowerCase()));
      const overlap = args.brands.filter((b) => excluded.has(b.toLowerCase()));
      if (overlap.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['brands'],
          message: `brands and exclude_brands conflict: ${overlap.join(', ')}`,
        });
      }
    }
  });

export const listRetailersArgsSchema = z.object({}).strict();

export type SearchProductsArgs = z.infer<typeof searchProductsArgsSchema>;
export type FunctionGemmaToolCall =
  | { tool: 'search_products'; arguments: SearchProductsArgs }
  | { tool: 'list_retailers'; arguments: Record<string, never> }
  | { tool: 'plan_shopping_search'; arguments: ShoppingSearchPlan };

export interface ParsedFunctionCall {
  name: string;
  arguments: unknown;
}

/** Decode the two ambiguous literals the FunctionGemma template uses. */
function parseScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

class FunctionCallValueParser {
  constructor(
    private readonly input: string,
    public index: number
  ) {}

  private skipWhitespace() {
    while (this.index < this.input.length && /\s/.test(this.input[this.index])) {
      this.index += 1;
    }
  }

  private peek(): string | undefined {
    this.skipWhitespace();
    return this.input[this.index];
  }

  private readEscapedString(): string {
    const start = this.input.indexOf('<escape>', this.index);
    if (start !== this.index) {
      throw new Error('Expected <escape> string');
    }
    this.index += '<escape>'.length;
    const end = this.input.indexOf('<escape>', this.index);
    if (end === -1) throw new Error('Unterminated <escape> string');
    const value = this.input.slice(this.index, end);
    this.index = end + '<escape>'.length;
    return value;
  }

  private readKey(): string {
    const ch = this.input[this.index];
    if (ch === '<') return this.readEscapedString();
    const start = this.index;
    while (this.index < this.input.length && !/[:\s,}\]]/.test(this.input[this.index])) {
      this.index += 1;
    }
    if (start === this.index) throw new Error('Empty key');
    return this.input.slice(start, this.index);
  }

  private readBareValue(): unknown {
    const start = this.index;
    while (
      this.index < this.input.length &&
      !/[,}\]]/.test(this.input[this.index]) &&
      this.input[this.index] !== '<'
    ) {
      this.index += 1;
    }
    return parseScalar(this.input.slice(start, this.index));
  }

  parseValue(): unknown {
    const ch = this.peek();
    if (ch === undefined) throw new Error('Unexpected end of output');
    if (ch === '<') return this.readEscapedString();
    if (ch === '{') return this.parseObject();
    if (ch === '[') return this.parseArray();
    return this.readBareValue();
  }

  parseObject(): Record<string, unknown> {
    this.skipWhitespace();
    if (this.input[this.index] !== '{') throw new Error('Expected {');
    this.index += 1;
    const result: Record<string, unknown> = {};
    this.skipWhitespace();
    if (this.input[this.index] === '}') {
      this.index += 1;
      return result;
    }
    while (this.index < this.input.length) {
      this.skipWhitespace();
      const key = this.readKey();
      this.skipWhitespace();
      if (this.input[this.index] !== ':') throw new Error('Expected : after key');
      this.index += 1;
      result[key] = this.parseValue();
      const next = this.peek();
      if (next === ',') {
        this.index += 1;
        continue;
      }
      if (next === '}') {
        this.index += 1;
        return result;
      }
      throw new Error(`Unexpected token in object: ${next ?? 'EOF'}`);
    }
    throw new Error('Unterminated object');
  }

  parseArray(): unknown[] {
    this.skipWhitespace();
    if (this.input[this.index] !== '[') throw new Error('Expected [');
    this.index += 1;
    const result: unknown[] = [];
    this.skipWhitespace();
    if (this.input[this.index] === ']') {
      this.index += 1;
      return result;
    }
    while (this.index < this.input.length) {
      result.push(this.parseValue());
      const next = this.peek();
      if (next === ',') {
        this.index += 1;
        continue;
      }
      if (next === ']') {
        this.index += 1;
        return result;
      }
      throw new Error(`Unexpected token in array: ${next ?? 'EOF'}`);
    }
    throw new Error('Unterminated array');
  }
}

const CALL_START = '<start_function_call>';
const CALL_END = '<end_function_call>';

/**
 * Extract every raw FunctionGemma call from model output, tolerating missing
 * closing markers (WebLLM stop strings can swallow `<end_function_call>`).
 */
export function extractFunctionCalls(raw: string): ParsedFunctionCall[] {
  const calls: ParsedFunctionCall[] = [];
  let searchFrom = 0;

  while (true) {
    const start = raw.indexOf(CALL_START, searchFrom);
    if (start === -1) break;
    const afterStart = start + CALL_START.length;
    const end = raw.indexOf(CALL_END, afterStart);
    let body = end === -1 ? raw.slice(afterStart) : raw.slice(afterStart, end);
    body = body.trim();
    if (body.startsWith('call:')) body = body.slice('call:'.length).trim();

    const nameMatch = body.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*/);
    if (!nameMatch) {
      searchFrom = afterStart;
      continue;
    }
    const name = nameMatch[1];
    const argsStart = nameMatch[0].length;
    const first = body[argsStart];
    try {
      if (first === '{') {
        const parser = new FunctionCallValueParser(body, argsStart);
        const args = parser.parseObject();
        calls.push({ name, arguments: args });
      } else if (first === '[') {
        const parser = new FunctionCallValueParser(body, argsStart);
        calls.push({ name, arguments: parser.parseArray() });
      } else {
        calls.push({ name, arguments: {} });
      }
    } catch {
      // Malformed call — try the next marker rather than accepting garbage.
    }
    searchFrom = end === -1 ? raw.length : end + CALL_END.length;
  }

  return calls;
}

/**
 * Coerce a Qwen XML parameter value to the type declared by the tool schema.
 * The Qwen template emits scalar values verbatim and sequences as JSON.
 */
function coerceQwenValue(key: string, raw: string): unknown {
  const trimmed = raw.trim();
  if (QWEN_ARRAY_ARGS.has(key)) {
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed
            .filter((item) => item !== undefined && item !== null)
            .map((item) => (typeof item === 'string' ? item.trim() : item));
        }
      } catch {
        // Fall through to a plain list split.
      }
    }
    return trimmed
      .split(/[\n,]+/)
      .map((item) => item.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
  }
  if (QWEN_NUMBER_ARGS.has(key)) {
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : trimmed;
  }
  if (QWEN_BOOLEAN_ARGS.has(key)) {
    if (/^true$/i.test(trimmed)) return true;
    if (/^false$/i.test(trimmed)) return false;
    return trimmed;
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    try {
      const parsed = trimmed.startsWith('"') ? JSON.parse(trimmed) : trimmed.slice(1, -1);
      if (typeof parsed === 'string') return parsed;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

/**
 * Extract Qwen3.5 function calls:
 *   <tool_call><function=name><parameter=key>value</parameter></function></tool_call>
 * Tolerates a missing closing </tool_call> / </function> marker.
 */
export function extractQwenToolCalls(raw: string): ParsedFunctionCall[] {
  const calls: ParsedFunctionCall[] = [];
  const startMarker = '<tool_call>';
  const endMarker = '</tool_call>';
  let searchFrom = 0;

  while (true) {
    const start = raw.indexOf(startMarker, searchFrom);
    if (start === -1) break;
    const afterStart = start + startMarker.length;
    const end = raw.indexOf(endMarker, afterStart);
    const segment = end === -1 ? raw.slice(afterStart) : raw.slice(afterStart, end);

    const fnStart = segment.indexOf('<function=');
    if (fnStart !== -1) {
      const fnStartEnd = segment.indexOf('>', fnStart);
      if (fnStartEnd !== -1) {
        const name = segment.slice(fnStart + '<function='.length, fnStartEnd).trim();
        const afterFn = segment.slice(fnStartEnd + 1);
        const fnEnd = afterFn.indexOf('</function>');
        const body = fnEnd === -1 ? afterFn : afterFn.slice(0, fnEnd);
        const args: Record<string, unknown> = {};
        const paramRe = /<parameter=([A-Za-z_][A-Za-z0-9_]*)>([\s\S]*?)<\/parameter>/g;
        let match: RegExpExecArray | null;
        while ((match = paramRe.exec(body)) !== null) {
          const key = match[1];
          const value = match[2];
          if (value.trim() === '' || value.trim() === 'null') continue;
          args[key] = coerceQwenValue(key, value);
        }
        if (name) calls.push({ name, arguments: args });
      }
    }

    searchFrom = end === -1 ? raw.length : end + endMarker.length;
  }

  return calls;
}

/** Remove null/empty arguments and schema-invalid no-op defaults Qwen emits. */
function normalizeToolArguments(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const normalized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === undefined || value === null) continue;

    if (Array.isArray(value)) {
      const items = value
        .filter((item) => item !== undefined && item !== null)
        .map((item) => (typeof item === 'string' ? item.trim() : item))
        .filter((item) => item !== '');
      if (items.length === 0) continue;
      normalized[key] = items.every((item): item is string => typeof item === 'string')
        ? Array.from(new Set(items))
        : items;
      continue;
    }

    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) continue;
      if (QWEN_NUMBER_ARGS.has(key) && Number.isFinite(Number(trimmed))) {
        normalized[key] = Number(trimmed);
      } else if (QWEN_BOOLEAN_ARGS.has(key) && /^(?:true|false)$/i.test(trimmed)) {
        normalized[key] = /^true$/i.test(trimmed);
      } else {
        normalized[key] = trimmed;
      }
      continue;
    }

    normalized[key] = value;
  }

  if (normalized.condition === 'any') delete normalized.condition;
  for (const key of QWEN_NUMBER_ARGS) {
    if (normalized[key] === 0) delete normalized[key];
  }
  if (normalized.free_shipping === false) delete normalized.free_shipping;
  if (normalized.details === false) delete normalized.details;
  if (normalized.sort === 'relevance') delete normalized.sort;
  return normalized;
}

function jsonPayloadToToolCalls(parsed: unknown): ParsedFunctionCall[] {
  const candidates: unknown[] = [];
  if (Array.isArray(parsed)) candidates.push(...parsed);
  else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.tool_calls)) candidates.push(...obj.tool_calls);
    else if (obj.function && typeof obj.function === 'object') candidates.push(obj);
    else if (typeof obj.name === 'string') candidates.push(obj);
  }

  const calls: ParsedFunctionCall[] = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const entry = candidate as Record<string, unknown>;
    const fn =
      entry.function && typeof entry.function === 'object'
        ? (entry.function as Record<string, unknown>)
        : entry;
    if (typeof fn.name !== 'string') continue;
    let args: unknown = fn.arguments ?? {};
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch {
        continue;
      }
    }
    calls.push({ name: fn.name, arguments: args });
  }
  return calls;
}

/** Balanced JSON object snippets, so `<tool_call>{...}</tool_call>` parses too. */
function extractJsonObjectSnippets(raw: string): string[] {
  const snippets: string[] = [];
  let index = 0;
  while (index < raw.length) {
    const start = raw.indexOf('{', index);
    if (start === -1) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let cursor = start; cursor < raw.length; cursor += 1) {
      const ch = raw[cursor];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = cursor;
          break;
        }
      }
    }
    if (end === -1) {
      index = start + 1;
    } else {
      snippets.push(raw.slice(start, end + 1));
      index = end + 1;
    }
  }
  return snippets;
}

/** Parse a JSON/OpenAI/Qwen-style tool call payload (raw or inside tags). */
export function extractJsonToolCalls(raw: string): ParsedFunctionCall[] {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return jsonPayloadToToolCalls(JSON.parse(trimmed));
    } catch {
      // Fall through to scanning wrapped JSON below.
    }
  }

  const calls: ParsedFunctionCall[] = [];
  for (const snippet of extractJsonObjectSnippets(raw)) {
    try {
      calls.push(...jsonPayloadToToolCalls(JSON.parse(snippet)));
    } catch {
      // Not JSON — ignore this snippet.
    }
  }
  return calls;
}

/** Validate a raw call against the exact merchant schema. */
export function validateFunctionCall(call: ParsedFunctionCall): FunctionGemmaToolCall | null {
  if (call.name === 'search_products') {
    const result = searchProductsArgsSchema.safeParse(normalizeToolArguments(call.arguments));
    if (!result.success) return null;
    return { tool: 'search_products', arguments: result.data };
  }
  if (call.name === 'list_retailers') {
    const result = listRetailersArgsSchema.safeParse(call.arguments ?? {});
    if (!result.success) return null;
    return { tool: 'list_retailers', arguments: {} };
  }
  if (call.name === PLAN_SHOPPING_SEARCH_FUNCTION) {
    const result = shoppingSearchPlanSchema.safeParse(call.arguments);
    if (!result.success) return null;
    return { tool: 'plan_shopping_search', arguments: result.data };
  }
  return null;
}

/** Parse the first valid tool call from raw model output. */
export function parseFunctionGemmaOutput(raw: string): FunctionGemmaToolCall | null {
  const rawCalls = extractFunctionCalls(raw);
  const qwenCalls = extractQwenToolCalls(raw);
  const jsonCalls = extractJsonToolCalls(raw);
  for (const call of [...rawCalls, ...qwenCalls, ...jsonCalls]) {
    const valid = validateFunctionCall(call);
    if (valid) return valid;
  }
  return null;
}

/** Parse all valid calls (used by evaluation / multi-call tests). */
export function parseAllFunctionGemmaOutput(raw: string): FunctionGemmaToolCall[] {
  const rawCalls = extractFunctionCalls(raw);
  const qwenCalls = extractQwenToolCalls(raw);
  const jsonCalls = extractJsonToolCalls(raw);
  const valid: FunctionGemmaToolCall[] = [];
  for (const call of [...rawCalls, ...qwenCalls, ...jsonCalls]) {
    const parsed = validateFunctionCall(call);
    if (parsed) valid.push(parsed);
  }
  return valid;
}

// ── Mapping to Emporika's existing search contract ────────────────────

function mapSort(sort: SearchProductsArgs['sort']): SearchSort | undefined {
  switch (sort) {
    case 'price_low_to_high':
      return 'price-asc';
    case 'price_high_to_low':
      return 'price-desc';
    case 'rating':
      return 'rating-desc';
    case 'relevance':
      return 'relevance';
    default:
      return undefined;
  }
}

/**
 * Arguments that are accepted from older model outputs for compatibility but
 * deliberately ignored: the shopper's own store and condition controls are the
 * only source of retailer/condition filters (a model must not infer "new" from
 * "New Balance" or pick a store on its own).
 */
export function sanitizeSearchArgsForUi(
  args: SearchProductsArgs
): Record<string, unknown> {
  const { retailers: _retailers, condition: _condition, ...rest } = args;
  return rest;
}

/** Same rule for the plan tool: drop condition/retailers before showing chips. */
export function sanitizeShoppingPlanArgsForUi(
  args: Record<string, unknown>
): Record<string, unknown> {
  const { condition: _condition, retailers: _retailers, ...rest } = args;
  return rest;
}

/** The features the plan should rank/filter for (colour and size included). */
function planFeatures(args: SearchProductsArgs): string[] {
  const features = [...(args.required_features ?? [])];
  if (args.color && !features.some((f) => f.toLowerCase() === args.color)) {
    features.push(args.color);
  }
  if (args.size && !features.some((f) => f.toLowerCase() === args.size!.toLowerCase())) {
    features.push(args.size);
  }
  return features;
}

/**
 * Build a strict, schema-valid SearchPlan from the model's arguments.
 *
 * `hardFeatureFilters: false` keeps the model's feature hints for relevance
 * scoring (`preferences.priorities`) without turning them into provider
 * include terms or a strict post-filter. The search path passes it so the
 * shelf is unfiltered and the discovered facets select afterwards.
 */
export function toolCallToSearchPlan(
  args: SearchProductsArgs,
  options?: { query?: string; hardFeatureFilters?: boolean }
): SearchPlan {
  const features = planFeatures(args);
  const searchQuery = options?.query?.trim() || args.query;
  const hardFilters: SearchPlan['hardFilters'] = {
    ...(args.max_price !== undefined ? { maxPrice: args.max_price } : {}),
    ...(args.min_price !== undefined ? { minPrice: args.min_price } : {}),
    ...(args.currency ? { currency: args.currency } : {}),
    ...(args.country
      ? {
          shipsTo: {
            country: args.country,
            ...(args.postal_code ? { postalCode: args.postal_code } : {}),
          },
        }
      : {}),
    ...(options?.hardFeatureFilters !== false && features.length
      ? { requiredFeatures: features }
      : {}),
    ...(args.exclusions?.length ? { exclusions: args.exclusions } : {}),
    ...(args.exclude_brands?.length ? { excludedBrands: args.exclude_brands } : {}),
    ...(args.brands?.length ? { preferredBrands: args.brands } : {}),
  };

  // Retailers and condition are intentionally not taken from model output:
  // the shopper owns the store and condition filters.

  const ranking: SearchPlan['ranking'] = (() => {
    if (args.sort === 'price_low_to_high' || args.sort === 'price_high_to_low') {
      return [
        { criterion: 'price', weight: 0.6 },
        { criterion: 'featureMatch', weight: 0.25 },
        { criterion: 'availability', weight: 0.15 },
      ];
    }
    if (args.sort === 'rating') {
      return [
        { criterion: 'featureMatch', weight: 0.4 },
        { criterion: 'seller', weight: 0.25 },
        { criterion: 'availability', weight: 0.2 },
        { criterion: 'price', weight: 0.15 },
      ];
    }
    return [
      { criterion: 'featureMatch', weight: 0.45 },
      { criterion: 'price', weight: 0.25 },
      { criterion: 'availability', weight: 0.15 },
      { criterion: 'shipping', weight: 0.15 },
    ];
  })();

  return {
    version: '1',
    canonicalIntent: searchQuery,
    searches: [{ query: searchQuery, purpose: 'broad' }],
    sourceStrategy: { searchMode: 'all_eligible' },
    hardFilters,
    ranking,
    confidence: 0.95,
  };
}

/** Preferences derived from the parsed arguments. */
export function toolCallToPreferences(
  args: SearchProductsArgs,
  options?: { maxResults?: number; providerCoverage?: number }
): ShopperPreferences {
  const budget = {
    ...(args.min_price !== undefined ? { min: args.min_price } : {}),
    ...(args.max_price !== undefined ? { max: args.max_price } : {}),
    ...(args.currency ? { currency: args.currency } : {}),
  };
  const hasBudget = Object.keys(budget).length > 0;

  return {
    ...(hasBudget ? { budget } : {}),
    ...(args.brands?.length ? { preferredBrands: args.brands } : {}),
    ...(args.exclude_brands?.length ? { excludedBrands: args.exclude_brands } : {}),
    ...(args.limit !== undefined
      ? { maxResults: args.limit }
      : options?.maxResults !== undefined
        ? { maxResults: options.maxResults }
        : {}),
    providerCoverage:
      options?.providerCoverage ??
      (args.sort && args.sort !== 'relevance' ? 0 : 1),
  };
}

/**
 * Sidebar filters derived from parsed arguments (for URL state / grid).
 *
 * Only structured fields the normalized payload reliably carries reach
 * ProductFilters. `brands`, `required_features`, `color` and `size` are
 * free-text model hints, while ProductFilters expects exact payload-mined
 * values; they are resolved against the discovered facets once results arrive
 * (see `lib/webllm/facet-hints.ts`). `min_rating`, `free_shipping`, `condition`
 * and `retailers` are likewise left out: payloads often omit rating and
 * fulfillment data, and store/condition filters belong to the shopper's own
 * controls rather than the model's guess.
 */
export function toolCallToProductFilters(args: SearchProductsArgs): ProductFilters {
  const filters: ProductFilters = {};
  if (args.min_price !== undefined) filters.minPrice = args.min_price;
  if (args.max_price !== undefined) filters.maxPrice = args.max_price;
  return filters;
}

/**
 * Full SearchRequest for `/api/search`, preserving Emporika's existing
 * server-side pipeline: the model only plans; providers, filtering and
 * ranking stay deterministic and server-side.
 */
export function toolCallToSearchRequest(
  args: SearchProductsArgs,
  options?: {
    destination?: { country: string; postalCode?: string };
    sort?: SearchSort;
    includedProviders?: ProviderId[];
    maxResults?: number;
    originalQuery?: string;
  }
): SearchRequest {
  // An explicit dropdown sort wins over the model's parsed default; a model
  // sort (e.g. "cheapest …" → price_low_to_high) still applies when the UI is
  // on relevance.
  const optionSort =
    options?.sort && options.sort !== 'relevance' ? options.sort : undefined;
  const sort = optionSort ?? mapSort(args.sort) ?? options?.sort;
  // A shopper-chosen sort (the UI dropdown) is also an explicit ordering, so
  // retailer coverage must not promote any other store's tail item into it.
  const prefs = toolCallToPreferences(args, {
    maxResults: options?.maxResults,
    ...(sort && sort !== 'relevance' ? { providerCoverage: 0 } : {}),
  });
  const query = options?.originalQuery?.trim() || args.query;
  const priorities = planFeatures(args);
  const destination = args.country
    ? {
        country: args.country,
        ...(args.postal_code ? { postalCode: args.postal_code } : {}),
      }
    : options?.destination;
  const preferences: ShopperPreferences = {
    ...prefs,
    ...(priorities.length ? { priorities } : {}),
    ...(options?.includedProviders
      ? { includedProviders: options.includedProviders }
      : {}),
  };
  return {
    query,
    ...(destination ? { destination } : {}),
    preferences,
    candidatePlan: toolCallToSearchPlan(args, {
      query,
      hardFeatureFilters: false,
    }),
    ...(sort ? { sort } : {}),
  };
}
