/**
 * Narrowing a Best Buy query to a catalogue category.
 *
 * Best Buy's `products((search=<phrase>))` is a bag-of-words match over names
 * and descriptions, ordered by Best Buy's own global ranking — which ignores
 * the phrase. Measured 2026-12-06: `search=playstation 5 console`,
 * `search=playstation 5` and `search=playstation` all return the *same* 908
 * items in the same order, headed by PlayStation 4 games, a $10 store card and
 * a 12V power supply, with no console anywhere in the first 300.
 *
 * The ranking is fixed, but the ordering only looks wrong because the pool is
 * enormous. Scoping the same query with `(categoryPath.id="…")` to Best Buy's
 * "PlayStation 5" category answers with 7 items led by actual PS5 consoles;
 * "XBOX Series X Consoles", "Nintendo Switch Consoles" and "Gaming Headsets"
 * behave the same way. So the useful lever is not the phrasing but the
 * category, and `(search=…)` still filters inside it.
 *
 * This module is the pure half: turning a query and a category list into the
 * one category worth scoping to. It never touches the network, so the
 * selection rules are unit-tested against real payloads.
 */

export interface BestBuyCategory {
  id: string;
  name: string;
  /** Every ancestor plus the category itself, top-down. */
  path: string[];
}

/**
 * Words that say nothing about *what* to buy. They are removed before
 * matching so "gaming headset microphone" and "gaming headset" choose the
 * same category.
 */
const QUERY_STOPWORDS = new Set([
  'a', 'an', 'and', 'best', 'cheap', 'for', 'gift', 'gifts', 'idea', 'ideas',
  'in', 'kit', 'new', 'of', 'on', 'or', 'present', 'release', 'set', 'the',
  'to', 'top', 'under', 'with',
]);

/**
 * Category families that exist in Best Buy's tree but never hold a product.
 * Searching them returns services, gift cards or links to other categories.
 */
const EXCLUDED_PATH = new RegExp(
  [
    'services',
    'geek squad',
    'gift cards',
    'deals',
    'outlet',
    'review',
    'articles',
    'financing',
    'credit card',
    'name brands',
    'protection plan',
  ].join('|'),
  'i'
);

/** Plural folding that is applied identically to queries and category names. */
function fold(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (/(ses|xes|zes|ches|shes)$/.test(token)) return token.slice(0, -2);
  if (token.endsWith('s')) return token.slice(0, -1);
  return token;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map(fold);
}

/**
 * Meaningful, folded tokens of a shopper query.
 *
 * Single characters are kept: they carry model identity, not noise — the "5"
 * in "playstation 5" separates it from the PlayStation 4 category, and the "x"
 * in "xbox series x console" separates the Series X from the Series S. Only
 * the stopword list is filtered, so query and category names are tokenised
 * identically and a category name can be recognised as a subset.
 */
export function bestBuyQueryTokens(query: string): string[] {
  return [...new Set(tokenize(query).filter((token) => !QUERY_STOPWORDS.has(token)))];
}

interface Scored {
  category: BestBuyCategory;
  /** 2 = the category name is a subset of the query, 1 = partial overlap. */
  tier: number;
  overlap: number;
  depth: number;
}

/**
 * Rank the categories worth scoping a query to, best first.
 *
 * Best Buy's own category search is a bag-of-words match too, so its ordering
 * cannot be trusted directly (the top hits for "wireless gaming controller"
 * are mice, speakers and earbuds). What it does return reliably is the right
 * category *somewhere* in the result set, so this ranks the whole set and the
 * caller confirms the winner with a real product search — a category with no
 * matching products loses to the next candidate.
 *
 * Preference order:
 *  1. categories whose whole name is present in the query ("PlayStation 5"
 *     for "playstation 5 console") — deepest path first, so the leaf wins over
 *     its parent;
 *  2. otherwise the category sharing the most query tokens, provided it covers
 *     at least 40% of them ("Gaming Controllers" for "wireless gaming
 *     controller").
 */
export function pickBestBuyCategories(
  query: string,
  categories: readonly BestBuyCategory[],
  limit = 3
): BestBuyCategory[] {
  const wanted = bestBuyQueryTokens(query);
  if (wanted.length === 0) return [];
  const wantedSet = new Set(wanted);

  const scored: Scored[] = [];
  for (const category of categories) {
    const pathText = category.path.join(' > ');
    if (EXCLUDED_PATH.test(pathText)) continue;

    const nameTokens = [...new Set(tokenize(category.name))].filter(Boolean);
    if (nameTokens.length === 0) continue;

    const overlap = nameTokens.filter((token) => wantedSet.has(token)).length;
    if (overlap === 0) continue;

    const isSubset = overlap === nameTokens.length;
    const coverage = overlap / wanted.length;
    if (!isSubset && coverage < 0.4) continue;

    scored.push({ category, tier: isSubset ? 2 : 1, overlap, depth: category.path.length });
  }

  scored.sort(
    (a, b) =>
      b.tier - a.tier ||
      b.overlap - a.overlap ||
      b.depth - a.depth ||
      a.category.name.length - b.category.name.length ||
      a.category.id.localeCompare(b.category.id)
  );

  return scored.slice(0, Math.max(1, limit)).map((entry) => entry.category);
}

/** The single best candidate, or `undefined` when nothing is defensible. */
export function pickBestBuyCategory(
  query: string,
  categories: readonly BestBuyCategory[]
): BestBuyCategory | undefined {
  return pickBestBuyCategories(query, categories, 1)[0];
}

/**
 * Does one product look like the thing that was asked for?
 *
 * A scoped category page can still carry unrelated stock — Best Buy's Switch
 * category page includes a Cricket Wireless SIM card — so results are filtered
 * product by product before they reach the shopper. One matching word is
 * enough here: the category choice already did the narrowing, and this only
 * removes entries that share nothing with the query.
 */
export function bestBuyProductMatchesQuery(query: string, name: string): boolean {
  const tokens = bestBuyQueryTokens(query).filter((token) => token.length > 2);
  if (tokens.length === 0) return true;

  const words = [...new Set(tokenize(name))];
  return tokens.some((token) => words.some((word) => word === token || word.includes(token)));
}
