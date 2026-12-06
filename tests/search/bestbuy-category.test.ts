import { describe, expect, it } from 'vitest';
import {
  bestBuyQueryTokens,
  bestBuyProductMatchesQuery,
  pickBestBuyCategory,
  type BestBuyCategory,
} from '@/search/providers/bestbuy-category';
import { buildBestBuyProductsFilter } from '@/lib/bestbuy';

const category = (id: string, name: string, path: string[]): BestBuyCategory => ({ id, name, path });

/** Real categories returned by `categories((search=playstation 5 console))`. */
const PLAYSTATION_CATEGORIES: BestBuyCategory[] = [
  category('pcmcat1572034351415', 'PlayStation 5', ['Best Buy', 'Video Games', 'PlayStation', 'PlayStation 5']),
  category('pcmcat1609792853531', 'PlayStation Console Protection', [
    'Best Buy', 'Services', 'Geek Squad', 'Geek Squad Protection',
    'Gaming Consoles & Handhelds Protection Plans', 'PlayStation Console Protection',
  ]),
  category('pcmcat1658442858943', 'PlayStation Plus', ['Best Buy', 'Video Games', 'PlayStation', 'PlayStation Plus']),
  category('pcmcat169900050005', 'PlayStation Gift Cards', [
    'Best Buy', 'Gift Cards', 'Specialty Gift Cards', 'Gaming Gift Cards', 'PlayStation Gift Cards',
  ]),
  category('pcmcat1720708592515', 'PlayStation Deals', [
    'Best Buy', 'Best Buy Top Deals', 'All Electronics Deals', 'All Video Game Deals', 'PlayStation Deals',
  ]),
  category('pcmcat1741974777714', 'PlayStation', ['Best Buy', 'Video Games', 'PlayStation']),
  category('pcmcat1766164184501', 'PlayStation Consoles', [
    'Best Buy', 'Video Games', 'PlayStation', 'PlayStation Consoles',
  ]),
  category('pcmcat295700050012', 'PlayStation 4', ['Best Buy', 'Video Games', 'PlayStation', 'PlayStation 4']),
  category('pcmcat296300050017', 'PS4 Consoles', [
    'Best Buy', 'Video Games', 'PlayStation', 'PlayStation 4', 'PS4 Consoles',
  ]),
  category('pcmcat748302046785', 'PlayStation VR2', [
    'Best Buy', 'Video Games', 'Virtual Reality', 'PlayStation VR2',
  ]),
];

describe('bestBuyQueryTokens', () => {
  it('drops request words and folds plurals', () => {
    expect(bestBuyQueryTokens('gaming headsets for the new release')).toEqual(['gaming', 'headset']);
    expect(bestBuyQueryTokens('Nintendo Switch games')).toEqual(['nintendo', 'switch', 'game']);
  });

  it('keeps digits and single letters, which carry the model number', () => {
    expect(bestBuyQueryTokens('playstation 5 console')).toEqual(['playstation', '5', 'console']);
    expect(bestBuyQueryTokens('xbox series x console')).toEqual(['xbox', 'sery', 'x', 'console']);
  });

  it('treats the Series X and Series S as different model lines', () => {
    const list = [
      category('xbox', 'XBOX', ['Best Buy', 'Video Games', 'XBOX']),
      category('consoles', 'XBOX Consoles', ['Best Buy', 'Video Games', 'XBOX', 'XBOX Consoles']),
      category('xx', 'XBOX Series X Consoles', [
        'Best Buy', 'Video Games', 'XBOX', 'XBOX Series X|S', 'XBOX Series X|S Consoles', 'XBOX Series X Consoles',
      ]),
      category('ss', 'XBOX Series S Consoles', [
        'Best Buy', 'Video Games', 'XBOX', 'XBOX Series X|S', 'XBOX Series X|S Consoles', 'XBOX Series S Consoles',
      ]),
    ];
    // Only the Series X category covers every word of the query.
    expect(pickBestBuyCategory('xbox series x console', list)?.id).toBe('xx');
    expect(pickBestBuyCategory('xbox series s console', list)?.id).toBe('ss');
  });
});

describe('pickBestBuyCategory', () => {
  it('scopes a console query to the console category, not the whole brand', () => {
    const chosen = pickBestBuyCategory('playstation 5 console', PLAYSTATION_CATEGORIES);
    expect(chosen?.id).toBe('pcmcat1572034351415');
    expect(chosen?.name).toBe('PlayStation 5');
  });

  it('prefers the deepest matching category', () => {
    const list = [
      category('parent', 'PlayStation', ['Best Buy', 'Video Games', 'PlayStation']),
      category('child', 'PlayStation Consoles', ['Best Buy', 'Video Games', 'PlayStation', 'PlayStation Consoles']),
      category('leaf', 'PlayStation 5 Consoles', [
        'Best Buy', 'Video Games', 'PlayStation', 'PlayStation 5', 'PlayStation 5 Consoles',
      ]),
    ];
    expect(pickBestBuyCategory('playstation 5 consoles', list)?.id).toBe('leaf');
  });

  it('never scopes to services, gift cards or deal pages', () => {
    const onlyJunk = PLAYSTATION_CATEGORIES.filter((entry) => /Gift Cards|Protection|Deals/.test(entry.name));
    expect(pickBestBuyCategory('playstation 5 console', onlyJunk)).toBeUndefined();
  });

  it('scopes headsets even when the query carries extra words', () => {
    const list = [
      category('pcmcat1546550106595', 'Gaming Controllers', [
        'Best Buy', 'Video Games', 'Video Game Accessories', 'Gaming Controllers',
      ]),
      category('pcmcat1572279759550', 'Gaming Headsets', [
        'Best Buy', 'Video Games', 'Video Game Accessories', 'Gaming Headsets',
      ]),
      category('abcat0106021', 'Gaming Chairs', [
        'Best Buy', 'Home, Furniture & Office', 'Furniture & Decor', 'Gaming Furniture', 'Gaming Chairs',
      ]),
    ];
    expect(pickBestBuyCategory('gaming headset microphone', list)?.id).toBe('pcmcat1572279759550');
    expect(pickBestBuyCategory('gaming headset', list)?.id).toBe('pcmcat1572279759550');
  });

  it('falls back to partial overlap when no category name is fully covered', () => {
    const list = [
      category('controllers', 'Gaming Controllers', [
        'Best Buy', 'Video Games', 'Video Game Accessories', 'Gaming Controllers',
      ]),
      category('pccontrollers', 'PC Gaming Controllers', [
        'Best Buy', 'Computers & Tablets', 'PC Gaming', 'PC Gaming Accessories', 'PC Gaming Controllers',
      ]),
    ];
    // "wireless" is not in any category name; gaming + controller still match.
    expect(pickBestBuyCategory('wireless gaming controller', list)?.id).toBe('controllers');
  });

  it('declines to scope when the overlap is too thin', () => {
    const list = [
      category('controllers', 'Gaming Controllers', [
        'Best Buy', 'Video Games', 'Video Game Accessories', 'Gaming Controllers',
      ]),
    ];
    // One shared word out of three is not evidence of the right category.
    expect(pickBestBuyCategory('controller charging dock', list)).toBeUndefined();
    expect(pickBestBuyCategory('', list)).toBeUndefined();
    expect(pickBestBuyCategory('playstation 5 console', [])).toBeUndefined();
  });
});

describe('buildBestBuyProductsFilter', () => {
  it('builds the unscoped bag-of-words filter', () => {
    expect(buildBestBuyProductsFilter('playstation 5 console')).toBe(
      '((search=playstation%205%20console))'
    );
  });

  it('quotes the category id, which Best Buy requires', () => {
    expect(buildBestBuyProductsFilter('playstation 5 console', 'pcmcat1572034351415')).toBe(
      '((search=playstation%205%20console)&(categoryPath.id="pcmcat1572034351415"))'
    );
  });

  it('refuses an id that could break the filter syntax', () => {
    expect(() => buildBestBuyProductsFilter('x', 'pcmcat"&(severe')).toThrow(/Invalid Best Buy category id/);
  });
});

describe('bestBuyProductMatchesQuery', () => {
  it('keeps a product that shares the query words', () => {
    expect(
      bestBuyProductMatchesQuery(
        'gaming headset microphone',
        'Astro Gaming - A10 Gen 2 Wired Over-the-Ear Gaming Headset - Black'
      )
    ).toBe(true);
  });

  it('drops unrelated stock from a scoped category page', () => {
    // Observed: Best Buy's Nintendo Switch category page carries this card.
    expect(bestBuyProductMatchesQuery('nintendo switch console', 'Cricket Wireless - Sim Card - Multi')).toBe(false);
  });

  it('keeps a refurbished console that only shares the model word', () => {
    expect(
      bestBuyProductMatchesQuery('nintendo switch console', 'Geek Squad Refurbished Good - Switch 32GB Console')
    ).toBe(true);
  });
});
