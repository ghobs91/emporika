// ── Product type taxonomy ───────────────────────────────────────────────
//
// A department is not a product type. "Electronics" is a shelf; "headphones"
// is what a shopper is actually looking at. Rows built from a department list
// alone end up all-headphones or all-shoes, because one deep result set from
// one keyword query can fill a whole row (see search/diversity.ts).
//
// This module maps a listing to a *product type* — a deterministic, ordered
// keyword table. It is deliberately not an ML classifier:
//
//   · deterministic — same title in, same type out, no model, no randomness;
//   · ordered — compound/accessory types are matched before the thing they
//     attach to, so "case for iPhone" is `phone-cases`, not `phones`;
//   · fallible by design — when nothing matches we fall back to the retailer's
//     own category string and finally to `other`. `other` is a real answer:
//     the row composition treats it as one bucket and caps it like any other.
//
// The table is small on purpose. Every type here is one the home-page rows can
// actually fill; adding a type is a one-line change plus a test case.

import type { ProductCategory } from '@/types/categories';

export type ProductTypeId = string;

interface TypeRule {
  /** Canonical slug. Stable: it is persisted in event logs and bandit arms. */
  type: ProductTypeId;
  /** Human label, used in logs and row metadata. */
  label: string;
  /** Department the type belongs to, used to file recommendations. */
  department: Exclude<ProductCategory, 'all'>;
  /**
   * Word-boundary alternation, most specific first within a type. A type is
   * matched as soon as any of its patterns hits, so patterns that would also
   * match a *different* type must be listed in the earlier position.
   */
  patterns: string[];
}

/**
 * Rules in match order. Compound and accessory types come before the base
 * product; broad nouns ("computer", "audio") come after the specific devices
 * so a "gaming laptop" is a laptop rather than generic electronics.
 *
 * One ordering rule outranks the department grouping: **a container beats its
 * contents.** "Laptop Backpack", "iPad sleeve" and "Laptop Duffel" all name a
 * device in their title, and the electronics device rules sit above the fashion
 * bags rules, so a laptop backpack used to classify as `laptops` and lead the
 * electronics carousel (observed live 2026-12-06). Bags are matched first for
 * the same reason `phone-cases` matches before `phones`.
 */
export const PRODUCT_TYPE_RULES: readonly TypeRule[] = [
  // ── Carriers (before the devices they carry) ──────────────────────────
  { type: 'backpacks', label: 'Backpacks', department: 'fashion', patterns: ['backpacks?', 'laptop bags?', 'school bags?', 'duffels?', 'roll[- ]?tops?', 'weekenders?', 'messenger bags?', 'diaper bags?'] },
  { type: 'handbags', label: 'Bags', department: 'fashion', patterns: ['handbags?', 'purses?', 'totes?', 'crossbody bags?', 'shoulder bags?', 'clutches?', 'duffel bags?', 'luggage', 'suitcases?'] },

  // ── Electronics ───────────────────────────────────────────────────────
  { type: 'tv-mounts', label: 'TV mounts', department: 'electronics', patterns: ['tv mount', 'tv wall mount', 'tv bracket', 'wall mount for tv'] },
  { type: 'phone-cases', label: 'Phone cases', department: 'electronics', patterns: ['phone case', 'iphone case', 'case for iphone', 'galaxy case', 'silicone case'] },
  // Brand-only Shopify titles ("Crusher® ANC 2", "Dime® Evo") carry no product
  // noun at all, so the audio-only brands are named here. Without them those
  // listings fall to `other` and every per-type cap counts them as a different
  // product type — a shelf of twelve Skullcandy headphones looks diverse.
  { type: 'headphones', label: 'Headphones & earbuds', department: 'electronics', patterns: ['headphones?', 'earbuds?', 'earphones?', 'airpods?', 'gaming headset', 'in-ear monitors?', 'skullcandy', 'raycon', 'shokz'] },
  { type: 'speakers', label: 'Speakers', department: 'electronics', patterns: ['speakers?', 'sound ?bars?', 'subwoofers?', 'bluetooth speaker', 'home audio'] },
  { type: 'laptops', label: 'Laptops', department: 'electronics', patterns: ['laptops?', 'chromebooks?', 'macbooks?', 'notebook comput(er|ers)', 'gaming laptop'] },
  { type: 'tablets', label: 'Tablets', department: 'electronics', patterns: ['tablets?', 'ipads?', 'e-?readers?', 'kindles?'] },
  { type: 'monitors', label: 'Monitors', department: 'electronics', patterns: ['monitors?', 'computer display', 'gaming monitor'] },
  { type: 'keyboards', label: 'Keyboards', department: 'electronics', patterns: ['keyboards?', 'mechanical keyboard'] },
  { type: 'mice', label: 'Mice', department: 'electronics', patterns: ['computer mice?', 'wireless mouse', 'gaming mouse', 'trackballs?'] },
  { type: 'printers', label: 'Printers', department: 'electronics', patterns: ['printers?', 'scanners?', 'ink ?tank', 'laserjet'] },
  { type: 'cameras', label: 'Cameras', department: 'electronics', patterns: ['cameras?', 'dslr', 'mirrorless', 'lenses', 'gopros?', 'action cam(era)?s?'] },
  { type: 'drones', label: 'Drones', department: 'electronics', patterns: ['drones?', 'quadcopters?'] },
  { type: 'projectors', label: 'Projectors', department: 'electronics', patterns: ['projectors?'] },
  { type: 'smartwatches', label: 'Smartwatches', department: 'electronics', patterns: ['smart ?watch(es)?', 'apple watch', 'fitbit', 'fitness tracker', 'wearable'] },
  { type: 'phones', label: 'Phones', department: 'electronics', patterns: ['smartphones?', 'cell ?phones?', 'mobile phones?', 'iphones?', 'pixel [0-9]', 'galaxy s[0-9]'] },
  { type: 'chargers', label: 'Chargers & power', department: 'electronics', patterns: ['chargers?', 'power banks?', 'power adapters?', 'charging (station|dock|cable)', 'usb-?c cable'] },
  { type: 'cables', label: 'Cables & adapters', department: 'electronics', patterns: ['hdmi cables?', 'usb cables?', 'adapters?', 'dongles?', 'extension cords?'] },
  { type: 'routers', label: 'Networking', department: 'electronics', patterns: ['routers?', 'modems?', 'mesh wifi', 'wi-?fi (system|extender)', 'network switch'] },
  { type: 'smart-home', label: 'Smart home', department: 'electronics', patterns: ['smart home', 'alexa', 'echo dot', 'google nest', 'smart (bulbs?|plugs?|thermostats?|lock)', 'video doorbell', 'security cameras?'] },
  { type: 'gaming-consoles', label: 'Game consoles', department: 'electronics', patterns: ['playstation', 'xbox', 'nintendo switch', 'gaming console', 'steam deck'] },
  { type: 'video-games', label: 'Video games', department: 'electronics', patterns: ['video games?', 'game software', 'ps5 games?', 'xbox games?'] },
  { type: 'gpu', label: 'PC components', department: 'electronics', patterns: ['graphics cards?', 'geforce', 'radeon', 'rtx [0-9]', 'processors?', 'motherboards?', 'sdds?', 'ssds?', 'hard drives?', 'memory ram'] },
  { type: 'tvs', label: 'TVs', department: 'electronics', patterns: ['tvs?', 'televisions?', 'oled', 'qled', 'smart tv'] },

  // ── Home & kitchen ────────────────────────────────────────────────────
  { type: 'air-fryers', label: 'Air fryers', department: 'home', patterns: ['air fryers?', 'air fryer'] },
  { type: 'coffee-makers', label: 'Coffee makers', department: 'home', patterns: ['coffee makers?', 'espresso', 'keurig', 'nespresso', 'coffee grinders?', 'french press'] },
  { type: 'cookware', label: 'Cookware', department: 'home', patterns: ['cookware', 'pots? and pans?', 'frying pans?', 'skillets?', 'dutch ovens?', 'knife sets?', 'cutting boards?', 'bakeware'] },
  { type: 'blenders', label: 'Blenders & mixers', department: 'home', patterns: ['blenders?', 'stand mixers?', 'hand mixers?', 'food processors?', 'juicers?', 'toasters?', 'toaster ovens?'] },
  { type: 'vacuums', label: 'Vacuums', department: 'home', patterns: ['vacuums?', 'vacuum cleaners?', 'robot vacuum', 'carpet cleaners?', 'steam mops?'] },
  { type: 'air-purifiers', label: 'Air treatment', department: 'home', patterns: ['air purifiers?', 'humidifiers?', 'dehumidifiers?', 'air quality monitor'] },
  { type: 'heaters-fans', label: 'Heaters & fans', department: 'home', patterns: ['space heaters?', 'tower fans?', 'ceiling fans?', 'box fans?', 'portable ac', 'air conditioners?'] },
  { type: 'mattresses', label: 'Mattresses', department: 'home', patterns: ['mattress(es)?', 'mattress (topper|protector)', 'box springs?'] },
  { type: 'bedding', label: 'Bedding', department: 'home', patterns: ['bedding', 'pillows?', 'sheets?', 'comforters?', 'duvet', 'quilt', 'blankets?', 'throw blanket'] },
  { type: 'sofas', label: 'Sofas & seating', department: 'home', patterns: ['sofas?', 'couches?', 'sectionals?', 'recliners?', 'armchairs?', 'accent chairs?', 'office chairs?', 'stools?'] },
  { type: 'desks', label: 'Desks & tables', department: 'home', patterns: ['desks?', 'dining tables?', 'coffee tables?', 'side tables?', 'standing desk'] },
  { type: 'storage-furniture', label: 'Storage & shelving', department: 'home', patterns: ['bookshelves?', 'shelving', 'dressers?', 'wardrobes?', 'storage cabinets?', 'closet organizer'] },
  { type: 'lamps', label: 'Lighting', department: 'home', patterns: ['lamps?', 'chandeliers?', 'pendant lights?', 'led strips?', 'light bulbs?', 'floor lamp', 'table lamp'] },
  { type: 'rugs', label: 'Rugs', department: 'home', patterns: ['rugs?', 'area rug', 'carpets?', 'runners?'] },
  { type: 'curtains', label: 'Curtains & blinds', department: 'home', patterns: ['curtains?', 'blinds?', 'window shades?', 'drapes?'] },
  { type: 'decor', label: 'Decor', department: 'home', patterns: ['wall decor', 'decor', 'vases?', 'picture frames?', 'mirrors?', 'candles?', 'wall art'] },

  // ── Fashion ───────────────────────────────────────────────────────────
  { type: 'shoe-care', label: 'Shoe care', department: 'fashion', patterns: ['shoe inserts?', 'insoles?', 'shoe (trees?|care|polish)', 'shoe laces?', 'heel grips?'] },
  { type: 'shoes', label: 'Shoes', department: 'fashion', patterns: ['shoes?', 'sneakers?', 'boots?', 'sandals?', 'heels?', 'loafers?', 'slippers?', 'clogs?', 'flip-?flops?', 'hiking shoes?'] },
  { type: 'dresses', label: 'Dresses', department: 'fashion', patterns: ['dresses?', 'gowns?', 'sundress', 'maxi dress'] },
  { type: 'jackets', label: 'Jackets & coats', department: 'fashion', patterns: ['jackets?', 'coats?', 'parkas?', 'windbreakers?', 'puffer', 'fleece'] },
  { type: 'sweaters', label: 'Sweaters & hoodies', department: 'fashion', patterns: ['sweaters?', 'hoodies?', 'pullovers?', 'cardigans?', 'sweatshirts?'] },
  { type: 'shirts', label: 'Shirts', department: 'fashion', patterns: ['shirts?', 't-?shirts?', 'tees?', 'polos?', 'blouses?', 'button-?downs?'] },
  { type: 'pants', label: 'Pants & jeans', department: 'fashion', patterns: ['pants?', 'jeans?', 'trousers?', 'chinos?', 'leggings?', 'sweatpants?', 'joggers?'] },
  { type: 'shorts', label: 'Shorts', department: 'fashion', patterns: ['shorts?'] },
  { type: 'skirts', label: 'Skirts', department: 'fashion', patterns: ['skirts?'] },
  { type: 'underwear', label: 'Underwear & socks', department: 'fashion', patterns: ['underwear', 'boxers?', 'briefs?', 'bras?', 'panties', 'socks?', 'tights?', 'shapewear'] },
  { type: 'wallets', label: 'Wallets', department: 'fashion', patterns: ['wallets?', 'card holders?', 'money clips?'] },
  { type: 'belts', label: 'Belts', department: 'fashion', patterns: ['belts?'] },
  { type: 'hats', label: 'Hats & caps', department: 'fashion', patterns: ['hats?', 'caps?', 'beanies?', 'fedoras?', 'visors?'] },
  { type: 'scarves', label: 'Scarves & gloves', department: 'fashion', patterns: ['scarves?', 'scarfs?', 'gloves?', 'mittens?'] },
  { type: 'sunglasses', label: 'Sunglasses & eyewear', department: 'fashion', patterns: ['sunglasses?', 'eyeglasses?', 'reading glasses', 'blue light glasses'] },
  { type: 'jewelry', label: 'Jewelry', department: 'fashion', patterns: ['jewelry', 'necklaces?', 'bracelets?', 'earrings?', 'rings?', 'pendants?', 'anklets?'] },
  { type: 'watches', label: 'Watches', department: 'fashion', patterns: ['watches?', 'wristwatch(es)?'] },

  // ── Sports & outdoors ─────────────────────────────────────────────────
  { type: 'treadmills', label: 'Cardio machines', department: 'sports', patterns: ['treadmills?', 'ellipticals?', 'rowing machines?', 'exercise bikes?', 'stationary bikes?'] },
  { type: 'dumbbells', label: 'Strength training', department: 'sports', patterns: ['dumbbells?', 'barbells?', 'kettlebells?', 'weight (bench|plates?)', 'resistance bands?'] },
  { type: 'yoga-mats', label: 'Yoga & mats', department: 'sports', patterns: ['yoga mats?', 'yoga', 'pilates', 'foam rollers?'] },
  { type: 'bikes', label: 'Bikes', department: 'sports', patterns: ['bicycles?', 'bikes?', 'e-?bikes?', 'cycling'] },
  { type: 'tents', label: 'Camping', department: 'sports', patterns: ['tents?', 'sleeping bags?', 'camping (stoves?|chairs?|tables?)', 'coolers?', 'lanterns?'] },
  { type: 'golf', label: 'Golf', department: 'sports', patterns: ['golf clubs?', 'golf balls?', 'golf (bags?|push carts?|rangefinders?)', 'tees'] },
  { type: 'rackets', label: 'Rackets', department: 'sports', patterns: ['tennis rackets?', 'pickleball', 'badminton', 'racquetballs?', 'squash rackets?'] },
  { type: 'balls', label: 'Balls', department: 'sports', patterns: ['basketballs?', 'soccer balls?', 'footballs?', 'baseballs?', 'volleyballs?', 'golf balls?'] },
  { type: 'swimwear', label: 'Swimwear', department: 'sports', patterns: ['swimwear', 'swimsuits?', 'bikinis?', 'swim trunks', 'goggles'] },
  { type: 'supplements', label: 'Supplements', department: 'sports', patterns: ['protein powder', 'supplements?', 'creatine', 'pre-?workout'] },

  // ── Toys ──────────────────────────────────────────────────────────────
  { type: 'lego', label: 'Building sets', department: 'toys', patterns: ['lego', 'building (blocks?|sets?)', 'magna-?tiles?'] },
  { type: 'dolls', label: 'Dolls & figures', department: 'toys', patterns: ['dolls?', 'barbie', 'action figures?', 'funko', 'plush', 'stuffed animals?', 'teddy bears?'] },
  { type: 'board-games', label: 'Games & puzzles', department: 'toys', patterns: ['board games?', 'card games?', 'puzzles?', 'jigsaw', 'tabletop games?'] },
  { type: 'ride-ons', label: 'Ride-ons', department: 'toys', patterns: ['ride-?on', 'power wheels?', 'scooters?', 'balance bikes?', 'tricycles?'] },
  { type: 'outdoor-play', label: 'Outdoor play', department: 'toys', patterns: ['playhouses?', 'playground', 'swing sets?', 'sandbox(es)?', 'water tables?'] },
];

/** Type used when no rule matches and the listing carries no category. */
export const OTHER_PRODUCT_TYPE = 'other';

const COMPILED: ReadonlyArray<{ rule: TypeRule; matcher: RegExp }> = PRODUCT_TYPE_RULES.map(
  (rule) => ({
    rule,
    matcher: new RegExp(`\\b(?:${rule.patterns.join('|')})\\b`, 'i'),
  })
);

const BY_TYPE = new Map<string, TypeRule>(PRODUCT_TYPE_RULES.map((rule) => [rule.type, rule]));

/** Lookup for a canonical type slug (for mapping persisted ids back to labels). */
export function getProductTypeRule(type: string): TypeRule | undefined {
  return BY_TYPE.get(type);
}

export interface ProductTypeInput {
  name?: string | null;
  description?: string | null;
  /** Retailer-supplied category, used only as a fallback. */
  category?: string | null;
}

export interface ClassifiedProductType {
  /** Canonical slug; `other` when nothing matched. */
  type: ProductTypeId;
  /** Department the type belongs to, or `all` for `other`. */
  department: ProductCategory;
  label: string;
  /** Which signal produced the answer — useful in logs, not used for ranking. */
  source: 'title' | 'description' | 'category' | 'none';
}

/** Normalize a retailer category string into a stable slug. */
function slugifyCategory(category: string): string {
  return category
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function match(text: string | null | undefined): TypeRule | undefined {
  if (!text) return undefined;
  for (const { rule, matcher } of COMPILED) {
    if (matcher.test(text)) return rule;
  }
  return undefined;
}

/**
 * Classify a listing into a product type.
 *
 * Order matters: the title is the only signal every retailer supplies, so it is
 * consulted first; the description is a second chance for brand-only Shopify
 * titles ("Crusher® Evo"); the retailer's category is the last resort before
 * `other`.
 */
export function classifyProductType(input: ProductTypeInput): ClassifiedProductType {
  const byTitle = match(input.name);
  if (byTitle) {
    return {
      type: byTitle.type,
      department: byTitle.department,
      label: byTitle.label,
      source: 'title',
    };
  }

  const byDescription = match(input.description);
  if (byDescription) {
    return {
      type: byDescription.type,
      department: byDescription.department,
      label: byDescription.label,
      source: 'description',
    };
  }

  const category = input.category?.trim();
  if (category) {
    // A retailer category that names a known type ("Headphones", "Shoes")
    // should reuse the canonical slug rather than mint a one-off one.
    const byCategory = match(category);
    if (byCategory) {
      return {
        type: byCategory.type,
        department: byCategory.department,
        label: byCategory.label,
        source: 'category',
      };
    }
    return {
      type: slugifyCategory(category) || OTHER_PRODUCT_TYPE,
      department: 'all',
      label: category,
      source: 'category',
    };
  }

  return { type: OTHER_PRODUCT_TYPE, department: 'all', label: 'Other', source: 'none' };
}

/** Convenience: just the slug, for callers that do not need department/label. */
export function productTypeOf(input: ProductTypeInput): ProductTypeId {
  return classifyProductType(input).type;
}
