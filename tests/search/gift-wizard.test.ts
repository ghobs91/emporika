// ── Gift wizard step model ──────────────────────────────────────────────
//
// The wizard offers interests per person; these tests pin the narrowing
// rules so the chip list cannot quietly start offering wine to a toddler.

import { describe, it, expect } from 'vitest';
import {
  RECIPIENT_RELATIONS,
  WIZARD_AGE_OPTIONS,
  categoryOptions,
  exploreLabel,
  wizardInterests,
} from '@/search/gift/wizard';
import type { AgeBracket, Gender } from '@/search/gift/types';

const ids = (relation: Parameters<typeof wizardInterests>[0]['relation'], bracket: AgeBracket, gender: Gender = 'unspecified') =>
  wizardInterests({ relation, bracket, gender }).map((interest) => interest.id);

describe('categoryOptions', () => {
  it('offers girl / boy / all for a child', () => {
    expect(categoryOptions('child').map((option) => option.label)).toEqual(['Girl', 'Boy', 'All']);
  });

  it('offers women’s / men’s / non-binary / all for an adult relation', () => {
    expect(categoryOptions('partner').map((option) => option.gender)).toEqual([
      'woman',
      'man',
      'nonbinary',
      'unspecified',
    ]);
  });
});

describe('wizardInterests', () => {
  it('keeps a baby list to baby-appropriate interests', () => {
    const list = ids('child', 'infant');
    expect(list).toContain('toys_play');
    expect(list).not.toContain('gaming');
    expect(list).not.toContain('wine_spirits');
    expect(list).not.toContain('tools_diy');
  });

  it('widens the list for a kid but still excludes alcohol', () => {
    const list = ids('child', 'child');
    expect(list).toContain('board_games');
    expect(list).toContain('crafts_diy');
    expect(list).not.toContain('wine_spirits');
  });

  it('does not offer beauty or jewelry to a teen boy', () => {
    const boy = ids('child', 'teen', 'man');
    expect(boy).not.toContain('beauty_skincare');
    expect(boy).not.toContain('jewelry');
    expect(boy).toContain('gaming');
  });

  it('does offer beauty and jewelry to a teen girl', () => {
    const girl = ids('child', 'teen', 'woman');
    expect(girl).toContain('beauty_skincare');
    expect(girl).toContain('jewelry');
  });

  it('narrows by relation for adults', () => {
    const parent = ids('parent', 'mature_adult');
    const friend = ids('friend', 'adult');
    expect(parent).toContain('tools_diy');
    expect(parent).not.toContain('gaming');
    expect(friend).toContain('gaming');
    expect(friend).toContain('pets');
  });

  it('falls back to the broad list when a child relation has an adult age', () => {
    const list = ids('child', 'adult');
    expect(list).toContain('coffee');
    expect(list).toContain('home_decor');
  });

  it('never repeats an interest and keeps group order', () => {
    const list = ids('partner', 'adult');
    expect(new Set(list).size).toBe(list.length);
    const firstFood = list.findIndex((id) => id === 'coffee');
    const firstTech = list.findIndex((id) => id === 'tech_gadgets');
    expect(firstFood).toBeGreaterThanOrEqual(0);
    expect(firstFood).toBeLessThan(firstTech);
  });

  it('exposes every relation the schema accepts', () => {
    expect(RECIPIENT_RELATIONS).toEqual(['partner', 'child', 'friend', 'parent', 'other']);
  });

  it('maps every age chip to a distinct bracket and a representative age', () => {
    expect(WIZARD_AGE_OPTIONS.map((option) => option.id)).toEqual([
      'infant',
      'toddler',
      'child',
      'tween',
      'teen',
      'young_adult',
      'adult',
      'mature_adult',
      'senior',
    ]);
    expect(WIZARD_AGE_OPTIONS.every((option) => option.representativeAge >= 0)).toBe(true);
  });
});

describe('exploreLabel', () => {
  it('names the final button after the recipient', () => {
    expect(exploreLabel('Priya')).toBe('Explore gifts for Priya');
  });
});
