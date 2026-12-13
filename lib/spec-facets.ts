/**
 * Specification facets.
 *
 * Retailer payloads carry `Label: value` pairs (see `search/attributes.ts`) —
 * "Shape: Round", "Material: Solid marble", "Height: 16"". Today the product
 * modal renders them and nothing else consumes them, so a shopper looking at
 * three round marble tables cannot ask for "round" and cannot ask for a table
 * under 20 inches high.
 *
 * Every spec is not a filter. A facet is offered only when it can *narrow* the
 * result set in a way a shopper can express with one click:
 *
 *   - a **value** facet lists the spellings at least two results share
 *     ("Round", "Rectangular"), so each option removes something real;
 *   - a **range** facet is offered for a numeric spec whose values all measure
 *     the same dimension ("Height: 16", "18 in", "45 cm"), converted to one
 *     canonical unit (inches / pounds / whatever unit the listings state) and
 *     filtered with a min/max bound.
 *
 * A unit the module has no conversion table for is not a reason to drop the
 * facet: "Suction Power: 15,000 Pa" / "20,000Pa" are one measurable property,
 * so they get bounds in Pa and a slider, exactly as a height does.
 *
 * A composite size is not one dimension, so it never becomes a range itself
 * ("35" W x 35" D x 16" H" would make "under 20 inches" mean nothing). Its
 * labelled axes do: `parseDimensions` reads `24" H x 10" W x 13.75" D` (and the
 * `(L x W x H)` order some labels state) into height/width/depth, so a table
 * whose only size is a single text block still offers "Height" and "Width".
 *
 * Everything else stays out of the panel: a one-off value ("Finish: Gold"), a
 * sentence ("This coffee table has a unique design."), an identifier (UPC,
 * SKU, model number), and the facets the panel already has as its own section
 * (brand, condition, product type).
 */

import type { UnifiedProduct } from '@/types/unified';

export interface SpecFacetValue {
  /** Retailer spelling, as shown in the panel. */
  value: string;
  count: number;
}

export interface SpecRange {
  /** Lower bound in the facet's canonical unit; absent = no lower bound. */
  min?: number;
  /** Upper bound in the same unit; absent = no upper bound. */
  max?: number;
  /** Canonical unit the bounds are expressed in ("in", "lb", "" for counts). */
  unit?: string;
}

export interface SpecFacet {
  /** Slug shared with `UnifiedProduct.attributes` and with `ProductFilters.specs`. */
  key: string;
  /** Human label as the retailer wrote it, normalised for display. */
  label: string;
  kind: 'values' | 'range';
  values: SpecFacetValue[];
  /** Present when `kind === 'range'`. Bounds are raw (unrounded) so the
   *  full-range filter still includes every product that produced them. */
  range?: { min: number; max: number; unit: string };
}

/** The panel is a sidebar, not a data sheet: a handful of facets at most. */
const MAX_SPEC_FACETS = 5;
const MAX_SPEC_VALUES = 8;
/** A value only one result states cannot narrow anything, so it is not offered. */
const MIN_VALUE_PRODUCTS = 2;
const MAX_VALUE_WORDS = 6;
const MAX_VALUE_LENGTH = 48;
/** Two numbers 12 and 40 can be filtered as a range; one number cannot. */
const RANGE_MIN_PRODUCTS = 3;
const RANGE_MIN_DISTINCT_VALUES = 2;
/** Below this share of parseable numbers the key is prose, not a dimension. */
const RANGE_MIN_PARSE_RATIO = 0.8;

/**
 * Specs that are either identifiers or a section the panel already owns.
 * Filtering by UPC would offer one option per product; brand and condition
 * have their own facets.
 */
const EXCLUDED_KEYS = new Set([
  'brand',
  'manufacturer',
  'condition',
  'product-type',
  'category',
  'product-name',
  'model',
  'model-number',
  'item-model-number',
  'part-number',
  'mpn',
  'sku',
  'asin',
  'upc',
  'ean',
  'isbn',
  'gtin',
  'seller',
  'shipping',
  'shipping-weight',
  'sizes-and-prices',
]);

/**
 * Values that are section headings the description parser mistook for a spec
 * value ("Safavieh: Collection", "Italy: NOTE"). They say nothing about the
 * product, so they cannot filter it.
 */
const NOISE_VALUES = new Set([
  'note',
  'notes',
  'collection',
  'content',
  'material origin',
  'sample',
  'n/a',
  'na',
  'unknown',
  'does not apply',
  'see description',
]);

/**
 * Labels that mean the same thing, so their values land in one facet instead
 * of two half-empty ones. Keys are already slugged by `specKeyOf`.
 */
const KEY_ALIASES: Record<string, string> = {
  materials: 'material',
  colors: 'color',
  'product-color': 'color',
  styles: 'style',
  sizes: 'size',
  'overall-dimensions': 'dimensions',
};

/** Small words that stay lowercase in a facet title. */
const TITLE_SMALL_WORDS = new Set([
  'of',
  'and',
  'the',
  'in',
  'for',
  'with',
  'per',
  'to',
  'on',
]);

/**
 * What a spec's numbers measure. A unit we have no conversion table for gets a
 * family of its own (`unit:pa`), so "20,000 Pa" and "18,000 Pa" share bounds
 * while "Pa" and "kPa" never silently mix.
 */
type DimensionFamily = 'length' | 'weight' | 'count' | `unit:${string}`;

interface UnitDefinition {
  family: 'length' | 'weight' | 'count';
  /** Multiplier into the canonical unit (inches / pounds). */
  factor: number;
}

/**
 * Units a retailer actually writes next to a number. Fluid ounces share the
 * `oz` token; that ambiguity is accepted because a volume spec is never also
 * the key a length/weight facet is built from, and the family check rejects a
 * key whose values disagree.
 */
const UNITS: Record<string, UnitDefinition> = {
  '"': { family: 'length', factor: 1 },
  '″': { family: 'length', factor: 1 },
  in: { family: 'length', factor: 1 },
  'in.': { family: 'length', factor: 1 },
  inch: { family: 'length', factor: 1 },
  inches: { family: 'length', factor: 1 },
  "'": { family: 'length', factor: 12 },
  '′': { family: 'length', factor: 12 },
  ft: { family: 'length', factor: 12 },
  feet: { family: 'length', factor: 12 },
  foot: { family: 'length', factor: 12 },
  cm: { family: 'length', factor: 1 / 2.54 },
  mm: { family: 'length', factor: 1 / 25.4 },
  m: { family: 'length', factor: 39.3701 },
  lb: { family: 'weight', factor: 1 },
  lbs: { family: 'weight', factor: 1 },
  'lb.': { family: 'weight', factor: 1 },
  pound: { family: 'weight', factor: 1 },
  pounds: { family: 'weight', factor: 1 },
  oz: { family: 'weight', factor: 1 / 16 },
  kg: { family: 'weight', factor: 2.20462 },
  g: { family: 'weight', factor: 0.00220462 },
};

const CANONICAL_UNIT: Record<'length' | 'weight' | 'count', string> = {
  length: 'in',
  weight: 'lb',
  count: '',
};

/** Mirrors the attribute slug in `search/attributes.ts` so keys line up. */
export function specKeyOf(label: string): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return KEY_ALIASES[base] ?? base;
}

/**
 * Value identity for grouping and matching. Case, spacing, a trailing period
 * and the Unicode primes retailers mix with quotes ("24″" vs "24\"") all vary
 * between listings for the same fact; none of them change what it says.
 */
export function normalizeSpecValue(value: string): string {
  return value
    .replace(/[\u2032\u2033\u00b4]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.$/, '')
    .toLowerCase();
}

/** "diameter-of-tabletop" → "Diameter of Tabletop". */
export function specKeyLabel(key: string): string {
  return key
    .split('-')
    .filter(Boolean)
    .map((word, index) =>
      index > 0 && TITLE_SMALL_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(' ');
}

/** A retailer label in title case when it is shouted ("POLISHED SURFACE FINISH"). */
function displayLabel(label: string): string {
  const trimmed = label.replace(/\s+/g, ' ').trim();
  if (trimmed !== trimmed.toUpperCase()) return trimmed;
  return specKeyLabel(specKeyOf(trimmed));
}

interface ParsedSpecNumber {
  value: number;
  family: DimensionFamily;
  /** Value converted into the family's canonical unit. */
  canonical: number;
  /** Unit label to show next to a bound ("in", "lb", "Pa", "" for a count). */
  unit: string;
}

/** A number, then whatever follows it. Commas are thousands separators. */
const NUMBER_PREFIX = /^(\d[\d,]*(?:\.\d+)?)\s*(.*)$/;
/**
 * Words a retailer puts in front of the measurement. "Suction: Up to 6000
 * Pa" names the same number as "Suction: 6000 Pa"; refusing it would hide the
 * listing from a bound it actually meets.
 */
const MEASUREMENT_PREFIX =
  /^(?:up to|at least|more than|less than|approximately|approx\.?|about|around|over|under|maximum|max|minimum|min)\s+/i;
/**
 * The same unit written two ways. "10,000Pascal" and "2000 Pa" are one
 * measurement; without this they look like two dimensions and neither key can
 * be offered as a range.
 */
const UNIT_ALIASES: Record<string, string> = {
  pascal: 'pa',
  pascals: 'pa',
  decibel: 'db',
  decibels: 'db',
  watt: 'w',
  watts: 'w',
  kilowatt: 'kw',
  kilowatts: 'kw',
  volt: 'v',
  volts: 'v',
  amp: 'a',
  amps: 'a',
  ampere: 'a',
  amperes: 'a',
  second: 'sec',
  seconds: 'sec',
  minute: 'min',
  minutes: 'min',
  hour: 'hr',
  hours: 'hr',
};
/** One unit token: "in", "lbs", "Pa", "°", "%", '24"', "gal/min". */
const UNIT_TOKEN = /^[a-z\u00b5\u00b0"'\u2032\u2033%+\/][a-z0-9\u00b5\u00b0\u00b2\u00b3"'\u2032\u2033%+\/.]*$/i;
/** A two-word unit the payloads use: "sq ft", "cu ft", "fl oz". */
const COMPOUND_UNIT = /^(sq|cu|fl|cubic|square|fluid)\s+([a-z]+)$/i;
/** A per-unit rate: "gal/min", "m/s", "CFM/watt". */
const RATE_UNIT = /^([a-z\u00b5]+)\s*\/\s*([a-z\u00b5]+)$/i;

/**
 * How a unit nobody taught us is spelled. A retailer's own casing is kept
 * ("Pa", "dB"); a lowercase token that has a conventional spelling gets it.
 */
const UNIT_DISPLAY: Record<string, string> = {
  pa: 'Pa',
  kpa: 'kPa',
  db: 'dB',
  rpm: 'RPM',
  cfm: 'CFM',
  psi: 'PSI',
  gpm: 'GPM',
  btu: 'BTU',
  mah: 'mAh',
  wh: 'Wh',
  kwh: 'kWh',
  hz: 'Hz',
  khz: 'kHz',
  w: 'W',
  kw: 'kW',
  v: 'V',
  ah: 'Ah',
  mph: 'mph',
  lm: 'lm',
};

function displayUnit(token: string): string {
  const trimmed = token.replace(/\s+/g, ' ').replace(/\s*\/\s*/g, '/');
  return UNIT_DISPLAY[trimmed.toLowerCase()] ?? trimmed;
}

/** The unit token after the number, or null when the text is prose. */
function unitTokenOf(rest: string): string | null {
  if (COMPOUND_UNIT.test(rest) || RATE_UNIT.test(rest)) {
    return rest.replace(/\s+/g, ' ').replace(/\s*\/\s*/g, '/');
  }
  // "75 lbs including packaging" is a sentence, not a measurement: one token
  // only, so the trailing words cannot be waved through as a unit.
  return UNIT_TOKEN.test(rest) ? rest : null;
}

/**
 * Read a spec value as one number and one unit.
 *
 * Composite strings ("35" W x 35" D x 16" H") are rejected rather than read as
 * three numbers: a range built from a random axis would be a lie about what
 * the bound means. Parenthesised conversions ("24" (610mm)") are dropped so
 * the first measurement wins.
 *
 * A unit outside the conversion table is not a reason to give up: "20,000 Pa"
 * is as filterable as "20 in", it just has no smaller/larger sibling, so it
 * becomes a family of its own whose canonical unit is its own spelling.
 */
export function parseSpecNumber(raw: string): ParsedSpecNumber | null {
  const text = raw
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/^[~≈<>≤≥]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(MEASUREMENT_PREFIX, '')
    .trim();
  if (!text) return null;
  // A retailer value often carries the marketing bullets after the number
  // ("18500Pa - Includes main and side brushes - Compatible with app control"),
  // so the measurement is the head of the string; the tail describes a product,
  // not a quantity. Splitting on the spaced separators keeps "2-in-1" intact.
  const head = text.split(/\s+[-–—|;]\s+|[;|]\s+|\s*\|\s*/)[0].trim();
  if (!head) return null;
  if (/\d\s*[a-z"'″′.]*\s*[x×]\s*\d/i.test(head)) return null;
  const match = NUMBER_PREFIX.exec(head);
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(value)) return null;
  const rest = match[2].trim();
  // A bare number is a count ("Number of drawers: 3"), not a measurement.
  if (!rest) return { value, family: 'count', canonical: value, unit: '' };
  const token = unitTokenOf(rest);
  if (!token) return null;
  const normalized = UNIT_ALIASES[token.toLowerCase()] ?? token.toLowerCase();
  const unit = UNITS[normalized];
  if (unit) {
    return {
      value,
      family: unit.family,
      canonical: value * unit.factor,
      unit: CANONICAL_UNIT[unit.family],
    };
  }
  return {
    value,
    family: `unit:${normalized}`,
    canonical: value,
    unit: displayUnit(normalized),
  };
}

/** A composite size string: `24" H x 10" W x 13.75" D`, or the ordered form. */
const COMPOSITE_SIZE_KEYS = new Set([
  'dimensions',
  'product-dimensions',
  'overall-dimensions',
  'assembled-product-dimensions',
  'item-dimensions',
  'maximum-dimensions',
  'size',
  'product-size',
]);

/** The axes a composite size states, as filter keys of their own. */
export const DIMENSION_AXES = ['height', 'width', 'depth', 'length'] as const;
export type DimensionAxis = (typeof DIMENSION_AXES)[number];

const AXIS_KEY_SET = new Set<string>(DIMENSION_AXES);

const AXIS_BY_TOKEN: Record<string, DimensionAxis> = {
  h: 'height',
  ht: 'height',
  height: 'height',
  w: 'width',
  width: 'width',
  d: 'depth',
  depth: 'depth',
  l: 'length',
  len: 'length',
  length: 'length',
};

/**
 * The axis order a label declares, e.g. "Assembled Product Dimensions
 * (L x W x H)". Walmart names the order and leaves the value unlabelled, so
 * without this `35 x 35 x 16 in` has no known axis.
 */
function axisOrderFromLabel(label: string): Array<DimensionAxis | undefined> {
  const parenthesised = /\(([^)]*)\)/.exec(label)?.[1] ?? label;
  const letters = parenthesised
    .toLowerCase()
    .split(/\s*[x×,/]\s*/)
    .map((part) => part.trim())
    .filter((part) => /^[lwhd]$/.test(part)) as Array<keyof typeof AXIS_BY_TOKEN>;
  const axes = letters.map((letter) => AXIS_BY_TOKEN[letter]);
  return axes.length >= 2 && axes.every(Boolean) ? axes : [];
}

/**
 * Read a composite size into its labelled axes, in canonical inches.
 *
 * `24" H x 10" W x 13.75" D - Built-in power cord…` yields height 24, width 10,
 * depth 13.75: prose after the measurements is ignored, a shared trailing unit
 * ("35 x 35 x 16 in") applies to every axis, and metric components convert.
 * Unlabelled components are dropped rather than guessed, because an axis
 * nobody named cannot be filtered on — the label's own `(L x W x H)` order is
 * the one case where the order is stated.
 */
export function parseDimensions(
  raw: string,
  label?: string
): Partial<Record<DimensionAxis, number>> | null {
  const text = raw
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  const pieces = text.split(/\s*[x×]\s*/i);
  if (pieces.length < 2) return null;
  const order = axisOrderFromLabel(label ?? '');

  const components: Array<{ value: number; unit?: string; axis?: DimensionAxis }> = [];
  for (const piece of pieces) {
    const tokens = piece.replace(/^[\s,;·•-]+/, '').split(/\s+/);
    const head = /^(\d+(?:\.\d+)?)(.*)$/.exec(tokens[0] ?? '');
    if (!head) break; // prose starts here — the measurements are over
    const value = Number(head[1]);
    // The suffix glued to the number is a unit ("24in", "24\"") or an axis
    // letter ("24H"), never both.
    const suffix = head[2].replace(/[^a-z"'′″]/gi, '').toLowerCase();
    let unit = suffix && UNITS[suffix] ? suffix : undefined;
    let axis = suffix && !unit ? AXIS_BY_TOKEN[suffix] : undefined;
    for (const token of tokens.slice(1)) {
      const clean = token.replace(/[^a-z]/gi, '').toLowerCase();
      if (!clean) continue;
      if (!unit && UNITS[clean]?.family === 'length') {
        unit = clean;
        continue;
      }
      const named = AXIS_BY_TOKEN[clean];
      if (named && !axis) {
        axis = named;
        continue;
      }
      break;
    }
    components.push({ value, unit, axis });
  }
  if (components.length < 2) return null;

  // A unit stated once at the end is the unit of every component. A block
  // that states no unit at all ("24H x 10W x 13.75D") is inches: the US
  // feeds these blocks come from quote dimensions that way.
  const shared = [...components].reverse().find((component) => component.unit)?.unit;
  const fallbackUnit = shared ?? (components.some((component) => component.unit) ? undefined : 'in');
  const axes: Partial<Record<DimensionAxis, number>> = {};
  components.forEach((component, index) => {
    const unitToken = component.unit ?? fallbackUnit;
    const unit = unitToken ? UNITS[unitToken] : undefined;
    if (!unit || unit.family !== 'length') return;
    const axis = component.axis ?? order[index];
    if (!axis || axes[axis] !== undefined) return;
    if (!Number.isFinite(component.value) || component.value <= 0) return;
    axes[axis] = component.value * unit.factor;
  });

  return Object.keys(axes).length >= 2 ? axes : null;
}

/**
 * The dimensions this product states, whether as their own specs or inside one
 * composite string. A directly stated axis wins over an axis mined from the
 * size block, so "Height: 16\"" is never overridden by "16\" H" elsewhere.
 */
export function specificationAxes(
  product: UnifiedProduct
): Partial<Record<DimensionAxis, number>> {
  const axes: Partial<Record<DimensionAxis, number>> = {};
  for (const { key, label, value } of productSpecEntries(product)) {
    if (AXIS_KEY_SET.has(key)) {
      const parsed = parseSpecNumber(value);
      if (parsed?.family === 'length' && axes[key as DimensionAxis] === undefined) {
        axes[key as DimensionAxis] = parsed.canonical;
      }
      continue;
    }
    if (!COMPOSITE_SIZE_KEYS.has(key)) continue;
    const mined = parseDimensions(value, label);
    if (!mined) continue;
    for (const axis of DIMENSION_AXES) {
      const number = mined[axis];
      if (number !== undefined && axes[axis] === undefined) axes[axis] = number;
    }
  }
  return axes;
}

/**
 * The product's own label/value pairs. `specifications` is the parser's output;
 * `attributes` is the same data keyed by slug and is the fallback for products
 * built before the spec list was carried through.
 */
function productSpecEntries(
  product: UnifiedProduct
): Array<{ key: string; label: string; value: string }> {
  if (product.specifications?.length) {
    return product.specifications.map((spec) => ({
      key: specKeyOf(spec.label),
      label: spec.label,
      value: spec.value,
    }));
  }
  const attributes = product.attributes;
  if (!attributes) return [];
  return Object.entries(attributes)
    .filter(([key]) => key !== 'brand')
    .map(([key, value]) => ({ key, label: specKeyLabel(key), value }));
}

/** First stated value per normalized key — a repeated label must not count twice. */
function productSpecMap(product: UnifiedProduct): Map<string, string> {
  const map = new Map<string, string>();
  for (const { key, value } of productSpecEntries(product)) {
    if (!key || map.has(key)) continue;
    const trimmed = value?.trim();
    if (!trimmed) continue;
    map.set(key, trimmed);
  }
  return map;
}

/** The value this product states for a spec key, if any. */
export function specValueFor(product: UnifiedProduct, key: string): string | undefined {
  return productSpecMap(product).get(key);
}

/** The number this product states for a spec key, in the facet's canonical unit. */
export function specNumberFor(product: UnifiedProduct, key: string): number | undefined {
  const value = specValueFor(product, key);
  if (value !== undefined) {
    const parsed = parseSpecNumber(value);
    if (parsed) return parsed.canonical;
  }
  // "Height" may only exist inside a composite size block.
  if (AXIS_KEY_SET.has(key)) return specificationAxes(product)[key as DimensionAxis];
  return undefined;
}

function isFacetableValue(value: string): boolean {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > MAX_VALUE_LENGTH) return false;
  if (trimmed.split(' ').length > MAX_VALUE_WORDS) return false;
  if (NOISE_VALUES.has(normalizeSpecValue(trimmed))) return false;
  // "Material Origin" is a heading that lost its value, not a value.
  if (/^(?:material|content|collection|note|origin|caption|description|details)$/i.test(trimmed)) {
    return false;
  }
  return true;
}

interface ValueBucket {
  /** Spelling → times it was stated, so the majority spelling is displayed. */
  spellings: Map<string, number>;
  count: number;
  /** Parse results of every value in this bucket, one entry per product. */
  numbers: ParsedSpecNumber[];
}

interface KeyBucket {
  key: string;
  labelCounts: Map<string, number>;
  values: Map<string, ValueBucket>;
  productCount: number;
}

/** Most frequently stated spelling of one normalized value. */
function representativeSpelling(bucket: ValueBucket): string {
  let best = '';
  let bestCount = -1;
  for (const [spelling, count] of bucket.spellings) {
    if (count > bestCount || (count === bestCount && spelling.length < best.length)) {
      best = spelling;
      bestCount = count;
    }
  }
  return best;
}

function buildKeyBuckets(products: UnifiedProduct[]): Map<string, KeyBucket> {
  const buckets = new Map<string, KeyBucket>();
  for (const product of products) {
    for (const [key, rawValue] of productSpecMap(product)) {
      const value = rawValue.replace(/\s+/g, ' ').trim();
      const normalized = normalizeSpecValue(value);
      if (!normalized) continue;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { key, labelCounts: new Map(), values: new Map(), productCount: 0 };
        buckets.set(key, bucket);
      }
      bucket.productCount += 1;
      const label = specKeyLabel(key);
      bucket.labelCounts.set(label, (bucket.labelCounts.get(label) ?? 0) + 1);
      let valueBucket = bucket.values.get(normalized);
      if (!valueBucket) {
        valueBucket = { spellings: new Map(), count: 0, numbers: [] };
        bucket.values.set(normalized, valueBucket);
      }
      valueBucket.count += 1;
      valueBucket.spellings.set(value, (valueBucket.spellings.get(value) ?? 0) + 1);
      const parsed = parseSpecNumber(value);
      if (parsed) valueBucket.numbers.push(parsed);
    }
  }
  return buckets;
}

/**
 * One numeric range for a key, or null when its values are not one dimension.
 *
 * A key that states one unit and also some bare numbers ("Suction Power:
 * 15,000 Pa" beside "Suction Power: 15000") is one dimension with a sloppy
 * spelling, so the bare numbers join the stated unit rather than forbidding the
 * facet. Two stated units ("Pa" beside "kPa") never merge — their numbers are
 * not comparable without a conversion we do not have.
 */
function rangeFacetFor(bucket: KeyBucket): SpecFacet['range'] | null {
  const parsed: ParsedSpecNumber[] = [];
  for (const valueBucket of bucket.values.values()) parsed.push(...valueBucket.numbers);
  if (parsed.length < RANGE_MIN_PRODUCTS) return null;
  if (parsed.length < bucket.productCount * RANGE_MIN_PARSE_RATIO) return null;

  const measuredFamilies = new Set(
    parsed.map((entry) => entry.family).filter((family) => family !== 'count')
  );
  if (measuredFamilies.size > 1) return null;

  const numbers = parsed.map((entry) => entry.canonical);
  const distinct = new Set(numbers.map((number) => number.toFixed(3)));
  if (distinct.size < RANGE_MIN_DISTINCT_VALUES) return null;
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  if (!(max > min)) return null;

  const measured = [...measuredFamilies][0];
  const unit = measured
    ? (parsed.find((entry) => entry.family === measured)?.unit ?? '')
    : CANONICAL_UNIT.count;
  return { min, max, unit };
}

/** Order of the mined axis facets in the panel; other keys rank after them. */
function axisRank(key: string): number {
  const index = (DIMENSION_AXES as readonly string[]).indexOf(key);
  return index < 0 ? DIMENSION_AXES.length : index;
}

/**
 * Specification facets discovered in the result set. Nothing here is declared
 * up front: the panel lists the properties *these* results state, so a query
 * for coffee tables can offer Shape and Height while a laptop query offers
 * Screen Size and Storage.
 *
 * Facets are ordered by how much of the result set they describe, so a
 * dimension half the listings state leads a dimension three of them state.
 */
export function getSpecFacets(products: UnifiedProduct[]): SpecFacet[] {
  const buckets = buildKeyBuckets(products);
  const facets: Array<{ facet: SpecFacet; coverage: number }> = [];

  for (const bucket of buckets.values()) {
    if (!bucket.key || EXCLUDED_KEYS.has(bucket.key)) continue;
    const label = displayLabel(
      [...bucket.labelCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? bucket.key
    );
    if (!label) continue;

    // A numeric spec is a range only when every stated value measures the same
    // dimension (`rangeFacetFor` decides), otherwise it is a value list.
    const range = rangeFacetFor(bucket);
    if (range) {
      facets.push({
        facet: { key: bucket.key, label, kind: 'range', values: [], range },
        coverage: bucket.productCount,
      });
      continue;
    }

    const values: SpecFacetValue[] = [];
    for (const valueBucket of bucket.values.values()) {
      if (valueBucket.count < MIN_VALUE_PRODUCTS) continue;
      const spelling = representativeSpelling(valueBucket);
      if (!isFacetableValue(spelling)) continue;
      values.push({ value: spelling, count: valueBucket.count });
    }
    if (values.length < 2) continue;
    values.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
    facets.push({
      facet: {
        key: bucket.key,
        label,
        kind: 'values',
        values: values.slice(0, MAX_SPEC_VALUES),
      },
      coverage: bucket.productCount,
    });
  }

  // Dimensions mined out of one composite size block ("24\" H x 10\" W x
  // 13.75\" D") become ranges over the axis, so a listing whose only size is a
  // single text block still offers Height and Width. An axis that also has its
  // own spec key is skipped — the loop above already built that facet from the
  // stated values, and two facets for one property would contradict each other.
  const axisNumbers = new Map<DimensionAxis, number[]>();
  for (const product of products) {
    const axes = specificationAxes(product);
    for (const axis of DIMENSION_AXES) {
      const number = axes[axis];
      if (number === undefined) continue;
      const list = axisNumbers.get(axis);
      if (list) list.push(number);
      else axisNumbers.set(axis, [number]);
    }
  }
  for (const [axis, numbers] of axisNumbers) {
    if (buckets.has(axis) || numbers.length < RANGE_MIN_PRODUCTS) continue;
    if (new Set(numbers.map((number) => number.toFixed(3))).size < RANGE_MIN_DISTINCT_VALUES) {
      continue;
    }
    const min = Math.min(...numbers);
    const max = Math.max(...numbers);
    if (!(max > min)) continue;
    facets.push({
      facet: {
        key: axis,
        label: specKeyLabel(axis),
        kind: 'range',
        values: [],
        range: { min, max, unit: 'in' },
      },
      coverage: numbers.length,
    });
  }

  return facets
    .sort(
      (a, b) =>
        b.coverage - a.coverage ||
        // Height, width, depth read the way a size block is written.
        axisRank(a.facet.key) - axisRank(b.facet.key) ||
        b.facet.values.length - a.facet.values.length ||
        a.facet.label.localeCompare(b.facet.label)
    )
    .slice(0, MAX_SPEC_FACETS)
    .map((entry) => entry.facet);
}

/**
 * Whether a product satisfies one value facet. Values OR together inside a
 * key; a product that never stated the spec is excluded, exactly as the brand
 * and condition facets behave.
 */
export function matchesSpecValues(
  product: UnifiedProduct,
  key: string,
  selected: readonly string[]
): boolean {
  if (selected.length === 0) return true;
  const actual = specValueFor(product, key);
  if (actual === undefined) return false;
  const normalized = normalizeSpecValue(actual);
  return selected.some((value) => normalizeSpecValue(value) === normalized);
}

/** Whether a product's numeric spec falls inside the bounds (canonical unit). */
export function matchesSpecRange(
  product: UnifiedProduct,
  key: string,
  range: SpecRange
): boolean {
  if (range.min === undefined && range.max === undefined) return true;
  const value = specNumberFor(product, key);
  if (value === undefined) return false;
  if (range.min !== undefined && value < range.min) return false;
  if (range.max !== undefined && value > range.max) return false;
  return true;
}

/** Compact display for a bound: 12, 12.5, 1,234. No trailing zeros. */
export function formatSpecNumber(value: number): string {
  return Number.isInteger(value)
    ? value.toLocaleString()
    : Number(value.toFixed(2)).toLocaleString();
}

/** "12–36 in", "≥ 36 in", "≤ 12 in" — the label a range chip and slider share. */
export function formatSpecRange(range: SpecRange): string {
  const unit = range.unit ? ` ${range.unit}` : '';
  if (range.min !== undefined && range.max !== undefined) {
    return `${formatSpecNumber(range.min)}–${formatSpecNumber(range.max)}${unit}`;
  }
  if (range.min !== undefined) return `≥ ${formatSpecNumber(range.min)}${unit}`;
  if (range.max !== undefined) return `≤ ${formatSpecNumber(range.max)}${unit}`;
  return '';
}
