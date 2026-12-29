import type { UnifiedProduct, UnifiedVariant } from '@/types/unified';

/**
 * Colour and size are the two variant axes every retailer expresses
 * differently (Shopify options, eBay localizedAspects, Walmart attributes,
 * Best Buy details, spec text mined from descriptions). This module is the one
 * place that maps a retailer's label onto those axes and decides whether a
 * product answers a colour/size filter.
 */

export type VariantAxis = 'color' | 'size';

const COLOR_NAMES = new Set([
  'color',
  'colour',
  'colors',
  'colours',
  'primary color',
  'primary colour',
  'color name',
  'colour name',
  'actual color',
  'actual colour',
  'base color',
  'base colour',
  'shade',
]);

const SIZE_NAMES = new Set([
  'size',
  'clothing size',
  'apparel size',
  'shoe size',
  'shirt size',
  'pant size',
  'pants size',
  'dress size',
  'jeans size',
  'waist size',
  'hat size',
  'ring size',
  'bra size',
  'sock size',
  'bottom size',
  'top size',
]);

/** Labels that mention "size" but are not the variant axis (dimensions/type). */
const NON_VARIANT_SIZE = /\b(screen|display|monitor|product|package|item|assembled|bed|mattress|tv|frame|wheel|tire|tyre|thread|pipe|bolt|sheet)\b/;

export function axisOfOptionName(name: string): VariantAxis | undefined {
  const normalizeName = (raw: string) =>
    raw
      .toLowerCase()
      .replace(/[_-]+/g, ' ')
      .replace(/[^a-z0-9 ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const normalized = normalizeName(name);
  if (!normalized) return undefined;
  if (COLOR_NAMES.has(normalized)) return 'color';
  if (SIZE_NAMES.has(normalized)) return 'size';
  // e.g. "Size (Clothing)", "Shoe Size (US)" — allow a parenthesised qualifier
  // only when the base phrase is one of the known variant labels.
  const base = normalizeName(name.replace(/\([^)]*\)/g, ' '));
  if (base !== normalized) {
    if (COLOR_NAMES.has(base)) return 'color';
    if (SIZE_NAMES.has(base)) return 'size';
  }
  return undefined;
}

export function normalizeAxisValue(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function uniqueDisplayValues(values: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of values) {
    const display = raw.trim().replace(/\s+/g, ' ');
    if (!display) continue;
    const key = normalizeAxisValue(display);
    if (!seen.has(key)) seen.set(key, display);
  }
  return [...seen.values()];
}

function variantOptions(variant: UnifiedVariant, axis: VariantAxis): string[] {
  return (variant.selectedOptions ?? [])
    .filter((option) => axisOfOptionName(option.name) === axis)
    .map((option) => option.value)
    .filter((value) => value.trim().length > 0);
}

/**
 * A colour value in retailer payloads can arrive as a list or carry the
 * description the retailer appended to it ("Black - Ideal for use on asphalt
 * roofs", "White,Black,Transparent color"). Keep only the colour itself: an
 * explanation is not a variant, and letting the suffix into the facet list both
 * pollutes the panel and lets unrelated query words match the colour.
 */
const MAX_COLOR_VALUE_WORDS = 4;
const MAX_COLOR_VALUE_LENGTH = 40;
const COLOR_DESCRIPTION = /\s+(?:choose|ideal|suitable|compatible|perfect|great|works?|use|for)\b/i;

function cleanColorValue(raw: string): string {
  let value = raw.trim().replace(/\s+/g, ' ');
  // Drop an explanation introduced by a spaced dash or colon before splitting
  // commas, so "Black - Compatible with flat, metal, ..." yields "Black" and
  // not the explanatory clauses as extra colours.
  value = value.split(/\s+[-–—]\s+|:\s+/)[0] ?? '';
  value = value
    .replace(/\s+\b(?:color|colour)s?\b$/i, '')
    .replace(/^[,;|/\s]+|[,;|/\s]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!value || value.length > MAX_COLOR_VALUE_LENGTH) return '';
  if (/[.!?]/.test(value)) return '';
  if (COLOR_DESCRIPTION.test(value)) return '';
  if (value.split(' ').length > MAX_COLOR_VALUE_WORDS) return '';
  return value;
}

function parseColorValues(raw: string): string[] {
  const primary = raw.trim().split(/\s+[-–—]\s+|:\s+/)[0] ?? '';
  return primary
    .split(/[,|;]+/)
    .map(cleanColorValue)
    .filter(Boolean);
}

function attributeValues(product: UnifiedProduct, axis: VariantAxis): string[] {
  const values: string[] = [];
  for (const [key, raw] of Object.entries(product.attributes ?? {})) {
    if (axisOfOptionName(key) !== axis) continue;
    if (key === 'brand') continue;
    if (typeof raw !== 'string') continue;
    if (axis === 'color') {
      values.push(...parseColorValues(raw));
      continue;
    }
    for (const part of raw.split(/[,|;]+/)) {
      if (part.trim()) values.push(part);
    }
  }
  for (const spec of product.specifications ?? []) {
    if (axisOfOptionName(spec.label) !== axis) continue;
    const value = String(spec.value ?? '').trim();
    if (!value) continue;
    if (axis === 'color') values.push(...parseColorValues(value));
    else values.push(value);
  }
  return uniqueDisplayValues(values);
}

function variantAxisValues(product: UnifiedProduct, axis: VariantAxis): string[] {
  const values: string[] = [];
  for (const variant of product.variants ?? []) {
    values.push(...variantOptions(variant, axis));
  }
  return uniqueDisplayValues(values);
}

/** The distinct colours a product offers, from variants first then metadata. */
export function getProductColorValues(product: UnifiedProduct): string[] {
  const fromVariants = variantAxisValues(product, 'color');
  if (fromVariants.length > 0) return fromVariants;
  return attributeValues(product, 'color');
}

/** The distinct sizes a product offers, from variants first then metadata. */
export function getProductSizeValues(product: UnifiedProduct): string[] {
  const fromVariants = variantAxisValues(product, 'size');
  if (fromVariants.length > 0) return fromVariants;
  return attributeValues(product, 'size');
}

export function getProductAxisValues(product: UnifiedProduct, axis: VariantAxis): string[] {
  return axis === 'color' ? getProductColorValues(product) : getProductSizeValues(product);
}

function matchesAny(values: string[], selected: Set<string>): boolean {
  return values.some((value) => selected.has(normalizeAxisValue(value)));
}

/**
 * Selected values OR within an axis and AND across axes. When a product
 * carries variant-level values for an axis, the same variant must satisfy all
 * selected variant axes (so a red/Medium shirt answers Red + Medium, not a
 * red/Small plus blue/Medium pair). Retailers without variants fall back to
 * the colour/size stated in attributes or specifications.
 */
export function matchesVariantFilters(
  product: Pick<UnifiedProduct, 'variants' | 'attributes' | 'specifications'>,
  colors: string[] | undefined,
  sizes: string[] | undefined
): boolean {
  const selectedColors = new Set((colors ?? []).map(normalizeAxisValue).filter(Boolean));
  const selectedSizes = new Set((sizes ?? []).map(normalizeAxisValue).filter(Boolean));
  if (selectedColors.size === 0 && selectedSizes.size === 0) return true;

  const full = product as UnifiedProduct;
  const variants = product.variants ?? [];
  const variantHasColor = variants.some((variant) => variantOptions(variant, 'color').length > 0);
  const variantHasSize = variants.some((variant) => variantOptions(variant, 'size').length > 0);
  const needColorVariant = selectedColors.size > 0 && variantHasColor;
  const needSizeVariant = selectedSizes.size > 0 && variantHasSize;

  if (needColorVariant || needSizeVariant) {
    const matchedVariant = variants.some((variant) => {
      if (
        needColorVariant &&
        !matchesAny(variantOptions(variant, 'color'), selectedColors)
      ) {
        return false;
      }
      if (
        needSizeVariant &&
        !matchesAny(variantOptions(variant, 'size'), selectedSizes)
      ) {
        return false;
      }
      return true;
    });
    if (!matchedVariant) return false;
  }

  if (selectedColors.size > 0 && !variantHasColor) {
    if (!matchesAny(attributeValues(full, 'color'), selectedColors)) return false;
  }
  if (selectedSizes.size > 0 && !variantHasSize) {
    if (!matchesAny(attributeValues(full, 'size'), selectedSizes)) return false;
  }
  return true;
}

/** True when a product states any colour value in its attributes or variants. */
export function hasProductColor(product: UnifiedProduct): boolean {
  return getProductColorValues(product).length > 0;
}

/** Order sizes the way a shopper reads them: XXS…5XL, then numeric, then text. */
const SIZE_ORDER = [
  'xxs',
  'xs',
  'extra small',
  'x-small',
  's',
  'small',
  'm',
  'medium',
  'l',
  'large',
  'xl',
  'x-large',
  'extra large',
  'xxl',
  '2xl',
  'xx-large',
  'xxxl',
  '3xl',
  '4xl',
  '5xl',
  'one size',
  'os',
  'one-size',
  'onesize',
];

function sizeSortKey(value: string): [number, number, number, string] {
  const lower = normalizeAxisValue(value);
  const known = SIZE_ORDER.indexOf(lower);
  if (known >= 0) return [0, known, 0, lower];
  const numeric = lower.replace(/[^0-9.]+/g, '');
  if (numeric && /^\d+(\.\d+)?$/.test(numeric)) {
    return [1, parseFloat(numeric), 0, lower];
  }
  // "2XL" / "3X" style should still follow alphabetic sizes reasonably.
  const xl = lower.match(/^(\d+)\s*x?l$/);
  if (xl) return [0, 3.5 + parseFloat(xl[1]), 0, lower];
  return [2, 0, 0, lower];
}

export function sortSizeValues(values: string[]): string[] {
  return [...values].sort((a, b) => {
    const ka = sizeSortKey(a);
    const kb = sizeSortKey(b);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2] || ka[3].localeCompare(kb[3]);
  });
}

// ── Swatches ───────────────────────────────────────────────────────────

const COLOR_HEX: Record<string, string> = {
  black: '#111827',
  jet: '#1f2937',
  charcoal: '#36454f',
  gray: '#9ca3af',
  grey: '#9ca3af',
  silver: '#c0c0c0',
  white: '#ffffff',
  ivory: '#fffff0',
  cream: '#fffdd0',
  offwhite: '#f8f6f0',
  'off white': '#f8f6f0',
  beige: '#d9c7a7',
  tan: '#d2b48c',
  khaki: '#c3b091',
  sand: '#e2c9a0',
  brown: '#7b4b2a',
  chocolate: '#5d3a1a',
  espresso: '#3e2723',
  tan2: '#b5651d',
  camel: '#c19a6b',
  red: '#dc2626',
  crimson: '#b91c1c',
  burgundy: '#7f1d1d',
  maroon: '#7f1d1d',
  wine: '#722f37',
  pink: '#f472b6',
  rose: '#fb7185',
  blush: '#f4c2c2',
  coral: '#fb7185',
  orange: '#f97316',
  rust: '#b7410e',
  yellow: '#facc15',
  gold: '#d4af37',
  green: '#16a34a',
  forest: '#14532d',
  'forest green': '#14532d',
  olive: '#6b8e23',
  lime: '#84cc16',
  mint: '#98ff98',
  emerald: '#059669',
  teal: '#0d9488',
  turquoise: '#40e0d0',
  cyan: '#06b6d4',
  aqua: '#7dd3fc',
  blue: '#2563eb',
  navy: '#1e3a8a',
  'navy blue': '#1e3a8a',
  royal: '#4169e1',
  'royal blue': '#4169e1',
  sky: '#7dd3fc',
  'sky blue': '#7dd3fc',
  denim: '#3b5b92',
  indigo: '#4f46e5',
  purple: '#9333ea',
  violet: '#8b5cf6',
  lavender: '#c4b5fd',
  lilac: '#c8a2c8',
  magenta: '#d946ef',
  plum: '#8e4585',
  clear: 'transparent',
  transparent: 'transparent',
};

function colorHex(token: string): string | undefined {
  const key = normalizeAxisValue(token);
  if (!key) return undefined;
  if (COLOR_HEX[key]) return COLOR_HEX[key];
  const compact = key.replace(/[\s-]+/g, '');
  for (const [name, hex] of Object.entries(COLOR_HEX)) {
    const compactName = name.replace(/[\s-]+/g, '');
    if (compact === compactName) return hex;
  }
  // "Light Blue", "Dark Green", "Heather Grey", "Neon Pink" — match the last
  // colour word when the value has a qualifier.
  const words = key.split(' ');
  for (let i = words.length - 1; i >= 0; i -= 1) {
    if (COLOR_HEX[words[i]]) return COLOR_HEX[words[i]];
  }
  return undefined;
}

/**
 * A CSS background for a colour swatch. Unknown colour names return a neutral
 * checkered swatch and a list/multi-colour value ("Black/White", "Red & Blue")
 * renders as a split gradient.
 */
export function colorSwatchBackground(value: string): string {
  const parts = value
    .split(/\s*(?:\/|&|\+|and)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
  const hexes = parts.map(colorHex);
  if (hexes.length >= 2 && hexes[0] && hexes[1]) {
    return `linear-gradient(135deg, ${hexes[0]} 0 50%, ${hexes[1]} 50% 100%)`;
  }
  const hex = colorHex(value);
  if (hex === 'transparent') {
    return 'repeating-conic-gradient(#d1d5db 0% 25%, #ffffff 0% 50%) 50% / 8px 8px';
  }
  if (hex) return hex;
  return 'repeating-linear-gradient(45deg, #e5e7eb 0 3px, #f9fafb 3px 6px)';
}

export function isLightSwatch(value: string): boolean {
  const hex = colorHex(value);
  if (!hex || hex === 'transparent') return true;
  if (hex.length !== 7) return false;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 180;
}
