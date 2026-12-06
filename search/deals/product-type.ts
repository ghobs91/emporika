import type { UnifiedProduct } from '@/types/unified';

/**
 * Coarse product types, used only to keep the deals page varied.
 *
 * A discount-only ranking converges on whatever aisle the retailer discounts
 * hardest that hour — nine cookware sets, then four robot vacuums. Slickdeals
 * reads as a *spread* of things on sale, so selection caps how many deals of
 * one type may appear. These buckets are the smallest thing that produces that
 * spread without hand-labeling a catalog.
 */
export type ProductType =
  | 'vacuum'
  | 'tv'
  | 'phone'
  | 'laptop'
  | 'audio'
  | 'camera'
  | 'tools'
  | 'appliance'
  | 'cookware'
  | 'furniture'
  | 'footwear'
  | 'apparel'
  | 'fitness'
  | 'gaming'
  | 'toy'
  | 'other';

/** First match wins, so the more specific phrase is listed first. */
const TYPE_KEYWORDS: ReadonlyArray<readonly [ProductType, readonly string[]]> = [
  ['vacuum', ['vacuum', 'stick vac', 'cordless vac', 'robot mop']],
  ['tv', ['television', 'oled tv', 'qled', 'smart tv', ' tv ', ' tv,', '4k tv']],
  ['phone', ['smartphone', 'cell phone', 'iphone', 'galaxy s', 'pixel ']],
  ['laptop', ['laptop', 'notebook', 'chromebook', 'macbook']],
  ['camera', ['camera', 'lens', 'tripod', 'webcam']],
  ['audio', ['headphone', 'earbud', 'soundbar', 'speaker', 'turntable', 'microphone']],
  ['tools', ['drill', 'impact driver', 'circular saw', 'tool kit', 'wrench', 'socket set']],
  [
    'appliance',
    [
      'refrigerator',
      'microwave',
      'cooktop',
      'wall oven',
      'dishwasher',
      'washer',
      'dryer',
      'air fryer',
      'coffee maker',
      'blender',
      'pressure cooker',
      'slow cooker',
      'multicooker',
      'printer',
    ],
  ],
  [
    'cookware',
    ['pots and pans', 'cookware', 'skillet', 'frying pan', 'bakeware', 'dutch oven', 'pan set'],
  ],
  ['furniture', ['desk', 'chair', 'sofa', 'mattress', 'bed frame', 'shelving']],
  ['footwear', ['shoes', 'sneaker', 'boots', 'sandals', 'slippers']],
  ['apparel', ['hoodie', 'pants', 'jacket', 'shirt', 'sweater', 'sweatpants', 'dress']],
  [
    'fitness',
    ['dumbbell', 'resistance band', 'yoga', 'treadmill', 'weight vest', 'vibration plate', 'kettlebell'],
  ],
  ['gaming', ['game console', 'nintendo', 'playstation', 'xbox', 'racing wheel', 'controller']],
  ['toy', ['lego', 'toy', 'puzzle', 'board game', 'action figure', 'doll']],
];

/** Claims about care and compatibility, not about what the product is. */
const NOISE_PHRASES =
  /\b(?:(?:dishwasher|washer|freezer|microwave|oven)\s+)+(?:safe|compatible)\b|\bcompatible with\b|\bfor (?:xbox|playstation|nintendo)\b/g;

export function productType(product: Pick<UnifiedProduct, 'name' | 'category'>): ProductType {
  // Normalize first, then strip care/compatibility phrases: titles write them
  // as "Dishwasher-Safe", "for Xbox", which a raw regex on the title misses.
  const haystack = ` ${product.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(NOISE_PHRASES, ' ')
    .replace(/\s+/g, ' ')} `;
  for (const [type, keywords] of TYPE_KEYWORDS) {
    if (keywords.some((keyword) => haystack.includes(keyword))) return type;
  }
  return 'other';
}
