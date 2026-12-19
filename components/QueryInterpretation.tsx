'use client';

import { ArrowRight, ChevronDown, Sparkles } from 'lucide-react';

export interface QueryInterpretationProps {
  /** The shopper's original typed question. */
  original: string;
  /** The model's tool call (only `search_products` produces parameters). */
  args: Record<string, unknown>;
  elapsedMs: number;
  tool: string;
  source?: 'qwen' | 'functiongemma' | 'fallback';
}

const SORT_LABELS: Record<string, string> = {
  relevance: 'Relevance',
  price_asc: 'Price: low to high',
  price_desc: 'Price: high to low',
  price_low_to_high: 'Price: low to high',
  price_high_to_low: 'Price: high to low',
  rating: 'Top rated',
};

const CONDITION_LABELS: Record<string, string> = {
  new: 'New',
  used: 'Used',
  refurbished: 'Refurbished',
  open_box: 'Open box',
  any: 'Any',
};

const LABELS: Record<string, string> = {
  min_price: 'Min price',
  max_price: 'Max price',
  price_min: 'Min price',
  price_max: 'Max price',
  sort: 'Sort',
  required_features: 'Must have',
  include: 'Must have',
  exclusions: 'Exclude',
  exclude: 'Exclude',
  exclude_brands: 'Avoid brands',
  brands: 'Brands',
  brand: 'Brand',
  identifier: 'Identifier',
  color: 'Color',
  size: 'Size',
  condition: 'Condition',
  retailers: 'Retailers',
  free_shipping: 'Shipping',
  min_rating: 'Rating',
  limit: 'Result limit',
  country: 'Ships to',
  postal_code: 'Postal code',
  details: 'Details',
};

function titleCase(value: string): string {
  return value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function formatNumber(value: unknown, currency: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value);
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: Number.isInteger(value) ? 0 : 2,
    }).format(value);
  } catch {
    return `${currency} ${value}`;
  }
}

function formatValue(key: string, value: unknown, currency: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value)) {
    const items = value
      .filter((item) => item !== undefined && item !== null && item !== '')
      .map((item) => String(item));
    return items.length ? items.join(', ') : null;
  }
  if (typeof value === 'boolean') {
    if (key === 'free_shipping') return value ? 'Free shipping' : null;
    return value ? 'Yes' : 'No';
  }
  if (key === 'min_price' || key === 'max_price') {
    return formatNumber(value, currency);
  }
  if (key === 'sort' && typeof value === 'string') {
    return SORT_LABELS[value] ?? titleCase(value);
  }
  if (key === 'condition' && typeof value === 'string') {
    return CONDITION_LABELS[value] ?? titleCase(value);
  }
  if (key === 'min_rating') return `${String(value)}+ stars`;
  if (key === 'price_min' || key === 'price_max') {
    return formatNumber(value, currency);
  }
  if (key === 'limit') return `${String(value)} results`;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

// Retailer and condition filters belong to the shopper's own controls; older
// model outputs may still contain these keys, but they are never applied.
const IGNORED_ARGUMENTS = new Set(['retailers', 'condition']);

function isNoOpArgument(key: string, value: unknown, tool: string): boolean {
  if (IGNORED_ARGUMENTS.has(key) && (key !== 'condition' || tool !== 'plan_shopping_search')) {
    return true;
  }
  if (key === 'min_price' && value === 0) return true;
  if (key === 'condition' && value === 'any') return true;
  if (key === 'free_shipping' && value === false) return true;
  if (key === 'details' && value === false) return true;
  if (key === 'sort' && value === 'relevance') return true;
  if (Array.isArray(value) && value.length === 0) {
    return [
      'retailers',
      'required_features',
      'exclusions',
      'exclude_brands',
      'brands',
      'include',
      'exclude',
    ].includes(key);
  }
  return false;
}

function formatDuration(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms)} ms`;
}

/**
 * Makes the on-device FunctionGemma parse legible: the query it rewrote, every
 * validated search parameter it extracted, and the exact tool call behind it.
 */
export default function QueryInterpretation({
  original,
  args,
  elapsedMs,
  tool,
  source,
}: QueryInterpretationProps) {
  const interpreted =
    typeof args.query === 'string' && args.query.trim()
      ? args.query.trim()
      : typeof args.clean_query === 'string' && args.clean_query.trim()
        ? args.clean_query.trim()
        : original;
  const isPlan = tool === 'plan_shopping_search';
  const modelLabel =
    source === 'fallback'
      ? 'Local fallback parser interpreted your query'
      : isPlan
        ? 'FunctionGemma interpreted your query'
        : 'Qwen interpreted your query';
  const badgeLabel =
    source === 'fallback'
      ? 'deterministic fallback'
      : isPlan
        ? 'on-device · FunctionGemma 270M'
        : 'on-device · Qwen3 0.6B';
  const currency =
    typeof args.currency === 'string' && args.currency.trim()
      ? args.currency.trim().toUpperCase()
      : 'USD';

  const chips = Object.entries(args)
    .filter(
      ([key, value]) =>
        key !== 'query' &&
        key !== 'clean_query' &&
        !isNoOpArgument(key, value, tool)
    )
    .map(([key, value]) => ({
      key,
      label: LABELS[key] ?? titleCase(key),
      value: formatValue(key, value, currency),
    }))
    .filter((chip): chip is { key: string; label: string; value: string } => chip.value !== null);

  return (
    <section
      data-testid="query-interpretation"
      aria-label="How the on-device model interpreted your query"
      className="mb-4 rounded-2xl border border-purple-200/80 dark:border-purple-900/60 bg-gradient-to-br from-purple-50/90 to-blue-50/60 dark:from-purple-950/25 dark:to-blue-950/15 px-4 py-3.5"
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-purple-100 text-purple-600 dark:bg-purple-900/50 dark:text-purple-300">
          <Sparkles size={16} strokeWidth={2.2} />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[13px] font-semibold text-purple-800 dark:text-purple-200">
              {modelLabel}
            </span>
            <span className="rounded-full border border-purple-200/80 dark:border-purple-800/70 bg-white/60 dark:bg-black/20 px-2 py-0.5 text-[10.5px] font-medium text-purple-700 dark:text-purple-300">
              {badgeLabel}
            </span>
            <span className="rounded-full border border-gray-200/80 dark:border-[#3d3d3d] bg-white/60 dark:bg-black/20 px-2 py-0.5 text-[10.5px] tabular-nums text-gray-600 dark:text-gray-300">
              {formatDuration(elapsedMs)}
            </span>
            <span className="ml-auto hidden sm:inline rounded-md bg-purple-100/80 dark:bg-purple-900/40 px-2 py-0.5 font-mono text-[10.5px] text-purple-700 dark:text-purple-300">
              {tool}
            </span>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] leading-snug">
            <span className="text-gray-500 dark:text-gray-400">
              You asked <span className="text-gray-800 dark:text-gray-200">“{original}”</span>
            </span>
            <ArrowRight size={13} className="shrink-0 text-purple-400" aria-hidden="true" />
            <span className="font-medium text-gray-900 dark:text-gray-100">
              Searching for “{interpreted}”
            </span>
          </div>

          {chips.length > 0 ? (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {chips.map((chip) => (
                <span
                  key={chip.key}
                  data-arg={chip.key}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-purple-200/70 dark:border-purple-900/60 bg-white/75 dark:bg-[#1e1e1e]/80 px-2.5 py-1 text-[11.5px] leading-tight text-gray-700 dark:text-gray-200"
                >
                  <span className="font-medium text-purple-700 dark:text-purple-300">
                    {chip.label}
                  </span>
                  <span className="truncate">{chip.value}</span>
                </span>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-[11.5px] text-gray-500 dark:text-gray-400">
              No extra filters — using the rewritten search query only.
            </p>
          )}

          <details className="group mt-2.5">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[11.5px] font-medium text-purple-700/80 dark:text-purple-300/80 hover:text-purple-900 dark:hover:text-purple-100">
              <ChevronDown
                size={12}
                className="transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
              Raw tool call
            </summary>
            <pre className="mt-1.5 max-h-56 overflow-auto rounded-lg border border-purple-200/60 dark:border-purple-900/50 bg-white/80 dark:bg-black/30 p-2.5 font-mono text-[11px] leading-relaxed text-gray-700 dark:text-gray-300">
              {JSON.stringify({ tool, arguments: args }, null, 2)}
            </pre>
          </details>
        </div>
      </div>
    </section>
  );
}
