/**
 * Product attributes mined from retailer description / specification text.
 *
 * Retailers publish far more than a paragraph: Walmart ships a
 * `"<B>Brand</B>: Roborock<BR><B>Mop Type</B>: Roller"` block inside its short
 * description, Amazon ships bullet features, Best Buy ships a marketing
 * paragraph, and eBay/Shopify listings carry the same label/value vocabulary in
 * their HTML. Before this module that text was displayed in the product modal
 * and thrown away everywhere else, so the rest of the app could not say that a
 * listing *is* a Roborock with a roller mop.
 *
 * Extraction is deterministic and explainable:
 *
 *   1. The description is decoded and reduced to plain text once.
 *   2. `Label: value` pairs are parsed from it (plus any structured specs the
 *      adapter already holds), deduplicated by label.
 *   3. The brand comes from the retailer's own brand field, then from an
 *      explicit `Brand:` / `Manufacturer:` spec, and only then from a
 *      *recognised* brand that opens the title. An arbitrary first word is
 *      never treated as a brand — that was removed in 5d79174 because
 *      "Waterproof" and "Replacement" were being reported as manufacturers.
 *   4. Feature tags are the spec values (a roller mop type is a feature), the
 *      contents of a `Features` spec, and Amazon-style bullet lists.
 *
 * Nothing here guesses a brand from a trusted-sounding word, and nothing here
 * reads a description to decide what a product *is* for row composition — the
 * department rules in `search/department.ts` still own that.
 */

import { matchBrandInText } from './deals/brands';

/** One `label: value` pair published by a retailer. */
export interface ProductSpec {
  label: string;
  value: string;
}

/** Flat, slug-keyed view of the same pairs, convenient for filters. */
export type ProductAttributes = Record<string, string>;

export interface ProductAttributeInput {
  title?: string | null;
  description?: string | null;
  /** The retailer's own brand field, when it has one. */
  brand?: string | null;
  /** Specs a provider publishes structurally (not inside the description). */
  extraSpecs?: ProductSpec[];
}

export interface ExtractedProductAttributes {
  /** Resolved brand, or `undefined` when the API never states one. */
  brand?: string;
  /** Plain-text description, HTML stripped and whitespace collapsed. */
  description?: string;
  specifications: ProductSpec[];
  attributes: ProductAttributes;
  features: string[];
}

/** Caps keep a 50-product response from carrying a page of prose per item. */
const MAX_DESCRIPTION_LENGTH = 1_600;
const MAX_SPECS = 16;
const MAX_SPEC_LABEL_LENGTH = 60;
const MAX_SPEC_VALUE_LENGTH = 240;
const MAX_FEATURES = 12;
/** A title is a weaker source than a description, so it contributes fewer tags. */
const TITLE_FEATURE_LIMIT = 5;
/** A title's trailing variant/listicle segment is packaging, not a property. */
const TITLE_VARIANT_SEGMENT =
  /^(?:black|white|blue|red|green|grey|gray|silver|gold|pink|purple|beige|brown|orange|yellow|teal|navy|clear|transparent|new|brand new|open box|refurbished|renewed|used|like new|free shipping|fast shipping|small|medium|large|xl|xxl|one size|\d+ ?(?:pack|pcs?|count|ct|oz|ml|l|gb|tb|inch|in|cm|mm|ft))$/i;
const MAX_FEATURE_LENGTH = 80;
const MAX_ATTRIBUTES = 24;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  reg: '®',
  trade: '™',
  copy: '©',
  hellip: '…',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  deg: '°',
  times: '×',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
};

/** Decode the HTML entities retailers actually emit in API payloads. */
export function decodeHtmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (match, entity: string) => {
    if (entity.startsWith('#')) {
      const hex = entity[1]?.toLowerCase() === 'x';
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/**
 * Reduce a retailer description to plain text.
 *
 * Block-level boundaries become newlines (and list items keep a bullet) so the
 * modal can render the description as the retailer wrote it, and so spec
 * parsing can work line by line instead of guessing where an item ends.
 */
export function descriptionToText(description?: string | null): string | undefined {
  if (typeof description !== 'string' || !description.trim()) return undefined;

  const text = decodeHtmlEntities(
    description
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|ul|ol|table)>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '\n• ')
      .replace(/<[^>]*>/g, ' ')
  )
    .replace(/\r/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    // "<B>Brand</B>: Roborock" leaves a space before the colon
    .replace(/\s+:/g, ':')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');

  if (!text) return undefined;
  return text.length > MAX_DESCRIPTION_LENGTH
    ? `${text.slice(0, MAX_DESCRIPTION_LENGTH).trimEnd()}…`
    : text;
}

const SMALL_LABEL_WORDS = new Set([
  'and',
  'or',
  'of',
  'for',
  'with',
  'per',
  'to',
  'in',
  'on',
  'by',
  'x',
]);

const REJECTED_LABELS = new Set([
  'a',
  'an',
  'and',
  'it',
  'its',
  'the',
  'this',
  'that',
  'these',
  'those',
  'we',
  'our',
  'you',
  'your',
  'they',
  'there',
  'here',
  'so',
  'if',
  'when',
  'while',
  'http',
  'https',
  'www',
]);

const GENERIC_BRANDS = new Set([
  '',
  '-',
  '--',
  'n/a',
  'na',
  'none',
  'null',
  'unknown',
  'unbranded',
  'generic',
  'no brand',
  'not applicable',
  'assorted',
]);

const BRAND_LABELS = /^(brand|brand name|manufacturer|marca)$/i;

/**
 * Headings that introduce a block of data (a feature list, the spec table,
 * the prose description). They are containers, not properties: keeping them
 * would put a comma-separated feature dump in the specifications grid.
 */
const SECTION_LABELS =
  /^(?:key\s+features?|features?|highlights?|overview|description|product\s+description|about\s+this\s+item|technical\s+(?:details|specifications?)|specifications?|specs)$/i;
const FEATURE_LABELS = /^features?$/i;
/** "Product type: Robot vacuum" already is the feature — "… Product" adds nothing. */
const GENERIC_TYPE_BASES = /^(?:product|item|unit|device|model|package|kind|category)$/;

/** Labels whose value describes the package, not a usable property. */
const NON_FEATURE_LABEL = /(dimension|weight|size|measurement|colou?r|upc|sku|mpn|model|item number|assembled product|shipping|warranty|internal)/i;

/**
 * Labels that are genuinely specification names. A long sentence value is only
 * accepted for one of these — marketing headings such as "Designed for Homes
 * with Pets and Kids: The Dual Anti-Tangle System keeps hair from wrapping…"
 * have the shape `Label: value` too and are not properties.
 */
const SPEC_LABEL_VOCAB = /\b(brand|manufacturer|model|mpn|sku|upc|ean|gtin|color|colour|material|dimensions?|weight|size|capacity|battery|battery life|voltage|wattage|power|wireless|connectivity|compatibility|warranty|features?|includes?|package|energy|finish|shape|style|type|count|quantity|length|width|height|depth|diameter|screen|display|storage|memory|processor|resolution|operating system|ports?|sensors?|noise|runtime|run time|suction|coverage|filtration|filter)\b/i;

/**
 * True when a `Label: value` pair is really a marketing paragraph. Real spec
 * values are short and are not written as sentences; a long value is only kept
 * when the label is a known specification name.
 */
function isProsePair(label: string, value: string): boolean {
  if (SPEC_LABEL_VOCAB.test(label)) return false;
  if (value.length <= 90 && !/[.!?]$/.test(value)) return false;
  return true;
}

function isPlausibleLabel(label: string): boolean {
  const trimmed = label.trim();
  if (trimmed.length < 2 || trimmed.length > MAX_SPEC_LABEL_LENGTH) return false;
  if (REJECTED_LABELS.has(trimmed.toLowerCase())) return false;
  const words = trimmed.split(/\s+/);
  if (words.length > 8) return false;
  // "Self-emptying base Technical Details" is a truncated heading, not a label.
  if (/(?:technical\s+(?:details|specifications?)|specifications?|features?)$/i.test(trimmed)) {
    return false;
  }
  if (!/^[([{"']?[A-Z0-9]/.test(trimmed)) return false;
  // Short labels are written in sentence case by real retailers ("Product
  // type", "Suction power", "Battery life"); longer ones must be Title Case,
  // because "This vacuum cleaner features a large bin" is a sentence.
  if (words.length <= 4) return true;
  return words.slice(1).every((word) => {
    const bare = word.replace(/^[("'[{]+/, '').replace(/[)"'\]}.,:;]+$/, '');
    if (!bare) return true;
    return /^[A-Z0-9]/.test(bare) || SMALL_LABEL_WORDS.has(bare.toLowerCase());
  });
}

function cleanValue(value: string): string {
  const cleaned = value
    // Retailers ship stylised Unicode (𝗨𝗹𝘁𝗿𝗮-𝗣𝗼𝘄𝗲𝗿𝗳𝘂𝗹, ™, ½). NFKC
    // folds it back to the plain characters a shopper can search for.
    .normalize('NFKC')
    .replace(/^[\s,;|•·:\-–—]+/, '')
    .replace(/[\s,;|•·:\-–—]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > MAX_SPEC_VALUE_LENGTH
    ? `${cleaned.slice(0, MAX_SPEC_VALUE_LENGTH).trimEnd()}…`
    : cleaned;
}

/** Parse every `Label: value` pair out of one line of description text. */
function parseSpecsFromLine(line: string): ProductSpec[] {
  // A bullet ("• Dual anti-tangle brushes: prevents hair wrap") is a feature
  // sentence, not a spec pair, so only line starts, semicolons, pipe/dash
  // separators and double spaces can introduce a label.
  const labelPattern =
    /(^|[;|]\s*|\s+[-–—]\s+|\s{2,})([A-Z][A-Za-z0-9 /&().'’+\-]{0,60}?):\s+/g;
  const matches: { label: string; index: number; valueStart: number }[] = [];

  let match: RegExpExecArray | null;
  while ((match = labelPattern.exec(line)) !== null) {
    const label = match[2].trim();
    if (isPlausibleLabel(label)) {
      matches.push({
        label,
        index: match.index + match[1].length,
        valueStart: labelPattern.lastIndex,
      });
      if (matches.length >= MAX_SPECS) break;
    }
  }

  const specs: ProductSpec[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i];
    const next = matches[i + 1];
    const rawValue = line.slice(
      current.valueStart,
      next ? next.index : line.length
    );
    const value = cleanValue(rawValue);
    if (value && !isProsePair(current.label, value)) {
      specs.push({ label: current.label, value });
    }
  }
  return specs;
}

function specKey(label: string): string {
  return label.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Parse `Label: value` pairs, provider-supplied specs first, then text. */
export function parseSpecifications(
  descriptionText?: string | null,
  extraSpecs: ProductSpec[] = []
): ProductSpec[] {
  const specs: ProductSpec[] = [];
  const seen = new Set<string>();

  const add = (spec: ProductSpec) => {
    const label = cleanValue(spec.label);
    const value = cleanValue(spec.value);
    if (!label || !value || !isPlausibleLabel(label)) return;
    if (SECTION_LABELS.test(label)) return;
    const key = specKey(label);
    if (seen.has(key)) return;
    seen.add(key);
    // "Brand: roborock" in a description should read like the retailer field.
    specs.push({ label, value: BRAND_LABELS.test(label) ? displayBrand(value) : value });
  };

  for (const spec of extraSpecs) add(spec);

  if (descriptionText) {
    for (const line of descriptionText.split('\n')) {
      for (const spec of parseSpecsFromLine(line)) add(spec);
      if (specs.length >= MAX_SPECS) break;
    }
  }

  return specs.slice(0, MAX_SPECS);
}

function splitFeatureList(value: string): string[] {
  return value
    .split(/[,;|•·\n]+/)
    .map((part) => cleanValue(part))
    .filter((part) => part.length > 1);
}

/**
 * Feature tags for a product.
 *
 * A spec value is itself a property a shopper filters on ("Roller" from
 * `Mop Type`), so values become tags in addition to the explicit `Features`
 * list; `Mop Type: Roller` also yields "Roller Mop", which is how the feature is
 * named in conversation. When no labelled specs exist at all, Amazon-style
 * bullet lists are used instead of splitting prose on commas.
 */
/**
 * Title-only fallback: ``Roborock Q7 …, 8000Pa Suction, Self-Emptying`` states
 * two properties the retailer description never repeats.
 */
function extractTitleFeatures(
  title: string | null | undefined,
  brand: string | undefined
): string[] {
  if (!title) return [];
  const brandToken = brand ? brand.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() : '';
  const features: string[] = [];
  const seen = new Set<string>();
  for (const segment of title.split(/\s*[,|/]\s*|\s+[-–—]\s+/)) {
    const value = cleanValue(segment).replace(/[.,;\s]+$/, '');
    if (value.length < 3 || value.length > MAX_FEATURE_LENGTH) continue;
    // The segment naming the brand is the product, not one of its properties.
    if (brandToken && value.toLowerCase().includes(brandToken)) continue;
    // "… with Microphone, Black" ends in a variant, which is not a feature.
    if (TITLE_VARIANT_SEGMENT.test(value)) continue;
    if (/^[\d.,\s/-]+$/.test(value)) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    features.push(value);
    if (features.length >= TITLE_FEATURE_LIMIT) break;
  }
  return features;
}

function extractFeatureTags(
  specs: ProductSpec[],
  descriptionText?: string | null
): string[] {
  const features: string[] = [];
  const seen = new Set<string>();

  const add = (raw: string) => {
    const value = cleanValue(raw);
    if (value.length <= 1 || value.length > MAX_FEATURE_LENGTH) return;
    if (/^[\d.,\s/-]+$/.test(value)) return;
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    features.push(value);
  };

  for (const spec of specs) {
    const label = spec.label.toLowerCase();
    if (FEATURE_LABELS.test(label)) {
      for (const feature of splitFeatureList(spec.value)) add(feature);
      continue;
    }
    if (BRAND_LABELS.test(label)) continue;
    if (!NON_FEATURE_LABEL.test(label)) {
      // "Vacuuming and mopping - Suitable for hard floors" is two features.
      for (const part of spec.value.split(/\s+[-–—]\s+/)) add(part);
    }
    // "Mop Type" → "Roller Mop": the property name is part of the feature.
    // Only a single-word property expands — "Product type: Robot vacuum"
    // would otherwise become the nonsense tag "Robot vacuum Product".
    const base = label.replace(/\s*type$/, '');
    if (base !== label && /^[a-z]+ type$/.test(label) && !GENERIC_TYPE_BASES.test(base)) {
      add(`${spec.value} ${base.charAt(0).toUpperCase()}${base.slice(1)}`);
    }
  }

  if (descriptionText) {
    const specLabels = new Set(specs.map((spec) => specKey(spec.label)));
    const truncated = descriptionText.endsWith('…');
    for (const feature of splitFeatureBullets(descriptionText, specLabels, truncated)) {
      add(feature);
    }
  }

  return features.slice(0, MAX_FEATURES);
}

/**
 * Section headings that introduce a bullet list, and headings that end it.
 * Real payloads: "Key Features: - Advanced cleaning technology … - Powerful
 * 10,000Pa suction … Technical Details: Weight: 8 lb".
 */
const FEATURE_HEADING =
  /\b(?:key\s+features?|features?|highlights?|what'?s\s+(?:in\s+the\s+box|included))\s*[:\-–—]/i;
const FEATURE_STOP =
  /\b(?:technical\s+(?:details|specifications?)|specifications?|product\s+details|about\s+this\s+item|reviews?|warranty\s+info)\s*[:\-–—]/i;

/**
 * "Features: Self-emptying, Mop washing, App control" — a comma list inline.
 * A line that opens a dash bullet list (`Features: - suction - mopping`) is
 * left to the section splitter instead.
 */
const INLINE_FEATURES =
  /(?:^|\n)[ \t]*(?:key\s+)?features?[ \t]*:[ \t]*(?![ \t]*[-–—])([^\n]+)/gi;

function collectInlineFeatureValues(descriptionText: string): string[] {
  const values: string[] = [];
  for (const match of descriptionText.matchAll(INLINE_FEATURES)) {
    values.push(...match[1].split(/[,;|]+/));
  }
  return values;
}

/**
 * Split a marketing paragraph into the bullet items the retailer wrote.
 * Only bullet-shaped fragments survive: a sentence that merely happens to
 * contain a dash ("T-fal — nonstick") or a long paragraph line is not a feature.
 */
function splitFeatureBullets(
  descriptionText: string,
  specLabels: Set<string> = new Set(),
  /** True when the description was cut at MAX_DESCRIPTION_LENGTH. */
  truncated = false
): string[] {
  const inline = collectInlineFeatureValues(descriptionText);
  const body = descriptionText.replace(INLINE_FEATURES, '\n');
  const headingAfterInline = FEATURE_HEADING.exec(body);
  let scoped = body;
  if (headingAfterInline) {
    scoped = body.slice(headingAfterInline.index + headingAfterInline[0].length);
    const stop = FEATURE_STOP.exec(scoped);
    if (stop && stop.index > 0) scoped = scoped.slice(0, stop.index);
  }

  const bullets = headingAfterInline
    ? scoped.split(/\s*[•·|]\s*|\s+[-–—]\s+|\n+/)
    : body
        .split('\n')
        .filter((line) => line.includes('•') || line.includes('·'))
        .flatMap((line) => line.split(/\s*[•·]\s*/));

  const cleaned = [...inline, ...bullets]
    .map((part) => cleanValue(part).replace(/[.,;\s]+$/, ''))
    .filter((part) => {
      if (part.length < 3 || part.length > MAX_FEATURE_LENGTH) return false;
      if (/^(?:key\s+features?|features?|highlights?|technical\w*|details?)$/i.test(part)) {
        return false;
      }
      // "Brand: roborock" inside a features section is a spec, not a feature —
      // but "Dual anti-tangle brushes: prevents hair wrap" is a real bullet.
      const pair = /^([A-Z][A-Za-z0-9 /&().'’+\-]{1,40}):\s+\S/.exec(part);
      if (pair && specLabels.has(pair[1].toLowerCase())) return false;
      return true;
    });

  // The final bullet of a truncated description is a half-sentence such as
  // "Technica", so it is dropped rather than shown as a feature.
  return truncated && cleaned.length > 0 ? cleaned.slice(0, -1) : cleaned;
}

function cleanBrand(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const brand = decodeHtmlEntities(raw)
    .replace(/[®™©]/g, ' ')
    .replace(/^brand\s*:\s*/i, ' ')
    .replace(/[\s,;:.]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!brand || brand.length < 2 || brand.length > 80) return undefined;
  if (GENERIC_BRANDS.has(brand.toLowerCase())) return undefined;
  if (!/[a-z]/i.test(brand)) return undefined;
  return displayBrand(brand);
}

/**
 * One casing for a brand across listings: a title that reads "roborock Qrevo"
 * and a field that reads "Roborock" are the same manufacturer, and the UI
 * should not show both spellings side by side. Mixed-case input is preserved
 * verbatim; an all-lowercase brand is title-cased.
 */
/**
 * Brand names whose styling the lexicon's lowercase token loses. Keyed by the
 * normalized token so "LEVIS", "Levis" and "levis" all render one way.
 */
const BRAND_DISPLAY: Record<string, string> = {
  levis: "Levi's",
  asus: 'ASUS',
  lg: 'LG',
  hp: 'HP',
  jbl: 'JBL',
  msi: 'MSI',
  ge: 'GE',
  rca: 'RCA',
  dkny: 'DKNY',
  yeti: 'YETI',
  'the north face': 'The North Face',
};

function displayBrand(brand: string): string {
  const key = brand.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const styled = BRAND_DISPLAY[key];
  if (styled) return styled;
  return brand
    .split(' ')
    .map((word) => {
      // "3M" and "2XU" carry their own casing, so digits mean leave it alone.
      if (/\d/.test(word)) return word;
      const lower = word.toLowerCase();
      if (!/^[a-z][a-z0-9'’&.-]*$/.test(lower)) return word;
      return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
    })
    .join(' ');
}


/**
 * Words a retailer prefixes to a title without changing the brand
 * ("Restored Apple iPhone", "Open Box Nintendo Switch").
 */
const LEADING_QUALIFIERS =
  /^(?:(?:restored|renewed|refurbished|open[\s-]*box|new|used|pre[\s-]*owned|like[\s-]*new)\s+)+/i;

/**
 * The brand this listing states, in the only order that stays honest:
 * the retailer's field, an explicit brand spec, then a known brand opening the
 * title.
 */
export function resolveProductBrand(
  input: Pick<ProductAttributeInput, 'title' | 'brand'>,
  specs: ProductSpec[] = []
): string | undefined {
  const fromField = cleanBrand(input.brand);
  if (fromField) return fromField;

  const brandSpec = specs.find((spec) => BRAND_LABELS.test(spec.label));
  const fromSpec = cleanBrand(brandSpec?.value);
  if (fromSpec) return fromSpec;

  if (typeof input.title !== 'string' || !input.title.trim()) return undefined;
  const titleBody = input.title.replace(LEADING_QUALIFIERS, '').trimStart();
  const match = matchBrandInText(titleBody);
  // A title that only *mentions* a brand ("Replacement Filter for Roborock")
  // describes compatibility, not identity.
  if (!match || match.index !== 0) return undefined;
  return cleanBrand(match.text);
}

function slug(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Parse a listing's description and brand into reusable product data.
 * Deterministic: same input, same attributes, no network and no model.
 */
export function extractProductAttributes(
  input: ProductAttributeInput
): ExtractedProductAttributes {
  const description = descriptionToText(input.description);
  const parsedSpecs = parseSpecifications(description, input.extraSpecs);
  const brand = resolveProductBrand(
    {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.brand !== undefined ? { brand: input.brand } : {}),
    },
    parsedSpecs
  );
  // The brand is rendered as its own line, so repeating it in the spec grid
  // ("Brand: Roborock") is noise.
  const specifications = parsedSpecs.filter(
    (spec) => !BRAND_LABELS.test(spec.label.toLowerCase())
  );
  // A title-only listing (common on eBay) still states its properties inline:
  // "… , 8000Pa Suction, Self-Emptying".
  const describedFeatures = extractFeatureTags(specifications, description);
  const features =
    describedFeatures.length > 0
      ? describedFeatures
      : extractTitleFeatures(input.title, brand);

  const attributes: ProductAttributes = {};
  if (brand) attributes.brand = brand;
  for (const spec of specifications) {
    if (Object.keys(attributes).length >= MAX_ATTRIBUTES) break;
    const key = slug(spec.label);
    if (!key || attributes[key] !== undefined) continue;
    attributes[key] = spec.value;
  }

  return {
    ...(brand ? { brand } : {}),
    ...(description ? { description } : {}),
    specifications,
    attributes,
    features,
  };
}
