import { describe, expect, it } from 'vitest';
import {
  isFreebie,
  parseCouponCode,
  parseDealTitle,
  parseDollar,
  parseMerchant,
  parseSlickdealsFeed,
} from '@/lib/slickdeals';
import { slickdealsPostToProduct } from '@/search/deals/sources/slickdeals';

/** Verbatim shape of a frontpage `<item>`, trimmed to the fields we read. */
function item(overrides: {
  title: string;
  link?: string;
  description?: string;
  html?: string;
  guid?: string;
  pubDate?: string;
  category?: string;
}): string {
  const {
    title,
    link = 'https://slickdeals.net/f/20433588-dewalt-inflator?utm_source=rss&amp;utm_medium=RSS2',
    description = 'Bomgaars [bomgaars.com] has the DeWALT 20V Inflator on sale for $89.99. Shipping varies.',
    html = '<div><img src="https://static.slickdealscdn.com/attachment/300x300/22676853.thumb" alt="x" /></div><div>Thumb Score: +44 </div>',
    guid = 'thread-20433588',
    pubDate = 'Sun, 29 Nov 2026 18:26:19 +0000',
    category = 'Frontpage Deals',
  } = overrides;

  return `<item>
    <title>${title}</title>
    <link>${link}</link>
    <description><![CDATA[${description}]]></description>
    <content:encoded><![CDATA[${html}]]></content:encoded>
    <guid>${guid}</guid>
    <pubDate>${pubDate}</pubDate>
    <category>${category}</category>
  </item>`;
}

describe('parseDollar', () => {
  it('reads plain, comma-grouped and one-decimal amounts', () => {
    expect(parseDollar('$90')).toBe(90);
    expect(parseDollar('$1,299.99')).toBe(1299.99);
    expect(parseDollar('$15.2')).toBe(15.2);
  });

  it('ignores text with no price', () => {
    expect(parseDollar('Free shipping')).toBeUndefined();
    expect(parseDollar('$0.00')).toBeUndefined();
  });
});

describe('parseDealTitle', () => {
  it('splits a trailing price and the shipping suffix off the name', () => {
    const parsed = parseDealTitle('DeWALT 20V MAX Air Inflator (Tool Only) $90 + Shipping Cost');
    expect(parsed.name).toBe('DeWALT 20V MAX Air Inflator (Tool Only)');
    expect(parsed.price).toBe(90);
    expect(parsed.freeShipping).toBe(false);
  });

  it('reads a leading price block, which popdeals titles use', () => {
    const parsed = parseDealTitle('$17.99 | bella Flip-n-Store Belgian Waffle Maker at Amazon');
    expect(parsed.price).toBe(17.99);
    expect(parsed.name).toBe('bella Flip-n-Store Belgian Waffle Maker at Amazon');
  });

  it('strips leading store tags and detects free shipping', () => {
    const parsed = parseDealTitle('[SnS, AC] 16-Oz Pretzels $3.99 + Free S&H');
    expect(parsed.price).toBe(3.99);
    expect(parsed.name).toBe('16-Oz Pretzels');
    expect(parsed.freeShipping).toBe(true);
  });

  it('leaves a connector dangling only when it was a price, not a word', () => {
    const parsed = parseDealTitle('Prime Members: UGREEN 240W USB-C Cable w/ 2x 6-ft Cables $15.20');
    expect(parsed.price).toBe(15.2);
    expect(parsed.name).toBe('Prime Members: UGREEN 240W USB-C Cable w/ 2x 6-ft Cables');
  });

  it('keeps the full name when no price is present', () => {
    const parsed = parseDealTitle('Costco Members: Apple Mac Mini (2024)');
    expect(parsed.name).toBe('Costco Members: Apple Mac Mini (2024)');
    expect(parsed.price).toBeUndefined();
  });
});

describe('parseMerchant', () => {
  it('reads the merchant that "has" the deal', () => {
    expect(parseMerchant('Bomgaars [bomgaars.com] has the inflator on sale for $89.99.')).toBe(
      'Bomgaars'
    );
  });

  it('keeps a dotted merchant name', () => {
    expect(parseMerchant('Amazon.com has INSIGNIA 50" TV on sale for $130.')).toBe('Amazon.com');
  });

  it('falls back to an "at <store>" mention', () => {
    expect(parseMerchant('Great price on this monitor at Newegg right now.')).toBe('Newegg');
  });

  it('returns undefined when no merchant is named', () => {
    expect(parseMerchant('I just noticed this price drop in store today.')).toBeUndefined();
  });
});

describe('parseSlickdealsFeed', () => {
  it('parses the fields a card needs', () => {
    const xml = `<rss><channel>${item({ title: 'DeWALT Inflator $90 + Shipping Cost' })}</channel></rss>`;
    const [post] = parseSlickdealsFeed(xml);
    expect(post.id).toBe('20433588');
    expect(post.name).toBe('DeWALT Inflator');
    expect(post.price).toBe(90);
    expect(post.votes).toBe(44);
    expect(post.merchant).toBe('Bomgaars');
    expect(post.image).toContain('slickdealscdn.com');
    expect(post.postedAt).toBe('Sun, 29 Nov 2026 18:26:19 +0000');
    expect(post.category).toBe('Frontpage Deals');
  });

  it('drops the RSS tracking parameters from the thread URL we link to', () => {
    const xml = `<rss><channel>${item({ title: 'Speaker $99 + Free S&H' })}</channel></rss>`;
    const [post] = parseSlickdealsFeed(xml);
    expect(post.threadUrl).toBe('https://slickdeals.net/f/20433588-dewalt-inflator');
  });

  it('reads a comparison price only when the post states one', () => {
    const withWas = `<rss><channel>${item({
      title: 'Robot Vacuum $189.99 + Free Shipping',
      description: 'Amazon has this Roborock on sale for $189.99, was $449.99.',
    })}</channel></rss>`;
    const [post] = parseSlickdealsFeed(withWas);
    expect(post.wasPrice).toBe(449.99);

    const withoutWas = `<rss><channel>${item({ title: 'Robot Vacuum $189.99 + Free Shipping' })}</channel></rss>`;
    expect(parseSlickdealsFeed(withoutWas)[0].wasPrice).toBeUndefined();
  });

  it('skips an item with no usable thread link instead of throwing', () => {
    const xml = `<rss><channel>${item({ title: 'Broken $1', link: '' })}${item({
      title: 'Good $20 + Free S&H',
      guid: 'thread-2',
      link: 'https://slickdeals.net/f/2-good',
    })}</channel></rss>`;
    const posts = parseSlickdealsFeed(xml);
    expect(posts).toHaveLength(1);
    expect(posts[0].id).toBe('2');
  });
});

describe('slickdealsPostToProduct', () => {
  const post = {
    id: '20433588',
    name: 'DeWALT 20V MAX Air Inflator',
    threadUrl: 'https://slickdeals.net/f/20433588-dewalt-inflator',
    price: 90,
    merchant: 'Bomgaars',
    image: 'https://static.slickdealscdn.com/a.jpg',
    votes: 44,
    freeShipping: false,
    postedAt: 'Sun, 29 Nov 2026 18:26:19 +0000',
  };

  it('maps a post onto a product that links back to the thread, not the merchant', () => {
    const product = slickdealsPostToProduct(post);
    expect(product).not.toBeNull();
    expect(product!.id).toBe('slickdeals-20433588');
    expect(product!.productUrl).toBe(post.threadUrl);
    expect(product!.source).toBe('slickdeals');
    expect(product!.sellerName).toBe('Bomgaars');
    expect(product!.sale).toMatchObject({
      kind: 'deal-feed',
      declaredBy: 'slickdeals',
      evidence: 'syndication-feed',
    });
    expect(product!.sale!.label).toBe('Hot deal');
    // The post's own date and score travel with the deal as freshness + heat.
    expect(product!.sale!.postedAt).toBe('2026-11-29T18:26:19.000Z');
    expect(product!.sale!.heat).toEqual({ votes: 44 });
  });

  it('drops a post the community did not back', () => {
    expect(slickdealsPostToProduct({ ...post, votes: 4 })).toBeNull();
    expect(slickdealsPostToProduct({ ...post, votes: undefined })).toBeNull();
  });

  it('drops a post with no usable price', () => {
    expect(slickdealsPostToProduct({ ...post, price: undefined })).toBeNull();
    expect(slickdealsPostToProduct({ ...post, price: 4.99 })).toBeNull();
  });

  it('keeps a freebie at $0 instead of dropping it for having no price', () => {
    const product = slickdealsPostToProduct({
      ...post,
      name: 'Sample Box of Coffee Pods — Free',
      price: undefined,
    });
    expect(product).not.toBeNull();
    expect(product!.price).toBe(0);
    expect(product!.sale).toMatchObject({ kind: 'freebie', label: 'Free' });
  });

  it('carries a coupon code the post states', () => {
    const product = slickdealsPostToProduct({ ...post, couponCode: 'SAVE20' });
    expect(product!.sale?.couponCode).toBe('SAVE20');
  });
});

describe('parseCouponCode', () => {
  it('reads a code after "promo code" or "coupon code"', () => {
    expect(parseCouponCode('AirPods Pro 2 $189 (promo code: APPLE20)')).toBe('APPLE20');
    expect(parseCouponCode('Nike hoodie $40', 'Use coupon code NIKE40 at checkout')).toBe('NIKE40');
  });

  it('reads a bare "code XXXX"', () => {
    expect(parseCouponCode('Office chair $99 — code CHAIR15')).toBe('CHAIR15');
  });

  it('ignores prose that is not a code', () => {
    expect(parseCouponCode('Free shipping with code FREE')).toBeUndefined();
    expect(parseCouponCode('Save with the code shown at checkout')).toBeUndefined();
    expect(parseCouponCode('Dyson V8 $299')).toBeUndefined();
  });
});

describe('isFreebie', () => {
  it('accepts a free product', () => {
    expect(isFreebie('Free 12oz Coffee Bag')).toBe(true);
    expect(isFreebie('Protein Bar (Free after coupon)')).toBe(true);
  });

  it('rejects free shipping, which is not a free product', () => {
    expect(isFreebie('Dyson V8 $299 + Free Shipping')).toBe(false);
    expect(isFreebie('Monitor $149 with free delivery')).toBe(false);
    expect(isFreebie('Keyboard $59 + Free S&H')).toBe(false);
  });
});
