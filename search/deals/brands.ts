/**
 * Brand recognition for the deals feed.
 *
 * A Slickdeals-style page is made of products people already know. Measured
 * 2026-11-28: Walmart's clearance search is dominated by marketplace sellers
 * (PrettyCare, INSE, KANFUAQ, Astercook) whose "MSRP" is invented, and eBay's
 * Browse markdowns are largely no-name dropship listings. Recognising a real
 * brand is the cheapest reliable filter for "would a deals editor post this".
 *
 * Matching is token-based on the normalized title, so "Instant Pot" matches
 * "Instant Pot Duo 6 Quart" but "apple" does not match "pineapple".
 */

/** Consumer brands that a mainstream deals page actually features. */
const KNOWN_BRANDS = [
  // Audio / video / phones
  'sony', 'samsung', 'lg', 'apple', 'bose', 'jbl', 'sonos', 'sonance', 'beats', 'sennheiser',
  'audio technica', 'marshall', 'skullcandy', 'google', 'motorola', 'oneplus',
  'tcl', 'hisense', 'vizio', 'roku', 'amazon fire', 'fire tv', 'nvidia',
  // Computing / gaming
  'microsoft', 'xbox', 'nintendo', 'playstation', 'logitech', 'razer', 'corsair',
  'steelseries', 'hp', 'dell', 'lenovo', 'asus', 'acer', 'msi', 'intel', 'amd',
  'seagate', 'western digital', 'sandisk', 'crucial', 'kingston',
  // Home / kitchen
  'ninja', 'instant pot', 'keurig', 'nespresso', 'breville', 'cuisinart', 'oster',
  'kitchenaid', 'hamilton beach', 'crock pot', 'crockpot', 'gourmia', 'farberware',
  'calphalon', 'tfal', 't fal', 'all clad', 'lodge', 'le creuset', 'pyrex',
  'anchor hocking', 'corelle', 'libbey', 'oxo', 'rubbermaid', 'simplehuman',
  'the pioneer woman', 'threshold', 'hearth hand',
  // Cleaning / climate / smart home
  'dyson', 'shark', 'irobot', 'roomba', 'bobsweep', 'roborock', 'eufy', 'wyze',
  'levoit', 'honeywell', 'bissell', 'hoover', 'black decker',
  // Tools / outdoor
  'dewalt', 'milwaukee', 'makita', 'bosch', 'ryobi', 'craftsman', 'stanley',
  'coleman', 'yeti', 'igloo', 'thermos', 'ozark trail', 'traeger', 'weber', 'blackstone',
  // Fitness / wearables
  'garmin', 'fitbit', 'withings', 'peloton', 'nordictrack', 'bowflex', 'theragun',
  // Cameras / accessories / audio gear the retailers' brand field names directly
  'nikon', 'panasonic', 'fujifilm', 'olympus', 'canon', 'gopro', 'leica',
  'harman kardon', 'blue microphones', 'audio technica', 'shure', 'rode',
  'thrustmaster', 'sunpak', 'kanto', 'insignia', 'rocketfish',
  // Apparel
  'reebok', 'nike', 'adidas', 'new balance', 'puma', 'skechers', 'converse',
  'vans', 'under armour', 'columbia', 'the north face',
  // Toys / baby
  'lego', 'melissa doug', 'playmobil', 'barbie', 'hot wheels', 'funko', 'nerf',
  'graco', 'chicco', 'britax', 'evenflo',
  // Walmart house brands
  'onn', 'mainstays', 'great value', 'hyper tough', 'parent choice', 'better homes',
  'time tru', 'athletic works',
] as const;

const NORMALIZED_BRANDS = KNOWN_BRANDS.map((brand) => ({
  brand,
  token: ` ${brand.replace(/[^a-z0-9]+/g, ' ').trim()} `,
}));

function normalize(value: string): string {
  return ` ${value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

/**
 * The brand this product belongs to, from the merchant's brand field or the
 * title, or `undefined` when it is not a recognised brand.
 */
export function detectBrand(name: string, brandField?: string): string | undefined {
  // The merchant's own brand field wins when it names a known brand: titles
  // mention compatibility ("for Xbox Series X", "Blue Yeti") and a title scan
  // reads those as the brand of the product.
  if (brandField) {
    const fromField = matchBrand(normalize(brandField));
    if (fromField) return fromField;
  }
  return matchBrand(normalize(name));
}

function matchBrand(haystack: string): string | undefined {
  if (!haystack.trim()) return undefined;
  for (const { brand, token } of NORMALIZED_BRANDS) {
    if (haystack.includes(token)) return brand;
  }
  return undefined;
}

/** Whole-word brand match against one merchant's brand field. */
export function isKnownBrand(brandField?: string): boolean {
  return typeof brandField === 'string' && detectBrand('', brandField) !== undefined;
}
