import { describe, expect, it } from 'vitest';
import {
  CURATIONS,
  CURATION_ICONS,
  CURATION_LIMITS,
  PRICE_POINT_CEILINGS,
  PRICE_POINT_LABELS,
  curationBySlug,
  curationIntents,
  curationSearchCount,
  curationToIntentRequests,
  curationsForInterests,
  curationsForRecipient,
  filterCurations,
  matchesCurationFilter,
  relatedCurations,
  sectionIndexFromIntentId,
  slugFromIntentId,
  type Curation,
} from '@/search/gift/curations';
import { AGE_BRACKETS, INTEREST_IDS, RECIPIENT_RELATIONS } from '@/search/gift/types';
import { giftSearchRequestSchema, GIFT_REQUEST_LIMITS } from '@/search/gift/request';

const PRICE_POINTS = Object.keys(PRICE_POINT_LABELS) as Array<keyof typeof PRICE_POINT_LABELS>;

describe('curation catalogue', () => {
  it('has unique, URL-safe slugs', () => {
    const slugs = CURATIONS.map((entry) => entry.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) {
      expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }
  });

  it('resolves every slug', () => {
    for (const curation of CURATIONS) {
      expect(curationBySlug(curation.slug)).toBe(curation);
    }
    expect(curationBySlug('nope')).toBeUndefined();
  });

  it('writes copy of a usable length', () => {
    for (const curation of CURATIONS) {
      expect(curation.title.length, curation.slug).toBeGreaterThan(2);
      expect(curation.title.length, curation.slug).toBeLessThanOrEqual(60);
      expect(curation.deck.length, curation.slug).toBeGreaterThan(5);
      expect(curation.deck.length, curation.slug).toBeLessThanOrEqual(120);
      expect(curation.editorial.length, curation.slug).toBeGreaterThan(40);
    }
  });

  it('covers a category rather than a single product', () => {
    // Depth is the product promise: a guide that searches two ideas in one
    // category is an ad, not a guide. Every guide must have real breadth, and
    // the gaming guide — the one called out for being shallow — must reach the
    // consoles, the games and the retro shelf, not just the accessories.
    for (const curation of CURATIONS) {
      const searches = curationSearchCount(curation);
      expect(searches, curation.slug).toBeGreaterThanOrEqual(6);
      expect(curation.sections.length, curation.slug).toBeGreaterThanOrEqual(2);
    }

    const gaming = curationBySlug('gaming-night');
    expect(gaming).toBeDefined();
    const queries = curationIntents(gaming!).map((intent) => intent.query).join(' | ');
    expect(queries).toMatch(/console/i);
    expect(queries).toMatch(/games/i);
    expect(queries).toMatch(/retro/i);
  });

  it('never spends two searches on the same query', () => {
    for (const curation of CURATIONS) {
      const queries = curationIntents(curation).map((intent) => intent.query);
      expect(new Set(queries).size, curation.slug).toBe(queries.length);
    }
  });

  it('has at least one populated section within the section cap', () => {
    for (const curation of CURATIONS) {
      expect(curation.sections.length, curation.slug).toBeGreaterThan(0);
      expect(curation.sections.length, curation.slug).toBeLessThanOrEqual(CURATION_LIMITS.maxSections);
      for (const section of curation.sections) {
        expect(section.heading.length, curation.slug).toBeGreaterThan(2);
        expect(section.body.length, curation.slug).toBeGreaterThan(10);
        expect(section.intents.length, `${curation.slug}/${section.heading}`).toBeGreaterThan(0);
      }
    }
  });

  it('keeps every guide under the search budget', () => {
    for (const curation of CURATIONS) {
      expect(curationSearchCount(curation), curation.slug).toBeLessThanOrEqual(
        CURATION_LIMITS.maxIntents
      );
      expect(curationSearchCount(curation)).toBeLessThanOrEqual(GIFT_REQUEST_LIMITS.maxIntents);
      expect(curationIntents(curation).length).toBe(curationSearchCount(curation));
    }
  });

  it('only tags guides with real taxonomy ids', () => {
    const relations = new Set<string>(RECIPIENT_RELATIONS);
    const brackets = new Set<string>(AGE_BRACKETS);
    const interests = new Set<string>(INTEREST_IDS);
    const prices = new Set<string>(PRICE_POINTS);

    for (const curation of CURATIONS) {
      const { tags } = curation;
      expect(tags.recipients.length, curation.slug).toBeGreaterThan(0);
      expect(tags.ages.length, curation.slug).toBeGreaterThan(0);
      expect(tags.interests.length, curation.slug).toBeGreaterThan(0);
      expect(tags.pricePoints.length, curation.slug).toBeGreaterThan(0);
      for (const relation of tags.recipients) expect(relations.has(relation), curation.slug).toBe(true);
      for (const age of tags.ages) expect(brackets.has(age), curation.slug).toBe(true);
      for (const id of tags.interests) expect(interests.has(id), curation.slug).toBe(true);
      for (const point of tags.pricePoints) expect(prices.has(point), curation.slug).toBe(true);
    }
  });

  it('links only to guides that exist', () => {
    for (const curation of CURATIONS) {
      for (const slug of curation.related ?? []) {
        expect(slug, curation.slug).not.toBe(curation.slug);
        expect(curationBySlug(slug), `${curation.slug} → ${slug}`).toBeDefined();
      }
    }
  });
});

describe('curation search compilation', () => {
  it('produces unique intent ids that encode their section', () => {
    for (const curation of CURATIONS) {
      const requests = curationToIntentRequests(curation);
      const ids = requests.map((request) => request.intentId);
      expect(new Set(ids).size, curation.slug).toBe(ids.length);

      for (const request of requests) {
        expect(slugFromIntentId(request.intentId)).toBe(curation.slug);
        const index = sectionIndexFromIntentId(request.intentId);
        expect(index).not.toBeNull();
        expect(index!).toBeGreaterThanOrEqual(0);
        expect(index!).toBeLessThan(curation.sections.length);
        expect(request.families).toEqual(['interest']);
      }
    }
  });

  it('ignores intent ids that are not curations', () => {
    expect(sectionIndexFromIntentId('brief/interest/coffee')).toBeNull();
    expect(sectionIndexFromIntentId('coffee/0/1')).toBeNull();
    expect(slugFromIntentId('gift/coffee')).toBeNull();
  });

  it('produces requests the API schema accepts', () => {
    for (const curation of CURATIONS) {
      const parsed = giftSearchRequestSchema.safeParse({
        intents: curationToIntentRequests(curation),
        resultsPerIntent: 14,
        maxResults: 60,
      });
      expect(parsed.success, curation.slug).toBe(true);
    }
  });

  it('respects the intent cap even for an oversized guide', () => {
    const oversized: Curation = {
      ...CURATIONS[0],
      sections: Array.from({ length: 3 }, (_, index) => ({
        heading: `Section ${index}`,
        body: 'Body copy that is long enough to pass validation.',
        intents: Array.from({ length: 5 }, (_, intentIndex) => ({
          query: `query ${index} ${intentIndex}`,
          label: `label ${index} ${intentIndex}`,
          why: 'Because it is a gift.',
        })),
      })),
    };
    expect(curationToIntentRequests(oversized)).toHaveLength(CURATION_LIMITS.maxIntents);
  });
});

describe('curation facets', () => {
  it('filters by relation, age, interest and price point', () => {
    const kids = filterCurations({ relation: 'child' });
    expect(kids.length).toBeGreaterThan(0);
    expect(kids.every((entry) => entry.tags.recipients.includes('child'))).toBe(true);

    const baby = filterCurations({ bracket: 'toddler' });
    expect(baby.length).toBeGreaterThan(0);
    expect(baby.some((entry) => entry.slug === 'little-hands')).toBe(true);

    const coffee = filterCurations({ interest: 'coffee' });
    expect(coffee.map((entry) => entry.slug)).toContain('coffee-ritual');

    const luxury = filterCurations({ pricePoint: 'luxury' });
    expect(luxury.every((entry) => entry.tags.pricePoints.includes('luxury'))).toBe(true);
  });

  it('intersects filters instead of unioning them', () => {
    const both = filterCurations({ relation: 'child', pricePoint: 'luxury' });
    expect(both).toHaveLength(0);
    expect(matchesCurationFilter(CURATIONS[0], {})).toBe(true);
  });

  it('defines a ceiling for every price point except luxury', () => {
    expect(PRICE_POINT_CEILINGS.budget).toBe(50);
    expect(PRICE_POINT_CEILINGS.midrange).toBe(150);
    expect(PRICE_POINT_CEILINGS.luxury).toBeUndefined();
  });

  it('finds guides by interest', () => {
    expect(curationsForInterests([])).toHaveLength(0);
    const coffee = curationsForInterests(['coffee']);
    expect(coffee.some((entry) => entry.slug === 'coffee-ritual')).toBe(true);
  });
});

describe('curation recommendation', () => {
  it('puts guides sharing more interests first', () => {
    const results = curationsForRecipient({ interests: ['coffee'], relation: 'friend' });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].tags.interests).toContain('coffee');
  });

  it('is deterministic for identical input', () => {
    const input = { interests: ['reading', 'tea'] as const, relation: 'parent' as const };
    const first = curationsForRecipient({ interests: [...input.interests], relation: input.relation });
    const second = curationsForRecipient({ interests: [...input.interests], relation: input.relation });
    expect(first.map((entry) => entry.slug)).toEqual(second.map((entry) => entry.slug));
  });

  it('returns nothing when no guide shares anything', () => {
    // An empty interest set cannot score, whatever the relation.
    expect(curationsForRecipient({ interests: [], relation: 'partner' })).toHaveLength(0);
  });

  it('ranks a strong interest match first and keeps every result relevant', () => {
    const ranked = curationsForRecipient({ interests: ['gaming'], relation: 'parent' });
    expect(ranked[0].slug).toBe('gaming-night');
    // Relation and age only order the shortlist; they never add a guide that
    // shares no interest, because that would just be the whole catalogue.
    expect(ranked.every((entry) => entry.tags.interests.includes('gaming'))).toBe(true);
  });
});

describe('related guides', () => {
  it('never includes the current guide and caps the list', () => {
    for (const curation of CURATIONS) {
      const related = relatedCurations(curation, 3);
      expect(related.length, curation.slug).toBeLessThanOrEqual(3);
      expect(related.some((entry) => entry.slug === curation.slug), curation.slug).toBe(false);
      const slugs = related.map((entry) => entry.slug);
      expect(new Set(slugs).size, curation.slug).toBe(slugs.length);
    }
  });
});

describe('card glyphs', () => {
  it('gives every guide an icon that describes it', () => {
    // The card used to render one Gift glyph for all 28 guides, which told a
    // shopper nothing. Distinct keys keep the grid scannable.
    const used = new Set(CURATIONS.map((entry) => entry.icon));
    expect(used.size).toBeGreaterThanOrEqual(20);
    for (const icon of used) expect(CURATION_ICONS).toContain(icon);
    for (const curation of CURATIONS) expect(curation.icon, curation.slug).toBeTruthy();
  });

  it('does not give two unrelated guides the same glyph by accident', () => {
    const byIcon = new Map<string, string[]>();
    for (const curation of CURATIONS) {
      byIcon.set(curation.icon, [...(byIcon.get(curation.icon) ?? []), curation.slug]);
    }
    const shared = [...byIcon.entries()].filter(([, slugs]) => slugs.length > 1);
    expect(shared.map(([icon, slugs]) => `${icon}: ${slugs.join(', ')}`)).toEqual([]);
  });
});
