// ── Gift wizard: client-safe step model ─────────────────────────────────
//
// Mirrors the shape of Shop's gift onboarding (relation → age → category →
// interests) but keeps Emporika's own data model: the wizard only decides
// which fields land in `GiftRecipient`, and which interests are worth
// offering for that person.
//
// Everything here is pure and client-safe — no index data, no network. The
// questions exist to make profile creation faster than the flat form, not to
// make a different kind of decision: `search/gift/brief.ts` still decides
// what gets searched.

import { INTERESTS } from './taxonomy';
import { RECIPIENT_RELATIONS } from './types';
import type {
  AgeBracket,
  Gender,
  InterestGroup,
  InterestId,
  InterestSummary,
  RecipientRelation,
} from './types';

export { RECIPIENT_RELATIONS };
export type { RecipientRelation };

// ── Steps ──────────────────────────────────────────────────────────────

export const WIZARD_STEPS = ['relation', 'age', 'category', 'interests', 'extras'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export const WIZARD_STEP_LABELS: Record<WizardStep, string> = {
  relation: 'Who',
  age: 'Age',
  category: 'Category',
  interests: 'Interests',
  extras: 'Budget',
};

// ── Relation ───────────────────────────────────────────────────────────

export const RELATION_LABELS: Record<RecipientRelation, string> = {
  partner: 'Partner',
  child: 'Child',
  friend: 'Friend',
  parent: 'Parent',
  other: 'Someone else',
};

/** One line under each relation card, in the shopper's voice. */
export const RELATION_HINTS: Record<RecipientRelation, string> = {
  partner: 'The person you share a home with',
  child: 'Your kid, or a kid you buy for',
  friend: 'The one who never asks for anything',
  parent: 'Mom, dad, or a parent figure',
  other: 'A sibling, colleague, or anyone else',
};

// ── Age brackets ───────────────────────────────────────────────────────

export interface WizardAgeOption {
  id: AgeBracket;
  /** What the chip shows first. */
  label: string;
  /** The finer print under the label. */
  detail: string;
  /**
   * Age stored on the recipient. The gift engine only ever reads the
   * bracket, so a representative age inside it is lossless for search.
   */
  representativeAge: number;
}

export const WIZARD_AGE_OPTIONS: WizardAgeOption[] = [
  { id: 'infant', label: 'Baby', detail: 'Under 1', representativeAge: 0 },
  { id: 'toddler', label: 'Toddler', detail: '1–3', representativeAge: 2 },
  { id: 'child', label: 'Kid', detail: '4–8', representativeAge: 6 },
  { id: 'tween', label: 'Tween', detail: '9–12', representativeAge: 10 },
  { id: 'teen', label: 'Teen', detail: '13–17', representativeAge: 15 },
  { id: 'young_adult', label: '18–25', detail: 'Young adult', representativeAge: 21 },
  { id: 'adult', label: '26–40', detail: 'Adult', representativeAge: 32 },
  { id: 'mature_adult', label: '41–60', detail: 'Adult', representativeAge: 50 },
  { id: 'senior', label: '60+', detail: 'Senior', representativeAge: 68 },
];

// ── Category ───────────────────────────────────────────────────────────

export interface WizardCategoryOption {
  gender: Gender;
  label: string;
  hint: string;
}

/**
 * Category chips. A child gets girl/boy/all; an adult shop gets
 * women's/men's/all plus a non-binary option, since Emporika's schema
 * already records one.
 */
export function categoryOptions(relation: RecipientRelation): WizardCategoryOption[] {
  if (relation === 'child') {
    return [
      { gender: 'woman', label: 'Girl', hint: 'Her' },
      { gender: 'man', label: 'Boy', hint: 'His' },
      { gender: 'unspecified', label: 'All', hint: 'Either' },
    ];
  }
  return [
    { gender: 'woman', label: "Women's", hint: 'For her' },
    { gender: 'man', label: "Men's", hint: 'For him' },
    { gender: 'nonbinary', label: 'Non-binary', hint: 'For them' },
    { gender: 'unspecified', label: 'All', hint: 'Anything' },
  ];
}

// ── Interest shortlist ─────────────────────────────────────────────────

const GROUP_ORDER: InterestGroup[] = [
  'food_drink',
  'home',
  'tech',
  'style',
  'outdoors',
  'fitness',
  'creative',
  'media',
  'life',
];

/** Every id in a group, in picker order. */
function group(groupId: InterestGroup): InterestId[] {
  return INTERESTS.filter((interest) => interest.group === groupId).map((interest) => interest.id);
}

/** Interests for a person without an age-specific list to draw on. */
const ADULT_SHORTLISTS: Record<Exclude<RecipientRelation, 'child'>, InterestId[]> = {
  partner: [
    ...group('food_drink'),
    ...group('home'),
    ...group('style'),
    ...group('tech'),
    ...group('media'),
    'travel',
    'music',
    'fitness',
    'yoga',
    'running',
    'pets',
    'art_supplies',
  ],
  friend: [
    ...group('food_drink'),
    ...group('media'),
    ...group('creative'),
    ...group('style'),
    ...group('tech'),
    ...group('outdoors'),
    ...group('fitness'),
    'pets',
    'travel',
    'gardening',
  ],
  parent: [
    'coffee',
    'tea',
    'cooking',
    'baking',
    'grilling',
    'gardening',
    'home_decor',
    'candles_scents',
    'organization',
    'reading',
    'art_supplies',
    'jewelry',
    'pets',
    'travel',
    'music',
    'tools_diy',
  ],
  // No assumption to make, so offer the full taxonomy.
  other: [...group('food_drink'), ...group('home'), ...group('tech'), ...group('style'), ...group('outdoors'), ...group('fitness'), ...group('creative'), ...group('media'), ...group('life')],
};

/** Babies and toddlers: nothing that needs fine motor skills or money. */
const BABY_SHORTLIST: InterestId[] = ['toys_play', 'reading', 'music', 'crafts_diy'];

/** Kids and tweens: play, making, and the first gadgets. */
const KID_SHORTLIST: InterestId[] = [
  'toys_play',
  'reading',
  'crafts_diy',
  'art_supplies',
  'board_games',
  'music',
  'tech_gadgets',
  'gaming',
  'hiking',
  'fitness',
];

/** Teens: style and tech matter, and beauty is a live category. */
const TEEN_SHORTLIST: InterestId[] = [
  'gaming',
  'tech_gadgets',
  'audio',
  'music',
  'board_games',
  'reading',
  'art_supplies',
  'crafts_diy',
  'fashion_accessories',
  'jewelry',
  'beauty_skincare',
  'fitness',
  'running',
  'travel',
];

export interface WizardInterestQuery {
  relation: RecipientRelation;
  bracket: AgeBracket;
  gender: Gender;
}

/**
 * The interest chips worth showing for this person. Age narrows first (a
 * toddler's list is not an adult list), then relation, then one narrow
 * category rule: teen boys are not offered beauty.
 */
export function wizardInterests({ relation, bracket, gender }: WizardInterestQuery): InterestSummary[] {
  let ids: InterestId[];
  let drop: InterestId[] = [];

  if (bracket === 'infant' || bracket === 'toddler') {
    ids = BABY_SHORTLIST;
  } else if (bracket === 'child' || bracket === 'tween') {
    ids = KID_SHORTLIST;
  } else if (bracket === 'teen') {
    ids = TEEN_SHORTLIST;
    if (gender === 'man') drop = ['beauty_skincare', 'jewelry'];
  } else {
    ids = ADULT_SHORTLISTS[relation === 'child' ? 'other' : relation];
  }

  // Alcohol is never a gift for someone under 21.
  if (bracket !== 'young_adult' && bracket !== 'adult' && bracket !== 'mature_adult' && bracket !== 'senior') {
    drop = [...drop, 'wine_spirits'];
  }

  const wanted = new Set(ids.filter((id) => !drop.includes(id)));
  return GROUP_ORDER.flatMap((groupId) =>
    INTERESTS.filter((interest) => interest.group === groupId && wanted.has(interest.id))
  );
}

/** Label for the wizard's final button. */
export function exploreLabel(name: string): string {
  return `Explore gifts for ${name}`;
}
