// ── Slickdeals RSS reader ──────────────────────────────────────────────
//
// Slickdeals publishes deal search results as RSS, which is the only access we
// have to their content today (their commercial API is a syndication product
// aimed at publishers — see the notes at the bottom of this file).
//
// Three feeds are exposed by the same `newsearch.php` endpoint:
//   • frontpage — editorially promoted deals, the population we actually want
//   • popdeals  — "popular" deals, dominated by 1–10 vote posts
//   • forum 9   — the Hot Deals forum, so noisy the titles carry poster shorthand
//
// Each item is a *deal post*, not a catalog listing: the post title carries the
// price ("DeWALT 20V Inflator $90 + Shipping Cost"), the description names the
// merchant, `content:encoded` carries a 300×300 thumbnail and the post's
// community score ("Thumb Score: +44"), and the link is the Slickdeals thread —
// which is the URL we send people to, so the credit and the traffic stay with
// them.
//
// We store nothing: this module fetches on demand, extracts the handful of
// fields a card needs, and the caller decides what to show.

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

export const SLICKDEALS_FEEDS = {
  frontpage:
    'https://slickdeals.net/newsearch.php?mode=frontpage&searcharea=deals&searchin=first&rss=1',
  popdeals:
    'https://slickdeals.net/newsearch.php?mode=popdeals&searcharea=deals&searchin=first&rss=1',
  hotdealsForum:
    'https://slickdeals.net/newsearch.php?searchin=first&forumchoice%5B%5D=9&rss=1',
} as const;

export type SlickdealsFeedId = keyof typeof SLICKDEALS_FEEDS;

/** One deal post, reduced to what a product card needs. */
export interface SlickdealsPost {
  /** Numeric thread id (the feed's `guid` is `thread-<id>`). */
  id: string;
  /** Product name with the price/shipping suffix removed. */
  name: string;
  /** The thread permalink we link back to. */
  threadUrl: string;
  /** Current price the post advertises, in dollars. */
  price?: number;
  /** Comparison price, only when the post itself states one ("was $120"). */
  wasPrice?: number;
  /** Merchant the post names, e.g. "Bomgaars", "Amazon". */
  merchant?: string;
  /** Coupon/promo code the post states outright, e.g. "SAVE20". */
  couponCode?: string;
  image?: string;
  /** Community score shown on the post ("Thumb Score"), when present. */
  votes?: number;
  postedAt?: string;
  freeShipping: boolean;
  category?: string;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function unwrapCdata(value: string): string {
  return decodeEntities(value.replace(/<!\[CDATA\[/g, '').replace(/\]\]>/g, '').trim());
}

function stripTags(value: string): string {
  return unwrapCdata(value.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function tag(block: string, name: string): string {
  const match = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return match ? match[1] : '';
}

/** `$1,299.99`, `1299`, `1299.5` → number. */
export function parseDollar(value: string): number | undefined {
  const match = value.match(/\$\s*([\d,]+(?:\.\d{1,2})?)/);
  if (!match) return undefined;
  const amount = Number.parseFloat(match[1].replace(/,/g, ''));
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

/** Shipping phrases the posts append to the product name. */
const SHIPPING_SUFFIX =
  /\s*(?:\+|\&)\s*(?:free\s+(?:s\s*&\s*h|shipping)|shipping(?:\s+cost)?)\b.*$/i;

/** Leading store shorthand some feeds put in front of the price. */
const LEADING_TAGS = /^\s*(?:\[[^\]]{1,24}\]\s*)+/;

/** Leading price block: `$17.99 |`, `$180 FS AMZ by`, `$3.99 or $3.49* |`. */
const LEADING_PRICE = /^\s*\$[\d,.]+\s*(?:or\s*\$[\d,.]+\*?)?\s*(?:\||[A-Z]{2,}\b.*?\bby\b|[-–—])?\s*/;

/**
 * Split a post title into the product name, its price, and whether shipping is
 * free. Titles are written by humans and vary a lot, so this is deliberately
 * conservative: a title we cannot parse cleanly still yields a name, just
 * without a price.
 */
export function parseDealTitle(title: string): {
  name: string;
  price?: number;
  freeShipping: boolean;
} {
  let text = decodeEntities(title).replace(/\s+/g, ' ').trim();
  const freeShipping = /\bfree\s+(?:s\s*&\s*h|shipping)\b/i.test(text);
  const realFreeShipping = freeShipping && !/\bno\s+free\s+shipping\b/i.test(text);

  text = text.replace(LEADING_TAGS, '');
  const leadingPrice = parseDollar(text);
  text = text.replace(LEADING_PRICE, '');
  text = text.replace(SHIPPING_SUFFIX, '').trim();
  text = text.replace(/\s*\(\s*price in cart\s*\)/i, '').trim();

  // The remaining prices usually sit at the end ("... $90"); take the first one
  // that is not a "was"/"reg." comparison price.
  const withoutWas = text.replace(
    /\b(?:was|reg\.?|regular|list(?: price)?|originally)\b[^\d$]{0,12}\$\s*[\d,]+(?:\.\d{1,2})?/gi,
    ' '
  );
  const price = leadingPrice ?? parseDollar(withoutWas);

  // Drop the trailing price/shipping noise from the display name, then any
  // connector the removal left dangling ("... USB-C Cable w/").
  const name = withoutWas
    .replace(/\$\s*[\d,]+(?:\.\d{1,2})?\s*(?:or less|and up|or less)?\s*$/i, '')
    .replace(/[\s,&+\-–—]+$/, '')
    .replace(/\s+(?:w\/|with|and|or|for|at|plus)$/i, '')
    .replace(/[,\s]+$/, '')
    .trim();

  return {
    name: name.replace(/\s{2,}/g, ' ').trim() || decodeEntities(title).trim(),
    price,
    freeShipping: realFreeShipping,
  };
}

/**
 * A promo code, but only one the post spells out next to the word "code".
 *
 * Deliberately narrow: guessing codes out of prose would put a wrong code on a
 * card and waste the shopper's trip to checkout. If a post says "code SAVE20",
 * we publish it; anything vaguer stays on Slickdeals.
 */
export function parseCouponCode(title: string, description = ''): string | undefined {
  const text = `${stripTags(title)} ${stripTags(description)}`;
  const match = text.match(
    /\b(?:promo|coupon|discount|offer)\s*code\b[^A-Z0-9]{0,12}([A-Z0-9][A-Z0-9-]{2,19})\b/i
  ) ?? text.match(/\bcode\b[^A-Z0-9]{0,6}([A-Z0-9][A-Z0-9-]{3,19})\b/);
  if (!match) return undefined;
  const code = match[1].toUpperCase();
  // A bare word like "CODE" or "THE" is a sentence, not a coupon.
  if (/^(?:CODE|THE|AND|FOR|WITH|OFF|FREE|SAVE)$/.test(code)) return undefined;
  return code;
}

/**
 * A post is a freebie only when it says the product itself is free — "free
 * shipping" is not a free product.
 */
export function isFreebie(title: string): boolean {
  return /\bfree\b(?!\s*(?:shipping|s&h|s\/h|delivery|ship))/i.test(stripTags(title));
}

/** `Bomgaars [bomgaars.com] has ...` / `Amazon.com has ...` → merchant name. */
export function parseMerchant(description: string): string | undefined {
  const text = stripTags(description);
  const match = text.match(/^([A-Z][\w.'&+-]*(?:\s+[A-Z][\w.'&+-]*){0,3})\s*(?:\[[^\]]+\])?\s+(?:has|is|offers|drops)\b/);
  if (match) return match[1].replace(/\s*\.\s*$/, '').trim();
  const at = text.match(/\b(?:at|from)\s+([A-Z][\w.'&+-]*(?:\s+[A-Z][\w.'&+-]*){0,2})\b/);
  return at ? at[1].trim() : undefined;
}

/** Turn one `<item>` block into a post. Returns null when there is no thread link. */
export function parseSlickdealsItem(block: string): SlickdealsPost | null {
  const rawTitle = unwrapCdata(tag(block, 'title'));
  const threadUrl = unwrapCdata(tag(block, 'link')).trim();
  if (!rawTitle || !/^https?:\/\//i.test(threadUrl)) return null;

  const guid = unwrapCdata(tag(block, 'guid')).trim();
  const html = unwrapCdata(tag(block, 'content:encoded'));
  const description = unwrapCdata(tag(block, 'description'));
  const { name, price, freeShipping } = parseDealTitle(rawTitle);

  const imageMatch = html.match(/<img[^>]+src="([^"]+)"/i);
  const votesMatch = html.match(/Thumb Score:\s*([+-]?\d+)/i);
  const wasMatch = stripTags(description).match(
    /\b(?:was|reg\.?|regular|list(?: price)?|originally)\b[^\d$]{0,12}\$\s*([\d,]+(?:\.\d{1,2})?)/i
  );

  const id = guid.replace(/^thread-/, '') || (threadUrl.match(/\/f\/(\d+)/)?.[1] ?? '');
  if (!id) return null;

  const postedAt = unwrapCdata(tag(block, 'pubDate')).trim();
  const category = unwrapCdata(tag(block, 'category')).trim();

  return {
    id,
    name,
    threadUrl: threadUrl.replace(/[?&]utm_[^&]+/g, '').replace(/[?&]$/, ''),
    price,
    wasPrice: wasMatch ? Number.parseFloat(wasMatch[1].replace(/,/g, '')) : undefined,
    merchant: parseMerchant(description),
    couponCode: parseCouponCode(rawTitle, description),
    image: imageMatch?.[1],
    votes: votesMatch ? Number.parseInt(votesMatch[1], 10) : undefined,
    postedAt: postedAt || undefined,
    freeShipping,
    category: category || undefined,
  };
}

/** Parse a whole feed document. Malformed items are skipped, never fatal. */
export function parseSlickdealsFeed(xml: string): SlickdealsPost[] {
  const blocks = xml.match(/<item>[\s\S]*?<\/item>/gi) ?? [];
  const posts: SlickdealsPost[] = [];
  for (const block of blocks) {
    const post = parseSlickdealsItem(block);
    if (post) posts.push(post);
  }
  return posts;
}

/** Fetch and parse one feed. Throws on a non-2xx response so callers can report it. */
export async function fetchSlickdealsFeed(
  feed: SlickdealsFeedId = 'frontpage',
  timeoutMs = 10_000
): Promise<SlickdealsPost[]> {
  const response = await fetch(SLICKDEALS_FEEDS[feed], {
    headers: {
      Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
      'User-Agent': USER_AGENT,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`Slickdeals feed ${feed} returned ${response.status} ${response.statusText}`);
  }

  return parseSlickdealsFeed(await response.text());
}
