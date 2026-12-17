// Common product categories across all retailers
export type ProductCategory = 
  | 'electronics' 
  | 'home' 
  | 'fashion' 
  | 'sports' 
  | 'toys'
  | 'all';

export interface CategoryConfig {
  id: ProductCategory;
  name: string;
  description: string;
  ebayId: string;
  bestBuyCategory?: string;
  targetQuery?: string;
}

export const PRODUCT_CATEGORIES: Record<ProductCategory, CategoryConfig> = {
  all: {
    id: 'all',
    name: 'All Categories',
    description: 'Popular items across all categories',
    ebayId: '',
    bestBuyCategory: '',
    targetQuery: '',
  },
  electronics: {
    id: 'electronics',
    name: '📱 Electronics',
    description: 'Trending tech, gadgets, and devices',
    ebayId: '293', // Electronics category on eBay
    bestBuyCategory: 'abcat0100000', // Electronics category on Best Buy
    targetQuery: 'tv',
  },
  home: {
    id: 'home',
    name: '🏠 Home & Kitchen',
    description: 'Popular home essentials and decor',
    ebayId: '11700', // Home & Garden category on eBay
    bestBuyCategory: 'pcmcat310200050004', // Home category on Best Buy
    targetQuery: 'kitchen',
  },
  fashion: {
    id: 'fashion',
    name: '👗 Fashion',
    description: 'Trending clothing and accessories',
    ebayId: '11450', // Clothing, Shoes & Accessories on eBay
    bestBuyCategory: '',
    targetQuery: 'shoes',
  },
  sports: {
    id: 'sports',
    name: '⚽ Sports & Outdoors',
    description: 'Popular sports and outdoor gear',
    ebayId: '888', // Sporting Goods on eBay
    bestBuyCategory: 'pcmcat273800050017', // Fitness, Sports & Outdoors on Best Buy
    targetQuery: 'fitness',
  },
  toys: {
    id: 'toys',
    name: '🎮 Toys & Games',
    description: 'Trending toys and games',
    ebayId: '220', // Toys & Hobbies on eBay
    bestBuyCategory: 'abcat0400000', // Video Games category (Best Buy has limited toy selection)
    targetQuery: 'toys',
  },
};

/**
 * Categories every federated retailer actually sells.
 *
 * Determined on 2026-12-16 from each retailer's live taxonomy/endpoints:
 * Walmart and eBay carry all five browse categories, but Best Buy has no
 * apparel department (its closest feed is Wearable Technology, which would
 * put smart rings in a clothing row). The intersection is therefore
 * Electronics, Home & Kitchen, Sports & Outdoors and Toys & Games — those
 * four drive the header pills and the per-category home carousels.
 */
export type CommonCategory = Exclude<ProductCategory, 'all' | 'fashion'>;

export const COMMON_CATEGORIES: readonly CommonCategory[] = [
  'electronics',
  'home',
  'sports',
  'toys',
] as const;

export function isCommonCategory(value: string): value is CommonCategory {
  return (COMMON_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Additional popular shelves that Walmart and eBay both carry but Best Buy
 * does not. They reuse the category-popular pipeline, querying the Walmart
 * bestseller, eBay category, and Shopify review-ranked feeds.
 */
export type ExtraPopularCategory =
  | 'health-beauty'
  | 'baby'
  | 'books-music-movies';

export type PopularCategory = CommonCategory | ExtraPopularCategory;

export type PopularRetailer = 'bestbuy' | 'walmart' | 'ebay' | 'shopify';

export interface PopularCategoryConfig {
  id: PopularCategory;
  name: string;
  description: string;
  /** eBay department/top-level category ids queried for this shelf. */
  ebayIds: readonly string[];
  /**
   * Shopify standard taxonomy category GIDs (e.g.
   * `gid://shopify/TaxonomyCategory/el`). The Global Catalog treats the list
   * as OR and includes a category's descendants, so top-level verticals are
   * intentional. Verified live 2026-12-17 against catalog.shopify.com.
   */
  shopifyCategoryIds: readonly string[];
  bestBuyCategory?: string;
  /** Retailers that answer this shelf; drives which source fetchers run. */
  retailers: readonly PopularRetailer[];
}

const ALL_POPULAR_RETAILERS: readonly PopularRetailer[] = [
  'bestbuy',
  'walmart',
  'ebay',
  'shopify',
];
const WALMART_EBAY_SHOPIFY_RETAILERS: readonly PopularRetailer[] = [
  'walmart',
  'ebay',
  'shopify',
];

/**
 * Shopify taxonomy verticals for each shelf, using the v2026-08 taxonomy.
 * Home & Kitchen spans Home & Garden plus Furniture and Hardware; Electronics
 * includes Cameras & Optics. Books/Music/Movies uses Media (which contains
 * Books, Movies & TV and Music in Shopify's taxonomy).
 */
const SHOPIFY_POPULAR_TAXONOMY_IDS: Record<PopularCategory, readonly string[]> = {
  electronics: [
    'gid://shopify/TaxonomyCategory/el',
    'gid://shopify/TaxonomyCategory/co',
  ],
  home: [
    'gid://shopify/TaxonomyCategory/hg',
    'gid://shopify/TaxonomyCategory/fr',
    'gid://shopify/TaxonomyCategory/ha',
  ],
  sports: ['gid://shopify/TaxonomyCategory/sg'],
  toys: ['gid://shopify/TaxonomyCategory/tg'],
  'health-beauty': ['gid://shopify/TaxonomyCategory/hb'],
  baby: ['gid://shopify/TaxonomyCategory/bt'],
  'books-music-movies': ['gid://shopify/TaxonomyCategory/me'],
};

function commonPopularConfig(category: CommonCategory): PopularCategoryConfig {
  const base = PRODUCT_CATEGORIES[category];
  return {
    id: category,
    name: base.name,
    description: base.description,
    ebayIds: base.ebayId ? [base.ebayId] : [],
    shopifyCategoryIds: SHOPIFY_POPULAR_TAXONOMY_IDS[category],
    ...(base.bestBuyCategory ? { bestBuyCategory: base.bestBuyCategory } : {}),
    retailers: ALL_POPULAR_RETAILERS,
  };
}

/**
 * Front-page category roster, in display order. The first four are the Best
 * Buy/eBay/Walmart intersection; the last three have no Best Buy department
 * (Walmart + eBay + Shopify answer those shelves).
 */
export const POPULAR_CATEGORY_CONFIGS: Record<PopularCategory, PopularCategoryConfig> = {
  electronics: commonPopularConfig('electronics'),
  home: commonPopularConfig('home'),
  sports: commonPopularConfig('sports'),
  toys: commonPopularConfig('toys'),
  'health-beauty': {
    id: 'health-beauty',
    name: '💄 Health & Beauty',
    description: 'Popular wellness, skincare, and personal care',
    ebayIds: ['26395'], // Health & Beauty
    shopifyCategoryIds: SHOPIFY_POPULAR_TAXONOMY_IDS['health-beauty'],
    retailers: WALMART_EBAY_SHOPIFY_RETAILERS,
  },
  baby: {
    id: 'baby',
    name: '🍼 Baby',
    description: 'Popular baby essentials, gear, and care',
    ebayIds: ['2984'], // Baby
    shopifyCategoryIds: SHOPIFY_POPULAR_TAXONOMY_IDS['baby'],
    retailers: WALMART_EBAY_SHOPIFY_RETAILERS,
  },
  'books-music-movies': {
    id: 'books-music-movies',
    name: '📚 Books, Music & Movies',
    description: 'Popular books, music, and film',
    ebayIds: ['267', '11232', '11233'], // Books & Magazines, Movies & TV, Music
    shopifyCategoryIds: SHOPIFY_POPULAR_TAXONOMY_IDS['books-music-movies'],
    retailers: WALMART_EBAY_SHOPIFY_RETAILERS,
  },
};

export const POPULAR_CATEGORIES: readonly PopularCategory[] = [
  'electronics',
  'home',
  'sports',
  'toys',
  'health-beauty',
  'baby',
  'books-music-movies',
] as const;

export function isPopularCategory(value: string): value is PopularCategory {
  return Object.prototype.hasOwnProperty.call(POPULAR_CATEGORY_CONFIGS, value);
}

export function getPopularCategoryConfig(category: PopularCategory): PopularCategoryConfig {
  return POPULAR_CATEGORY_CONFIGS[category];
}

const POPULAR_RETAILER_NAMES: Record<PopularRetailer, string> = {
  bestbuy: 'Best Buy',
  walmart: 'Walmart',
  ebay: 'eBay',
  shopify: 'Shopify',
};

export function getPopularCategoryRetailerNames(category: PopularCategory): string[] {
  return POPULAR_CATEGORY_CONFIGS[category].retailers.map(
    (retailer) => POPULAR_RETAILER_NAMES[retailer]
  );
}

export function getCategoryConfig(categoryId: ProductCategory): CategoryConfig {
  return PRODUCT_CATEGORIES[categoryId];
}

export function getAllCategories(): CategoryConfig[] {
  return Object.values(PRODUCT_CATEGORIES);
}
