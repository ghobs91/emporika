// ── Gift guides (curations) ─────────────────────────────────────────────
//
// A gift guide is an editorial collection: a point of view ("small shiny
// things"), a few sections, and for each section the searches that fill it.
// The copy is authored here; the products are always live retailer results,
// so a guide never shows a stale catalogue and never needs a product database.
//
// Rules this module keeps:
//  - A guide is data, not a second ranking path. It compiles into ordinary
//    gift intents (`GiftIntentRequest`) and travels through the same request,
//    filter, entity-resolution and ranking pipeline as Gift Genie.
//  - Every guide is bounded (≤ `CURATION_LIMITS.maxIntents` searches) because
//    retailer APIs are the shared, rate-limited resource.
//  - Tagging is explicit and exhaustive: a guide that cannot say who it is for
//    cannot be recommended to anyone.

import type { AgeBracket, InterestId, RecipientRelation } from './types';
import { INTERESTS } from './taxonomy';
import type { GiftIntentRequest } from './request';

export const CURATION_LIMITS = {
  /**
   * The request contract accepts 12. Depth is the point of a guide: a
   * category like gaming needs consoles, games and the retro shelf, which does
   * not fit in four searches. Each guide stays inside the cap so the fan-out
   * cannot outgrow the retailer rate limits.
   */
  maxIntents: 12,
  maxSections: 5,
} as const;

export type PricePoint = 'budget' | 'midrange' | 'luxury';

export const PRICE_POINT_LABELS: Record<PricePoint, string> = {
  budget: 'Under $50',
  midrange: '$50–150',
  luxury: '$150+',
};

/** Price ceilings used for the "budget" facets, in whole dollars. */
export const PRICE_POINT_CEILINGS: Record<PricePoint, number | undefined> = {
  budget: 50,
  midrange: 150,
  luxury: undefined,
};

export const CURATION_ACCENTS = ['blue', 'amber', 'emerald', 'rose', 'violet', 'slate'] as const;
export type CurationAccent = (typeof CURATION_ACCENTS)[number];

/**
 * Glyph keys, not components: this module stays React-free so the catalogue can
 * be unit-tested and imported by the schema layer. `components/CurationIcon`
 * owns the lucide mapping.
 */
export const CURATION_ICONS = [
  'coffee',
  'tea',
  'cooking',
  'baking',
  'grill',
  'homeDecor',
  'plants',
  'desk',
  'audio',
  'gaming',
  'camera',
  'smartHome',
  'beauty',
  'bag',
  'jewelry',
  'watch',
  'camping',
  'hiking',
  'cycling',
  'fitness',
  'crafts',
  'reading',
  'boardGames',
  'pets',
  'kidsToys',
  'apartment',
  'budget',
  'luxury',
] as const;
export type CurationIcon = (typeof CURATION_ICONS)[number];

export interface CurationIntent {
  /** Literal retailer query. Short phrases search better than sentences. */
  query: string;
  /** Short provenance label under the card. */
  label: string;
  /** Why this belongs in the guide — shown on the card. */
  why: string;
  maxPrice?: number;
  brands?: string[];
  categories?: string[];
}

export interface CurationSection {
  heading: string;
  body: string;
  intents: CurationIntent[];
}

export interface CurationTags {
  /** Who the guide is written for. */
  recipients: RecipientRelation[];
  /** Ages it is appropriate for. */
  ages: AgeBracket[];
  /** Interests it serves — drives matching and the interest facet. */
  interests: InterestId[];
  pricePoints: PricePoint[];
}

export interface Curation {
  slug: string;
  title: string;
  /** One line under the title. */
  deck: string;
  /** The point of view, 2–3 sentences. */
  editorial: string;
  accent: CurationAccent;
  /** What the guide is about — drives the card glyph. */
  icon: CurationIcon;
  tags: CurationTags;
  sections: CurationSection[];
  /** Guides worth showing next. Slugs, resolved defensively. */
  related?: string[];
}

const EVERY_AGE: AgeBracket[] = [
  'infant',
  'toddler',
  'child',
  'tween',
  'teen',
  'young_adult',
  'adult',
  'mature_adult',
  'senior',
];

const ADULT_AGES: AgeBracket[] = ['young_adult', 'adult', 'mature_adult', 'senior'];

const interest = (id: InterestId) => INTERESTS.find((entry) => entry.id === id);

/** Interests are only referenced by id; the labels come from the taxonomy. */
const interestLabel = (id: InterestId) => interest(id)?.label ?? id;

// ── The guides ─────────────────────────────────────────────────────────

export const CURATIONS: Curation[] = [
  {
    slug: 'coffee-ritual',
    title: 'The coffee ritual',
    deck: 'Everything that happens before the first sip.',
    editorial:
      'A good coffee gift is about the habit, not the caffeine: the grinder someone would never buy themselves, the mug they reach for every morning. These are the pieces that survive daily use.',
    accent: 'amber',
    icon: 'coffee',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: ADULT_AGES,
      interests: ['coffee'],
      pricePoints: ['budget', 'midrange', 'luxury'],
    },
    sections: [
      {
        heading: 'The brew itself',
        body: 'Grinders, pour-over kits and the machines that make a better cup without a learning curve.',
        intents: [
          {
            query: 'burr coffee grinder',
            label: `${interestLabel('coffee')} · grind`,
            why: 'The upgrade that changes every cup after it.',
          },
          {
            query: 'pour over coffee maker',
            label: `${interestLabel('coffee')} · brew`,
            why: 'A slow, deliberate brew for someone who likes the ritual.',
          },
        ],
      },
      {
        heading: 'The daily objects',
        body: 'The mug, the jug, the beans. Small things that get used every single day.',
        intents: [
          {
            query: 'ceramic coffee mug set',
            label: `${interestLabel('coffee')} · mug`,
            why: 'Chosen for how it feels in the hand, not for a logo.',
            maxPrice: 60,
          },
          {
            query: 'specialty coffee beans gift',
            label: `${interestLabel('coffee')} · beans`,
            why: 'Consumable, so it never becomes clutter.',
            maxPrice: 50,
          },
        ],
      },
      {
        heading: 'The beans themselves',
        body: 'If the grinder is the machine, this is the input — and the one thing that runs out.',
        intents: [
          {
            query: 'whole bean coffee subscription',
            label: `${interestLabel('coffee')} · beans · subscription`,
            why: 'A recurring bag is a gift that keeps arriving.',
            maxPrice: 60,
          },
          {
            query: 'single origin coffee beans',
            label: `${interestLabel('coffee')} · beans · origin`,
            why: 'For someone who reads the tasting notes.',
            maxPrice: 40,
          },
          {
            query: 'decaf coffee beans',
            label: `${interestLabel('coffee')} · beans · decaf`,
            why: 'The friend who loves coffee at 9pm.',
            maxPrice: 30,
          },
        ],
      },
      {
        heading: 'Keep the machine honest',
        body: 'Cleaning and the small parts that quietly decide how the cup tastes.',
        intents: [
          {
            query: 'coffee grinder cleaning tablets',
            label: `${interestLabel('coffee')} · grind · clean`,
            why: 'Unglamorous, and the reason the next bag tastes right.',
            maxPrice: 25,
          },
          {
            query: 'espresso machine descaler',
            label: `${interestLabel('coffee')} · brew · descaler`,
            why: 'Cheap insurance on an expensive machine.',
            maxPrice: 25,
          },
        ],
      },
    ],
    related: ['tea-and-slow-mornings', 'kitchen-that-cooks'],
  },
  {
    slug: 'tea-and-slow-mornings',
    title: 'Tea & slow mornings',
    deck: 'For the person who lets the kettle finish.',
    editorial:
      'Tea gifts live or die on two things: whether the leaves are any good, and whether the brewing kit makes the habit easier. Everything here does one of those two jobs.',
    accent: 'emerald',
    icon: 'tea',
    tags: {
      recipients: ['partner', 'parent', 'friend'],
      ages: ADULT_AGES,
      interests: ['tea'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Brewing kit',
        body: 'Kettles, infusers and pots that make loose leaf as easy as a tea bag.',
        intents: [
          {
            query: 'electric gooseneck kettle',
            label: `${interestLabel('tea')} · kettle`,
            why: 'Temperature control is the whole trick with green tea.',
            maxPrice: 150,
          },
          {
            query: 'glass teapot infuser',
            label: `${interestLabel('tea')} · pot`,
            why: 'Something they will leave on the counter, not in a cupboard.',
            maxPrice: 80,
          },
        ],
      },
      {
        heading: 'The leaves',
        body: 'Loose leaf, sampler sets and the odd honey pot.',
        intents: [
          {
            query: 'loose leaf tea sampler',
            label: `${interestLabel('tea')} · sampler`,
            why: 'A tasting flight is a better gift than one box of one thing.',
            maxPrice: 60,
          },
        ],
      },
      {
        heading: 'The pot and the cup',
        body: 'The vessel changes the tea as much as the leaf does.',
        intents: [
          {
            query: 'cast iron teapot',
            label: `${interestLabel('tea')} · pot`,
            why: 'Holds heat through a long second cup.',
            maxPrice: 80,
          },
          {
            query: 'glass teapot with warmer',
            label: `${interestLabel('tea')} · glass`,
            why: 'For someone who likes to watch it steep.',
            maxPrice: 45,
          },
          {
            query: 'double walled glass teacup',
            label: `${interestLabel('tea')} · cup`,
            why: 'Stays hot, never burns a hand.',
            maxPrice: 30,
          },
        ],
      },
      {
        heading: 'The ritual kit',
        body: 'Loose leaf, and the small tools that make it a habit rather than a project.',
        intents: [
          {
            query: 'english breakfast loose leaf tea',
            label: `${interestLabel('tea')} · sampler`,
            why: 'Twelve cups of deciding what they like.',
            maxPrice: 40,
          },
          {
            query: 'matcha whisk set',
            label: `${interestLabel('tea')} · matcha`,
            why: 'A whole different morning, for under fifty.',
            maxPrice: 45,
          },
          {
            query: 'gooseneck electric kettle',
            label: `${interestLabel('tea')} · kettle`,
            why: 'Temperature control is the upgrade nobody buys themselves.',
            maxPrice: 90,
          },
        ],
      },
    ],
    related: ['coffee-ritual', 'reading-nook'],
  },
  {
    slug: 'kitchen-that-cooks',
    title: 'The kitchen that cooks',
    deck: 'Tools that earn their drawer space.',
    editorial:
      'Most kitchen gadgets are given once and used twice. These are the opposite: the knife, the pan, the thing that makes a weeknight dinner faster. Buy fewer, better.',
    accent: 'rose',
    icon: 'cooking',
    tags: {
      recipients: ['partner', 'parent', 'friend', 'other'],
      ages: [...ADULT_AGES, 'teen'],
      interests: ['cooking'],
      pricePoints: ['budget', 'midrange', 'luxury'],
    },
    sections: [
      {
        heading: 'The workhorses',
        body: 'The pieces a cook replaces last, because they are the ones that last.',
        intents: [
          {
            query: 'chef knife',
            label: `${interestLabel('cooking')} · knife`,
            why: 'The single most-used object in most kitchens.',
          },
          {
            query: 'cast iron skillet',
            label: `${interestLabel('cooking')} · pan`,
            why: 'Cheap, indestructible, and better every year.',
            maxPrice: 80,
          },
        ],
      },
      {
        heading: 'Small helpers',
        body: 'Prep tools and the gadgets that actually get used.',
        intents: [
          {
            query: 'kitchen prep tools set',
            label: `${interestLabel('cooking')} · prep`,
            why: 'The unglamorous kit that makes cooking faster.',
            maxPrice: 60,
          },
          {
            query: 'instant read meat thermometer',
            label: `${interestLabel('cooking')} · thermometer`,
            why: 'Fixes the most common cooking failure for under $40.',
            maxPrice: 50,
          },
        ],
      },
      {
        heading: 'The sharp things',
        body: 'Knives and the edge under them. This is where a kitchen actually improves.',
        intents: [
          {
            query: 'chef knife 8 inch',
            label: `${interestLabel('cooking')} · kitchen · chef knife`,
            why: 'One good knife beats a block of mediocre ones.',
            maxPrice: 120,
          },
          {
            query: 'whetstone knife sharpener',
            label: `${interestLabel('cooking')} · kitchen · whetstone`,
            why: 'Turns a dull drawer into a working set.',
            maxPrice: 45,
          },
          {
            query: 'end grain cutting board',
            label: `${interestLabel('cooking')} · kitchen · board`,
            why: 'Kind to edges, and it looks like a kitchen.',
            maxPrice: 90,
          },
        ],
      },
      {
        heading: 'The pans that get used',
        body: 'The three vessels most dinners come out of.',
        intents: [
          {
            query: 'carbon steel skillet',
            label: `${interestLabel('cooking')} · kitchen · skillet`,
            why: 'The heirloom version of a nonstick pan.',
            maxPrice: 70,
          },
          {
            query: 'enameled dutch oven',
            label: `${interestLabel('cooking')} · kitchen · dutch oven`,
            why: 'Braises, bread, and one-pot everything.',
            maxPrice: 150,
          },
          {
            query: 'stainless steel saucepan',
            label: `${interestLabel('cooking')} · kitchen · saucepan`,
            why: 'The pan nobody photographs and everybody needs.',
            maxPrice: 70,
          },
        ],
      },
    ],
    related: ['bakes-bread', 'grill-season'],
  },
  {
    slug: 'bakes-bread',
    title: 'Someone who bakes',
    deck: 'Flour, butter, and the right pan.',
    editorial:
      'Bakers already own a whisk. What they want is the piece that unlocks a new bake: a proper tin, a scale that reads to the gram, a proofing basket. These scale from stocking-stuffer to main gift.',
    accent: 'amber',
    icon: 'baking',
    tags: {
      recipients: ['partner', 'parent', 'friend', 'child'],
      ages: [...ADULT_AGES, 'teen'],
      interests: ['baking'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Bread',
        body: 'For the sourdough phase everyone goes through.',
        intents: [
          {
            query: 'bread proofing basket',
            label: `${interestLabel('baking')} · proof`,
            why: 'The cheap upgrade that makes a loaf look professional.',
            maxPrice: 45,
          },
          {
            query: 'dutch oven bread baking',
            label: `${interestLabel('baking')} · bake`,
            why: 'The one vessel a home baker will use weekly.',
            maxPrice: 150,
          },
        ],
      },
      {
        heading: 'Cakes & cookies',
        body: 'Tins, mats and the small things that fix a soggy bottom.',
        intents: [
          {
            query: 'cake decorating kit',
            label: `${interestLabel('baking')} · decorate`,
            why: 'A skill in a box; good for someone starting out.',
            maxPrice: 55,
          },
          {
            query: 'kitchen scale baking',
            label: `${interestLabel('baking')} · scale`,
            why: 'Weighing is the difference between good and repeatable.',
            maxPrice: 40,
          },
        ],
      },
      {
        heading: 'Proof and shape',
        body: 'The step between flour and a loaf, and the tools that make it repeatable.',
        intents: [
          {
            query: 'banneton proofing basket',
            label: `${interestLabel('baking')} · bread · proofing`,
            why: 'The basket is the difference between flat and proud.',
            maxPrice: 35,
          },
          {
            query: 'bench scraper dough cutter',
            label: `${interestLabel('baking')} · bread · scraper`,
            why: 'Four dollars of tool, four years of use.',
            maxPrice: 20,
          },
          {
            query: 'bread lame scoring tool',
            label: `${interestLabel('baking')} · bread · lame`,
            why: 'For the ear on the loaf they keep trying to get.',
            maxPrice: 25,
          },
        ],
      },
      {
        heading: 'Weigh and bake',
        body: 'Bread is a numbers recipe, so the scale and the bakeware matter more than the recipe.',
        intents: [
          {
            query: 'digital kitchen scale',
            label: `${interestLabel('baking')} · bread · scale`,
            why: 'Grams, not cups. This is the whole trick.',
            maxPrice: 35,
          },
          {
            query: 'bread cloche baking stone',
            label: `${interestLabel('baking')} · bread · cloche`,
            why: 'Steam at home without a professional oven.',
            maxPrice: 90,
          },
          {
            query: 'serrated bread knife',
            label: `${interestLabel('baking')} · bread · knife`,
            why: 'A good loaf deserves better than a squash.',
            maxPrice: 60,
          },
        ],
      },
    ],
    related: ['kitchen-that-cooks'],
  },
  {
    slug: 'grill-season',
    title: 'Grill season',
    deck: 'Smoke, heat and the tools that survive both.',
    editorial:
      'Grill gifts split into two kinds: the ones that make the cook better, and the ones that make the evening easier. This guide keeps to both and avoids novelty aprons.',
    accent: 'rose',
    icon: 'grill',
    tags: {
      recipients: ['partner', 'parent', 'friend'],
      ages: ADULT_AGES,
      interests: ['grilling'],
      pricePoints: ['budget', 'midrange', 'luxury'],
    },
    sections: [
      {
        heading: 'The cooking',
        body: 'Thermometers, rubs and the tools that read the fire.',
        intents: [
          {
            query: 'wireless meat thermometer grill',
            label: `${interestLabel('grilling')} · probe`,
            why: 'Turns guesswork into a number.',
            maxPrice: 120,
          },
          {
            query: 'bbq rub gift set',
            label: `${interestLabel('grilling')} · rubs`,
            why: 'Consumable and immediately usable.',
            maxPrice: 45,
          },
        ],
      },
      {
        heading: 'The fire',
        body: 'Grills, chimney starters and the accessories around them.',
        intents: [
          {
            query: 'charcoal chimney starter',
            label: `${interestLabel('grilling')} · fire`,
            why: 'Faster, cleaner lighting with no lighter fluid.',
            maxPrice: 40,
          },
        ],
      },
      {
        heading: 'Heat and the tools',
        body: 'The three things that decide whether the grill is fun or a chore.',
        intents: [
          {
            query: 'instant read meat thermometer',
            label: `${interestLabel('grilling')} · grill · thermometer`,
            why: 'The single biggest upgrade to grilled meat.',
            maxPrice: 40,
          },
          {
            query: 'charcoal briquettes bag',
            label: `${interestLabel('grilling')} · grill · chimney`,
            why: 'Lights coals without lighter fluid.',
            maxPrice: 35,
          },
          {
            query: 'grill tongs stainless steel',
            label: `${interestLabel('grilling')} · grill · tongs`,
            why: 'Long enough to keep a wrist intact.',
            maxPrice: 30,
          },
        ],
      },
      {
        heading: 'The table around it',
        body: 'Rub, smoke, and the tray it lands on.',
        intents: [
          {
            query: 'dry rub spice blend',
            label: `${interestLabel('grilling')} · grill · rubs`,
            why: 'Lets them find their own house flavour.',
            maxPrice: 35,
          },
          {
            query: 'wood smoking chips',
            label: `${interestLabel('grilling')} · grill · smoke`,
            why: 'An afternoon of low and slow, cheaply.',
            maxPrice: 25,
          },
          {
            query: 'grill brush cleaning',
            label: `${interestLabel('grilling')} · grill · brush`,
            why: 'The gift that prevents the next bad burger.',
            maxPrice: 25,
          },
        ],
      },
    ],
    related: ['camp-out', 'kitchen-that-cooks'],
  },
  {
    slug: 'home-glow',
    title: 'Make the room feel finished',
    deck: 'Light, scent and texture — the cheapest way to change a room.',
    editorial:
      'Nobody gifts a sofa. They gift the lamp, the throw, the candle — the objects that make a space feel considered. Everything here is small enough to move, and good enough to keep.',
    accent: 'violet',
    icon: 'homeDecor',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: ADULT_AGES,
      interests: ['home_decor', 'candles_scents'],
      pricePoints: ['budget', 'midrange', 'luxury'],
    },
    sections: [
      {
        heading: 'Light',
        body: 'Lamps and lighting that do more than switch on.',
        intents: [
          {
            query: 'table lamp warm light',
            label: `${interestLabel('home_decor')} · lamp`,
            why: 'The single most effective change to a room at night.',
          },
          {
            query: 'led strip lights warm white',
            label: `${interestLabel('home_decor')} · accent`,
            why: 'Cheap, reversible, and hides behind furniture.',
            maxPrice: 45,
          },
        ],
      },
      {
        heading: 'Scent',
        body: 'Candles, diffusers and the things you notice on the way in.',
        intents: [
          {
            query: 'scented candle gift set',
            label: `${interestLabel('candles_scents')} · candles`,
            why: 'A safe gift only when the scent is good.',
            maxPrice: 60,
          },
          {
            query: 'reed diffuser',
            label: `${interestLabel('candles_scents')} · diffuser`,
            why: 'Runs for months without anyone lighting anything.',
            maxPrice: 50,
          },
        ],
      },
      {
        heading: 'Soft things',
        body: 'Throws and cushions, chosen for how they feel.',
        intents: [
          {
            query: 'chunky knit throw blanket',
            label: `${interestLabel('home_decor')} · throw`,
            why: 'The gift people actually use every evening.',
            maxPrice: 70,
          },
        ],
      },
      {
        heading: 'Layer the light',
        body: 'One overhead bulb is the reason a small room feels like a waiting room.',
        intents: [
          {
            query: 'arc floor lamp',
            label: `${interestLabel('home_decor')} · home · floor lamp`,
            why: 'A tall lamp does the work of a renovation.',
            maxPrice: 150,
          },
          {
            query: 'ceramic table lamp',
            label: `${interestLabel('home_decor')} · home · table lamp`,
            why: 'Warm, dimmable, and it anchors a corner.',
            maxPrice: 90,
          },
          {
            query: 'warm white led strip',
            label: `${interestLabel('home_decor')} · home · strip light`,
            why: 'Behind a shelf or a headboard, quietly excellent.',
            maxPrice: 35,
          },
        ],
      },
      {
        heading: 'Scent and softness',
        body: 'The parts of a room you feel before you notice.',
        intents: [
          {
            query: 'soy scented candle',
            label: `${interestLabel('home_decor')} · home · candle`,
            why: 'A small luxury with a low ceiling on price.',
            maxPrice: 45,
          },
          {
            query: 'wool throw blanket',
            label: `${interestLabel('home_decor')} · home · throw`,
            why: 'The most-used object in most living rooms.',
            maxPrice: 90,
          },
          {
            query: 'framed art print',
            label: `${interestLabel('home_decor')} · home · art`,
            why: 'For the wall that has been empty for a year.',
            maxPrice: 80,
          },
        ],
      },
    ],
    related: ['plant-parent', 'little-hands'],
  },
  {
    slug: 'plant-parent',
    title: 'Plant parent',
    deck: 'Things that keep the plants alive.',
    editorial:
      'Plant people have enough pots. They do not have enough good light, decent shears, or a watering can they do not mind leaving out. Aim there.',
    accent: 'emerald',
    icon: 'plants',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: ADULT_AGES,
      interests: ['gardening'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Keeping them alive',
        body: 'Watering, light and the tools that make it a habit.',
        intents: [
          {
            query: 'indoor plant grow light',
            label: `${interestLabel('gardening')} · light`,
            why: 'Winter is what kills houseplants; this fixes winter.',
            maxPrice: 70,
          },
          {
            query: 'indoor watering can',
            label: `${interestLabel('gardening')} · water`,
            why: 'A long spout is the difference between watering and drowning.',
            maxPrice: 40,
          },
        ],
      },
      {
        heading: 'Growing more',
        body: 'Propagation and the messy bits.',
        intents: [
          {
            query: 'plant propagation station',
            label: `${interestLabel('gardening')} · propagate`,
            why: 'Satisfying to use and to look at.',
            maxPrice: 45,
          },
          {
            query: 'bonsai pruning shears',
            label: `${interestLabel('gardening')} · shears`,
            why: 'Precision tools are the ones people keep for decades.',
            maxPrice: 55,
          },
        ],
      },
      {
        heading: 'Pots and places',
        body: 'Houseplants die in the wrong pot more often than from neglect.',
        intents: [
          {
            query: 'ceramic plant pot with drainage',
            label: `${interestLabel('gardening')} · plants · pot`,
            why: 'Drainage is the difference between alive and root rot.',
            maxPrice: 40,
          },
          {
            query: 'modern plant stand',
            label: `${interestLabel('gardening')} · plants · stand`,
            why: 'Raises a plant into the light it needs.',
            maxPrice: 70,
          },
          {
            query: 'self watering planter',
            label: `${interestLabel('gardening')} · plants · self watering`,
            why: 'For the person who travels.',
            maxPrice: 45,
          },
        ],
      },
      {
        heading: 'The care kit',
        body: 'Watering, trimming, and light the room may not have.',
        intents: [
          {
            query: 'glass plant mister',
            label: `${interestLabel('gardening')} · plants · mister`,
            why: 'Ferns and calatheas stop crispening.',
            maxPrice: 25,
          },
          {
            query: 'houseplant pruning shears',
            label: `${interestLabel('gardening')} · plants · shears`,
            why: 'A herbivore of a plant becomes a full one.',
            maxPrice: 25,
          },
          {
            query: 'clip on grow light',
            label: `${interestLabel('gardening')} · plants · grow light`,
            why: 'Turns a north window into a usable spot.',
            maxPrice: 60,
          },
        ],
      },
    ],
    related: ['home-glow'],
  },
  {
    slug: 'desk-with-intent',
    title: 'Desk with intent',
    deck: 'For someone who spends the day at a keyboard.',
    editorial:
      'The desk is where a lot of people live. The upgrades that matter are the ones used for hours: the stand, the cable mess, the thing that stops their wrists hurting. Skip the novelty pen holder.',
    accent: 'blue',
    icon: 'desk',
    tags: {
      recipients: ['partner', 'friend', 'other'],
      ages: ['teen', 'young_adult', 'adult', 'mature_adult'],
      interests: ['organization', 'tech_gadgets'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Posture & strain',
        body: 'The unglamorous gifts that get used every working day.',
        intents: [
          {
            query: 'laptop stand aluminum',
            label: `${interestLabel('organization')} · stand`,
            why: 'Fixes the neck; costs less than a decent lunch.',
            maxPrice: 60,
          },
          {
            query: 'split ergonomic keyboard',
            label: `${interestLabel('tech_gadgets')} · keyboard`,
            why: 'The upgrade keyboard people do not buy for themselves.',
            maxPrice: 150,
          },
        ],
      },
      {
        heading: 'Control the mess',
        body: 'Cable, storage and the small order restorations.',
        intents: [
          {
            query: 'desk cable management kit',
            label: `${interestLabel('organization')} · cables`,
            why: 'Undramatic, transformative.',
            maxPrice: 35,
          },
          {
            query: 'desk organizer drawer',
            label: `${interestLabel('organization')} · storage`,
            why: 'Everything has a place, which is the whole gift.',
            maxPrice: 45,
          },
        ],
      },
      {
        heading: 'The surface',
        body: 'The desk is a tool. These are the parts that stop fighting back.',
        intents: [
          {
            query: 'leather desk mat',
            label: `${interestLabel('organization')} · desk · mat`,
            why: 'Makes a cheap desk feel considered.',
            maxPrice: 70,
          },
          {
            query: 'monitor stand riser',
            label: `${interestLabel('organization')} · desk · riser`,
            why: 'Eye level, and a drawer for the clutter underneath.',
            maxPrice: 80,
          },
          {
            query: 'cable management tray',
            label: `${interestLabel('organization')} · desk · cables`,
            why: 'The unglamorous gift they will never buy.',
            maxPrice: 35,
          },
        ],
      },
      {
        heading: 'Light and posture',
        body: 'Where the hours actually go wrong.',
        intents: [
          {
            query: 'architect desk lamp',
            label: `${interestLabel('organization')} · desk · lamp`,
            why: 'Aimable light beats a bright room.',
            maxPrice: 90,
          },
          {
            query: 'ergonomic footrest',
            label: `${interestLabel('organization')} · desk · footrest`,
            why: 'Small object, real effect on a long day.',
            maxPrice: 45,
          },
          {
            query: 'lumbar support cushion',
            label: `${interestLabel('organization')} · desk · lumbar`,
            why: 'For the chair that came with the apartment.',
            maxPrice: 50,
          },
        ],
      },
    ],
    related: ['gaming-night', 'first-apartment'],
  },
  {
    slug: 'sound-and-vinyl',
    title: 'Sound & vinyl',
    deck: 'For ears that notice the difference.',
    editorial:
      'Audio gifts are easy to get wrong because the cheap version is indistinguishable from the good one to a non-listener. These picks assume the recipient actually listens: headphones, a turntable, the stand that keeps records playable.',
    accent: 'slate',
    icon: 'audio',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: ['teen', 'young_adult', 'adult', 'mature_adult'],
      interests: ['audio', 'music'],
      pricePoints: ['budget', 'midrange', 'luxury'],
    },
    sections: [
      {
        heading: 'Listening',
        body: 'Headphones and speakers chosen for how they sound, not how they look.',
        intents: [
          {
            query: 'noise cancelling headphones',
            label: `${interestLabel('audio')} · headphones`,
            why: 'The gift that makes a commute better every day.',
          },
          {
            query: 'bookshelf bluetooth speakers',
            label: `${interestLabel('audio')} · speakers`,
            why: 'A shared gift — the whole room benefits.',
          },
        ],
      },
      {
        heading: 'Records',
        body: 'The player and the bits around it.',
        intents: [
          {
            query: 'bluetooth turntable',
            label: `${interestLabel('music')} · turntable`,
            why: 'Entry point to the hobby without a full hi-fi setup.',
          },
          {
            query: 'vinyl record storage stand',
            label: `${interestLabel('music')} · storage`,
            why: 'Records you cannot reach are records you do not play.',
            maxPrice: 80,
          },
        ],
      },
      {
        heading: 'The deck and the speakers',
        body: 'The two boxes that decide whether records sound better than streaming.',
        intents: [
          {
            query: 'belt drive turntable',
            label: `${interestLabel('audio')} · vinyl · turntable`,
            why: 'The entry point that does not embarrass the format.',
            maxPrice: 200,
          },
          {
            query: 'powered bookshelf speakers',
            label: `${interestLabel('audio')} · vinyl · speakers`,
            why: 'No amplifier, no second purchase.',
            maxPrice: 180,
          },
          {
            query: 'vinyl cleaning kit',
            label: `${interestLabel('audio')} · vinyl · clean`,
            why: 'Pops and crackles are usually dirt.',
            maxPrice: 40,
          },
        ],
      },
      {
        heading: 'Living with records',
        body: 'Storage, and a way to listen somewhere other than the sofa.',
        intents: [
          {
            query: 'record storage crate',
            label: `${interestLabel('audio')} · vinyl · storage`,
            why: 'The stack on the floor becomes a collection.',
            maxPrice: 60,
          },
          {
            query: 'portable bluetooth speaker',
            label: `${interestLabel('audio')} · sound · portable`,
            why: 'The record habit follows them to the kitchen.',
            maxPrice: 100,
          },
        ],
      },
    ],
    related: ['gaming-night', 'reading-nook'],
  },
  {
    slug: 'gaming-night',
    title: 'Gaming night',
    deck: 'The kit around the console.',
    editorial:
      'The console is already bought. What is missing is everything around it: a controller that fits their hands, a headset that does not hurt after an hour, a way to sit properly.',
    accent: 'blue',
    icon: 'gaming',
    tags: {
      recipients: ['partner', 'friend', 'child', 'parent'],
      ages: ['child', 'tween', 'teen', 'young_adult', 'adult'],
      interests: ['gaming'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Play better',
        body: 'Controllers and headsets — the parts that touch the person.',
        intents: [
          {
            query: 'wireless gaming controller',
            label: `${interestLabel('gaming')} · controller`,
            why: 'A second controller is the gift that includes you.',
            maxPrice: 90,
          },
          {
            query: 'gaming headset microphone',
            label: `${interestLabel('gaming')} · headset`,
            why: 'Comfort matters more than drivers here.',
            maxPrice: 100,
          },
        ],
      },
      {
        heading: 'Play longer',
        body: 'Seating, charging, and the small quality-of-life kit.',
        intents: [
          {
            query: 'gaming chair ergonomic',
            label: `${interestLabel('gaming')} · seat`,
            why: 'For someone who plays for four hours at a time.',
          },
          {
            query: 'controller charging dock',
            label: `${interestLabel('gaming')} · charging`,
            why: 'Small, cheap, used constantly.',
            maxPrice: 40,
          },
        ],
      },
      {
        heading: 'The console shelf',
        body: 'Sometimes the missing piece is the platform itself — or a second one for another room.',
        intents: [
          {
            query: 'playstation 5 console',
            label: `${interestLabel('gaming')} · PS5`,
            why: 'The shelf-standard big gift, disc version for hand-me-down discs.',
            maxPrice: 600,
          },
          {
            query: 'xbox series x console',
            label: `${interestLabel('gaming')} · Xbox`,
            why: 'The other half of a two-console household.',
            maxPrice: 600,
          },
          {
            query: 'nintendo switch console',
            label: `${interestLabel('gaming')} · Switch`,
            why: 'The one that travels and still plays on a TV.',
            maxPrice: 350,
          },
        ],
      },
      {
        heading: 'Games to play tonight',
        body: 'The console without a game under the tree is furniture.',
        intents: [
          {
            query: 'ps5 games new release',
            label: `${interestLabel('gaming')} · PS5 games`,
            why: 'Something to unwrap at the same time as the console.',
            maxPrice: 80,
          },
          {
            query: 'xbox games new release',
            label: `${interestLabel('gaming')} · Xbox games`,
            why: 'Digital credit travels, discs get handed around.',
            maxPrice: 80,
          },
          {
            query: 'nintendo switch games',
            label: `${interestLabel('gaming')} · Switch games`,
            why: 'Family multiplayer is where the console earns its place.',
            maxPrice: 60,
          },
        ],
      },
      {
        heading: 'Retro and the old cabinet',
        body: 'The games they mention from childhood are usually available again.',
        intents: [
          {
            query: 'mini retro console',
            label: `${interestLabel('gaming')} · retro console`,
            why: 'Forty games, one HDMI cable.',
            maxPrice: 120,
          },
          {
            query: 'retro game controller usb',
            label: `${interestLabel('gaming')} · retro pad`,
            why: 'The right controller for the old games.',
            maxPrice: 40,
          },
        ],
      },
    ],
    related: ['desk-with-intent', 'tabletop-night'],
  },
  {
    slug: 'instant-camera',
    title: 'Instant camera, instant prints',
    deck: 'For the person who photographs the room they are in.',
    editorial:
      'An instant camera is a gift with a learning curve and a running cost, so it suits someone who already takes photos. Pair it with film and something to put the prints on.',
    accent: 'amber',
    icon: 'camera',
    tags: {
      recipients: ['partner', 'friend', 'child', 'parent'],
      ages: ['child', 'tween', 'teen', 'young_adult', 'adult'],
      interests: ['photography'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'The camera',
        body: 'Instant and point-and-shoot, chosen for how often they get carried.',
        intents: [
          {
            query: 'instant camera film',
            label: `${interestLabel('photography')} · instant`,
            why: 'The print is the point: something to give away.',
            maxPrice: 130,
          },
        ],
      },
      {
        heading: 'The prints',
        body: 'Film, albums and the display problem.',
        intents: [
          {
            query: 'instant film pack',
            label: `${interestLabel('photography')} · film`,
            why: 'Never gift the camera without film.',
            maxPrice: 40,
          },
          {
            query: 'photo album instax',
            label: `${interestLabel('photography')} · album`,
            why: 'Turns a pile of prints into something kept.',
            maxPrice: 30,
          },
        ],
      },
      {
        heading: 'Film and the prints',
        body: 'The camera is a one-time purchase; the hobby is the film.',
        intents: [
          {
            query: 'instax mini film pack',
            label: `${interestLabel('photography')} · camera · film`,
            why: 'The refill that makes the gift usable twice.',
            maxPrice: 30,
          },
          {
            query: 'linen photo album',
            label: `${interestLabel('photography')} · camera · album`,
            why: 'Prints end up in a drawer without somewhere to go.',
            maxPrice: 45,
          },
          {
            query: 'picture frame set',
            label: `${interestLabel('photography')} · camera · frames`,
            why: 'Three frames for the three best shots.',
            maxPrice: 40,
          },
        ],
      },
      {
        heading: 'Carry it properly',
        body: 'A camera that stays at home is a camera they will not use.',
        intents: [
          {
            query: 'leather camera strap',
            label: `${interestLabel('photography')} · camera · strap`,
            why: 'Makes a plastic camera feel like an object.',
            maxPrice: 40,
          },
          {
            query: 'compact camera bag',
            label: `${interestLabel('photography')} · camera · bag`,
            why: 'Small enough to actually leave the house in.',
            maxPrice: 60,
          },
        ],
      },
    ],
    related: ['little-hands'],
  },
  {
    slug: 'smart-home-starter',
    title: 'Smart home, no hub required',
    deck: 'The first three devices worth owning.',
    editorial:
      'Smart home gifts fail when they need an account, a hub and an afternoon. These work out of the box, and each one solves a problem you can point at.',
    accent: 'blue',
    icon: 'smartHome',
    tags: {
      recipients: ['partner', 'friend', 'parent'],
      ages: ADULT_AGES,
      interests: ['smart_home', 'tech_gadgets'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Start here',
        body: 'Plugs, bulbs and sensors that need nothing else.',
        intents: [
          {
            query: 'smart plug wifi',
            label: `${interestLabel('smart_home')} · plug`,
            why: 'The cheapest way to make an appliance smart.',
            maxPrice: 35,
          },
          {
            query: 'smart bulb color',
            label: `${interestLabel('smart_home')} · bulb`,
            why: 'Instantly visible, so it feels like a real gift.',
            maxPrice: 50,
          },
        ],
      },
      {
        heading: 'The next step',
        body: 'Cameras, sensors and a display that ties it together.',
        intents: [
          {
            query: 'video doorbell camera',
            label: `${interestLabel('smart_home')} · doorbell`,
            why: 'Useful to a household, not just a hobbyist.',
          },
          {
            query: 'smart speaker display',
            label: `${interestLabel('smart_home')} · display`,
            why: 'The piece that makes the rest feel like a system.',
          },
        ],
      },
      {
        heading: 'Voice and light',
        body: 'The first three devices that make a room respond.',
        intents: [
          {
            query: 'smart speaker',
            label: `${interestLabel('smart_home')} · smart home · speaker`,
            why: 'The hub most households already understand.',
            maxPrice: 100,
          },
          {
            query: 'smart bulb colour',
            label: `${interestLabel('smart_home')} · smart home · bulb`,
            why: 'Rental-friendly, renter-reversible.',
            maxPrice: 45,
          },
          {
            query: 'smart plug',
            label: `${interestLabel('smart_home')} · smart home · plug`,
            why: 'Old lamp, new trick. Four for the price of dinner.',
            maxPrice: 30,
          },
        ],
      },
      {
        heading: 'Sensors and scenes',
        body: 'Once the lights answer, the next step is the boring safety stuff.',
        intents: [
          {
            query: 'smart thermostat',
            label: `${interestLabel('smart_home')} · smart home · thermostat`,
            why: 'The one that pays itself back.',
            maxPrice: 180,
          },
          {
            query: 'video doorbell',
            label: `${interestLabel('smart_home')} · smart home · doorbell`,
            why: 'For the apartment where packages vanish.',
            maxPrice: 150,
          },
          {
            query: 'smart lock keypad',
            label: `${interestLabel('smart_home')} · smart home · lock`,
            why: 'No more keys under the mat.',
            maxPrice: 180,
          },
        ],
      },
    ],
    related: ['desk-with-intent'],
  },
  {
    slug: 'skincare-edit',
    title: 'The skincare edit',
    deck: 'Fewer, better, actually used.',
    editorial:
      'Skincare is the most returned gift category for a reason: routines are personal and skin is reactive. These are the safe upgrades — tools, refills and the one product almost everyone can use.',
    accent: 'rose',
    icon: 'beauty',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: ['teen', 'young_adult', 'adult', 'mature_adult', 'senior'],
      interests: ['beauty_skincare'],
      pricePoints: ['budget', 'midrange', 'luxury'],
    },
    sections: [
      {
        heading: 'Tools, not routines',
        body: 'Hardware is a safer gift than a serum.',
        intents: [
          {
            query: 'facial cleansing brush',
            label: `${interestLabel('beauty_skincare')} · tool`,
            why: 'Works with whatever routine they already have.',
            maxPrice: 80,
          },
          {
            query: 'silk pillowcase',
            label: `${interestLabel('beauty_skincare')} · sleep`,
            why: 'The quiet, high-use gift in this category.',
            maxPrice: 60,
          },
        ],
      },
      {
        heading: 'The treat',
        body: 'Fragrance and the gift-set version of a favourite.',
        intents: [
          {
            query: 'perfume sampler set',
            label: `${interestLabel('beauty_skincare')} · fragrance`,
            why: 'Sampling solves the “wrong scent” problem.',
            maxPrice: 90,
          },
        ],
      },
      {
        heading: 'The routine itself',
        body: 'The three steps that do most of the work, in the order they go on.',
        intents: [
          {
            query: 'vitamin c serum',
            label: `${interestLabel('beauty_skincare')} · skincare · serum`,
            why: 'Brightness, and shelf space already reserved.',
            maxPrice: 60,
          },
          {
            query: 'fragrance free moisturizer',
            label: `${interestLabel('beauty_skincare')} · skincare · moisturizer`,
            why: 'Safe on the skin nobody has seen the chart for.',
            maxPrice: 40,
          },
          {
            query: 'mineral face sunscreen',
            label: `${interestLabel('beauty_skincare')} · skincare · SPF`,
            why: 'The step most routines skip.',
            maxPrice: 35,
          },
        ],
      },
      {
        heading: 'The tools around it',
        body: 'Habits stick when the surrounding objects are pleasant.',
        intents: [
          {
            query: 'silk hair wrap',
            label: `${interestLabel('beauty_skincare')} · skincare · pillowcase`,
            why: 'A quiet, obvious upgrade for hair and skin.',
            maxPrice: 60,
          },
          {
            query: 'gua sha stone',
            label: `${interestLabel('beauty_skincare')} · skincare · gua sha`,
            why: 'Cheap, tactile, and used every night.',
            maxPrice: 25,
          },
          {
            query: 'jade face roller',
            label: `${interestLabel('beauty_skincare')} · skincare · roller`,
            why: 'The one tool that survives the novelty phase.',
            maxPrice: 25,
          },
        ],
      },
    ],
    related: ['small-shiny-things', 'home-glow'],
  },
  {
    slug: 'everyday-carry',
    title: 'Everyday carry',
    deck: 'The bag, the wallet, the thing in the pocket.',
    editorial:
      'Good everyday objects are used a thousand times and noticed once. These are the ones that hold up: leather that ages well, a bag with the right pocket, a wallet that is not a brick.',
    accent: 'slate',
    icon: 'bag',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: ['teen', 'young_adult', 'adult', 'mature_adult'],
      interests: ['fashion_accessories'],
      pricePoints: ['budget', 'midrange', 'luxury'],
    },
    sections: [
      {
        heading: 'Carry',
        body: 'Bags and wallets, chosen for daily use.',
        intents: [
          {
            query: 'leather card wallet',
            label: `${interestLabel('fashion_accessories')} · wallet`,
            why: 'The gift that replaces something worn out.',
            maxPrice: 80,
          },
          {
            query: 'crossbody bag leather',
            label: `${interestLabel('fashion_accessories')} · bag`,
            why: 'Sized for a phone, keys and nothing else.',
          },
        ],
      },
      {
        heading: 'Wear',
        body: 'Scarves, gloves and the seasonal layer.',
        intents: [
          {
            query: 'cashmere scarf',
            label: `${interestLabel('fashion_accessories')} · scarf`,
            why: 'Feels expensive, gets worn all winter.',
          },
          {
            query: 'sunglasses polarized',
            label: `${interestLabel('fashion_accessories')} · sunglasses`,
            why: 'A safe shape beats a fashionable one.',
            maxPrice: 120,
          },
        ],
      },
      {
        heading: 'The bag',
        body: 'The object that carries everything else, and the one most complained about.',
        intents: [
          {
            query: 'leather backpack',
            label: `${interestLabel('fashion_accessories')} · carry · backpack`,
            why: 'A day bag that survives the commute.',
            maxPrice: 180,
          },
          {
            query: 'waxed canvas tote',
            label: `${interestLabel('fashion_accessories')} · carry · tote`,
            why: 'For someone who carries their life to work.',
            maxPrice: 90,
          },
          {
            query: 'crossbody sling bag',
            label: `${interestLabel('fashion_accessories')} · carry · sling`,
            why: 'The weekend answer to a full backpack.',
            maxPrice: 70,
          },
        ],
      },
      {
        heading: 'The pocket',
        body: 'The three things that leave the house every day.',
        intents: [
          {
            query: 'slim leather wallet',
            label: `${interestLabel('fashion_accessories')} · carry · wallet`,
            why: 'Thin is the whole feature.',
            maxPrice: 60,
          },
          {
            query: 'key organizer',
            label: `${interestLabel('fashion_accessories')} · carry · keys`,
            why: 'Ends the jangle and the scratched screen.',
            maxPrice: 35,
          },
          {
            query: 'classic sunglasses',
            label: `${interestLabel('fashion_accessories')} · carry · sunglasses`,
            why: 'A shape nobody argues with.',
            maxPrice: 90,
          },
        ],
      },
    ],
    related: ['wrist-check', 'small-shiny-things'],
  },
  {
    slug: 'small-shiny-things',
    title: 'Small shiny things',
    deck: 'Jewelry for people who do not wear much of it.',
    editorial:
      'The best jewelry gift is the piece they never take off. That means simple shapes, real materials, and a size you are sure about — a ring is a guess; a chain is not.',
    accent: 'violet',
    icon: 'jewelry',
    tags: {
      recipients: ['partner', 'parent', 'friend'],
      ages: ADULT_AGES,
      interests: ['jewelry'],
      pricePoints: ['midrange', 'luxury'],
    },
    sections: [
      {
        heading: 'Wear every day',
        body: 'Chains, studs and the pieces that survive showers.',
        intents: [
          {
            query: 'gold chain necklace',
            label: `${interestLabel('jewelry')} · necklace`,
            why: 'No sizing, no guesswork, worn constantly.',
          },
          {
            query: 'sterling silver stud earrings',
            label: `${interestLabel('jewelry')} · earrings`,
            why: 'Small enough to be safe, good enough to keep.',
            maxPrice: 120,
          },
        ],
      },
      {
        heading: 'The occasion piece',
        body: 'For a milestone, not a Tuesday.',
        intents: [
          {
            query: 'diamond pendant necklace',
            label: `${interestLabel('jewelry')} · pendant`,
            why: 'The classic anniversary answer, sized by budget not by trend.',
          },
          {
            query: 'jewelry box travel',
            label: `${interestLabel('jewelry')} · storage`,
            why: 'The accessory to the gift that stops things tangling.',
            maxPrice: 60,
          },
        ],
      },
      {
        heading: 'The everyday pieces',
        body: 'The jewellery they never take off, which is a different purchase from occasion jewellery.',
        intents: [
          {
            query: 'gold hoop earrings',
            label: `${interestLabel('jewelry')} · jewellery · hoops`,
            why: 'The pair that goes with everything.',
            maxPrice: 90,
          },
          {
            query: 'layering necklace set',
            label: `${interestLabel('jewelry')} · jewellery · layers`,
            why: 'Three lengths, sold together, worn together.',
            maxPrice: 80,
          },
          {
            query: 'signet ring',
            label: `${interestLabel('jewelry')} · jewellery · signet`,
            why: 'Quietly personal, and it suits everyone.',
            maxPrice: 100,
          },
        ],
      },
      {
        heading: 'The keepsake',
        body: 'The pieces people keep for decades, and the box they arrive in.',
        intents: [
          {
            query: 'locket necklace',
            label: `${interestLabel('jewelry')} · jewellery · locket`,
            why: 'Made to hold a photograph.',
            maxPrice: 120,
          },
          {
            query: 'birthstone ring',
            label: `${interestLabel('jewelry')} · jewellery · birthstone`,
            why: 'The safest personal standard.',
            maxPrice: 100,
          },
          {
            query: 'jewellery travel case',
            label: `${interestLabel('jewelry')} · jewellery · case`,
            why: 'So the good pieces survive the trip.',
            maxPrice: 40,
          },
        ],
      },
    ],
    related: ['wrist-check', 'everyday-carry'],
  },
  {
    slug: 'wrist-check',
    title: 'On the wrist',
    deck: 'Watches, straps and the case that holds them.',
    editorial:
      'A watch is a scale question: the same design reads completely differently at 36mm and 44mm. These picks stay in safe sizes and lean on straps, which are cheap to change and easy to gift.',
    accent: 'slate',
    icon: 'watch',
    tags: {
      recipients: ['partner', 'parent', 'friend', 'other'],
      ages: ['young_adult', 'adult', 'mature_adult', 'senior'],
      interests: ['watches'],
      pricePoints: ['budget', 'midrange', 'luxury'],
    },
    sections: [
      {
        heading: 'The watch',
        body: 'Automatic and quartz, sized conservatively.',
        intents: [
          {
            query: 'automatic watch 38mm',
            label: `${interestLabel('watches')} · automatic`,
            why: 'A size that suits almost every wrist.',
          },
          {
            query: 'field watch canvas strap',
            label: `${interestLabel('watches')} · field`,
            why: 'Understated, and reads well with everything.',
            maxPrice: 150,
          },
        ],
      },
      {
        heading: 'The kit',
        body: 'Straps, cases and the tools that make it a hobby.',
        intents: [
          {
            query: 'leather watch strap',
            label: `${interestLabel('watches')} · strap`,
            why: 'A new look for a watch they already love.',
            maxPrice: 60,
          },
          {
            query: 'watch box storage',
            label: `${interestLabel('watches')} · storage`,
            why: 'For the person whose collection is quietly growing.',
            maxPrice: 80,
          },
        ],
      },
      {
        heading: 'Straps and spares',
        body: 'The cheapest way for a watch person to change a watch.',
        intents: [
          {
            query: 'suede watch strap',
            label: `${interestLabel('watches')} · watch · leather strap`,
            why: 'A dress watch and a weekday watch, one head.',
            maxPrice: 45,
          },
          {
            query: 'nato watch strap',
            label: `${interestLabel('watches')} · watch · nato strap`,
            why: 'Colour, comfort, and no spring bar tools.',
            maxPrice: 25,
          },
          {
            query: 'watch case travel',
            label: `${interestLabel('watches')} · watch · travel case`,
            why: 'For the collection that leaves the drawer.',
            maxPrice: 45,
          },
        ],
      },
      {
        heading: 'Keeping it running',
        body: 'Winders, tools, and the maintenance nobody thinks to give.',
        intents: [
          {
            query: 'watch winder',
            label: `${interestLabel('watches')} · watch · winder`,
            why: 'Sorts out an automatic that stops on the weekend.',
            maxPrice: 150,
          },
          {
            query: 'watch cleaning kit',
            label: `${interestLabel('watches')} · watch · clean`,
            why: 'Keeps the bracelet from smelling like a gym.',
            maxPrice: 25,
          },
        ],
      },
    ],
    related: ['small-shiny-things', 'everyday-carry'],
  },
  {
    slug: 'camp-out',
    title: 'Camp out',
    deck: 'For people who sleep outside on purpose.',
    editorial:
      'Camping gear is a system, and most people already own the tent. The good gifts are the comfort upgrades: light that does not blind, a chair worth sitting in, coffee that works without power.',
    accent: 'emerald',
    icon: 'camping',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: ['teen', 'young_adult', 'adult', 'mature_adult'],
      interests: ['camping'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Comfort',
        body: 'Chairs, pads and the things that decide whether they sleep.',
        intents: [
          {
            query: 'camping chair lightweight',
            label: `${interestLabel('camping')} · chair`,
            why: 'The item people most often wish they had brought.',
            maxPrice: 80,
          },
          {
            query: 'sleeping pad insulated',
            label: `${interestLabel('camping')} · pad`,
            why: 'Warmth from below is what cold campers get wrong.',
          },
        ],
      },
      {
        heading: 'The campfire',
        body: 'Light, fire and coffee that works off-grid.',
        intents: [
          {
            query: 'camping lantern rechargeable',
            label: `${interestLabel('camping')} · lantern`,
            why: 'Rechargeable now beats propane for most trips.',
            maxPrice: 50,
          },
          {
            query: 'camp coffee percolator',
            label: `${interestLabel('camping')} · coffee`,
            why: 'A ritual that works without a power outlet.',
            maxPrice: 45,
          },
        ],
      },
      {
        heading: 'Sleep and shelter',
        body: 'The two things that decide whether camping is a hobby or a punishment.',
        intents: [
          {
            query: 'camping tent 2 person',
            label: `${interestLabel('camping')} · camp · tent`,
            why: 'The first thing anyone borrows.',
            maxPrice: 180,
          },
          {
            query: 'sleeping bag 20 degree',
            label: `${interestLabel('camping')} · camp · bag`,
            why: 'Cold is the reason people stop camping.',
            maxPrice: 150,
          },
          {
            query: 'inflatable sleeping pad',
            label: `${interestLabel('camping')} · camp · pad`,
            why: 'A bed on the ground, almost.',
            maxPrice: 110,
          },
        ],
      },
      {
        heading: 'The camp kitchen',
        body: 'Cooking outside is mostly about fire and one reliable light.',
        intents: [
          {
            query: 'camping stove',
            label: `${interestLabel('camping')} · camp · stove`,
            why: 'Coffee and dinner without a fire.',
            maxPrice: 80,
          },
          {
            query: 'camp cookware set',
            label: `${interestLabel('camping')} · camp · cookware`,
            why: 'Nests into one bag, cooks for two.',
            maxPrice: 60,
          },
          {
            query: 'rechargeable lantern',
            label: `${interestLabel('camping')} · camp · lantern`,
            why: 'One charge, a whole weekend.',
            maxPrice: 45,
          },
        ],
      },
    ],
    related: ['trail-ready', 'grill-season'],
  },
  {
    slug: 'trail-ready',
    title: 'Trail ready',
    deck: 'Day hikes, not expeditions.',
    editorial:
      'Most hikers are day hikers, and day hiking needs very little: a pack that fits, water they will actually carry, and a way to navigate when the signal drops. Everything here is light.',
    accent: 'emerald',
    icon: 'hiking',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: ['teen', 'young_adult', 'adult', 'mature_adult', 'senior'],
      interests: ['hiking'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Carry',
        body: 'Packs and the water problem.',
        intents: [
          {
            query: 'hiking daypack 20l',
            label: `${interestLabel('hiking')} · pack`,
            why: 'Big enough for a day, small enough to wear.',
            maxPrice: 90,
          },
          {
            query: 'insulated water bottle hiking',
            label: `${interestLabel('hiking')} · bottle`,
            why: 'Hydration people skip, then regret.',
            maxPrice: 40,
          },
        ],
      },
      {
        heading: 'On the trail',
        body: 'Poles, lights and the safety kit.',
        intents: [
          {
            query: 'trekking poles lightweight',
            label: `${interestLabel('hiking')} · poles`,
            why: 'Knees age; poles help before they hurt.',
            maxPrice: 70,
          },
          {
            query: 'headlamp rechargeable hiking',
            label: `${interestLabel('hiking')} · light`,
            why: 'The most common stranded-at-dusk mistake.',
            maxPrice: 45,
          },
        ],
      },
      {
        heading: 'Carry and water',
        body: 'The pack and the hydration that make a long day possible.',
        intents: [
          {
            query: 'hiking backpack 30l',
            label: `${interestLabel('hiking')} · hike · pack`,
            why: 'Big enough for a day, small enough not to end it.',
            maxPrice: 130,
          },
          {
            query: 'water filter hiking',
            label: `${interestLabel('hiking')} · hike · filter`,
            why: 'Refill anywhere instead of carrying it.',
            maxPrice: 50,
          },
          {
            query: 'hydration bladder',
            label: `${interestLabel('hiking')} · hike · bladder`,
            why: 'Sips while moving, which is the whole point.',
            maxPrice: 45,
          },
        ],
      },
      {
        heading: 'Feet and light',
        body: 'The two places a hike goes wrong: the soles and the sunset.',
        intents: [
          {
            query: 'waterproof hiking boots',
            label: `${interestLabel('hiking')} · hike · boots`,
            why: 'The single most important thing in the pack.',
            maxPrice: 180,
          },
          {
            query: 'rechargeable headlamp',
            label: `${interestLabel('hiking')} · hike · headlamp`,
            why: 'The reason a late descent is not a rescue.',
            maxPrice: 40,
          },
          {
            query: 'trekking poles',
            label: `${interestLabel('hiking')} · hike · poles`,
            why: 'Knees are the most common casualty.',
            maxPrice: 70,
          },
        ],
      },
    ],
    related: ['camp-out', 'fitness-corner'],
  },
  {
    slug: 'ride-more',
    title: 'Ride more',
    deck: 'Bike gifts that get used on the first ride.',
    editorial:
      'Cyclists buy themselves the expensive parts. They put off the boring ones — lights, a decent lock, a floor pump that reaches the right pressure. That is where a gift lands.',
    accent: 'blue',
    icon: 'cycling',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: ['teen', 'young_adult', 'adult', 'mature_adult'],
      interests: ['cycling'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Safety',
        body: 'Lights and locks — the things they keep postponing.',
        intents: [
          {
            query: 'bike light set usb rechargeable',
            label: `${interestLabel('cycling')} · lights`,
            why: 'Cheap, and the difference between seen and not.',
            maxPrice: 45,
          },
          {
            query: 'bike u lock',
            label: `${interestLabel('cycling')} · lock`,
            why: 'Nobody enjoys buying one; everybody needs one.',
            maxPrice: 90,
          },
        ],
      },
      {
        heading: 'Maintenance',
        body: 'Pumps, tools and the home workshop.',
        intents: [
          {
            query: 'bike floor pump gauge',
            label: `${interestLabel('cycling')} · pump`,
            why: 'The tool that makes every ride better.',
            maxPrice: 60,
          },
          {
            query: 'bike repair tool kit',
            label: `${interestLabel('cycling')} · tools`,
            why: 'For the rider who wants to stop paying for tune-ups.',
            maxPrice: 55,
          },
        ],
      },
      {
        heading: 'The bike kit',
        body: 'The three things that make the bike safe to ride, and the one that keeps it there.',
        intents: [
          {
            query: 'bike helmet',
            label: `${interestLabel('cycling')} · helmet`,
            why: 'Bought once, used every ride.',
            maxPrice: 90,
          },
          {
            query: 'bike light set',
            label: `${interestLabel('cycling')} · lights`,
            why: 'Legal at night, and actually seen.',
            maxPrice: 45,
          },
          {
            query: 'kryptonite u lock',
            label: `${interestLabel('cycling')} · lock`,
            why: 'The difference between a bike and a bus pass.',
            maxPrice: 80,
          },
        ],
      },
      {
        heading: 'The wrench and the wardrobe',
        body: 'Repair tools and the clothing that makes a commute comfortable.',
        intents: [
          {
            query: 'bike multi tool',
            label: `${interestLabel('cycling')} · tool`,
            why: 'The roadside fix for every road trip.',
            maxPrice: 35,
          },
          {
            query: 'bike floor pump',
            label: `${interestLabel('cycling')} · pump`,
            why: 'Pump a tyre, not a weekend.',
            maxPrice: 50,
          },
          {
            query: 'cycling jersey',
            label: `${interestLabel('cycling')} · jersey`,
            why: 'Pockets in the right place, unlike a t-shirt.',
            maxPrice: 70,
          },
        ],
      },
    ],
    related: ['trail-ready', 'fitness-corner'],
  },
  {
    slug: 'fitness-corner',
    title: 'A corner that fits a workout',
    deck: 'Home fitness that does not need a spare room.',
    editorial:
      'Home gym gifts fail when the equipment needs a floor of its own. These fit in a corner: bands, a mat that stays flat, a kettlebell that doubles as a doorstop. All of it gets used.',
    accent: 'blue',
    icon: 'fitness',
    tags: {
      recipients: ['partner', 'friend', 'other'],
      ages: ['teen', 'young_adult', 'adult', 'mature_adult'],
      interests: ['fitness', 'running', 'yoga'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Small equipment',
        body: 'The things that store under a bed.',
        intents: [
          {
            query: 'resistance bands set',
            label: `${interestLabel('fitness')} · bands`,
            why: 'The whole home gym in a bag.',
            maxPrice: 35,
          },
          {
            query: 'kettlebell adjustable',
            label: `${interestLabel('fitness')} · kettlebell`,
            why: 'One object, a full range of loads.',
            maxPrice: 150,
          },
        ],
      },
      {
        heading: 'Yoga & running',
        body: 'Mats, socks and the running-kit essentials.',
        intents: [
          {
            query: 'yoga mat thick non slip',
            label: `${interestLabel('yoga')} · mat`,
            why: 'Thickness is the difference between a habit and a chore.',
            maxPrice: 60,
          },
          {
            query: 'running socks merino',
            label: `${interestLabel('running')} · socks`,
            why: 'The upgrade runners feel on the first run.',
            maxPrice: 30,
          },
        ],
      },
      {
        heading: 'The floor',
        body: 'Six square feet is a gym if the equipment is the right kind.',
        intents: [
          {
            query: 'thick yoga mat',
            label: `${interestLabel('fitness')} · mat`,
            why: 'A floor that stops the workout first.',
            maxPrice: 60,
          },
          {
            query: 'exercise loop bands set',
            label: `${interestLabel('fitness')} · bands`,
            why: 'Everyone’s first lifting tool, and enough.',
            maxPrice: 35,
          },
          {
            query: 'kettlebell',
            label: `${interestLabel('fitness')} · kettlebell`,
            why: 'One weight, twenty exercises.',
            maxPrice: 70,
          },
        ],
      },
      {
        heading: 'Recovery',
        body: 'The half of training that nobody buys for themselves.',
        intents: [
          {
            query: 'foam roller',
            label: `${interestLabel('fitness')} · foam roller`,
            why: 'Five minutes of discipline, fewer sore mornings.',
            maxPrice: 40,
          },
          {
            query: 'massage gun',
            label: `${interestLabel('fitness')} · massage gun`,
            why: 'The luxury version of the same idea.',
            maxPrice: 120,
          },
          {
            query: 'insulated water bottle',
            label: `${interestLabel('fitness')} · bottle`,
            why: 'Cold water is a training upgrade.',
            maxPrice: 40,
          },
        ],
      },
    ],
    related: ['trail-ready', 'ride-more'],
  },
  {
    slug: 'make-something',
    title: 'Make something',
    deck: 'For hands that need a project.',
    editorial:
      'Craft gifts are about the first project, not the last. A good kit includes the thing that is hard to buy separately: the instruction, the jig, the right blade. Start them on something small enough to finish.',
    accent: 'amber',
    icon: 'crafts',
    tags: {
      recipients: ['partner', 'friend', 'child', 'parent'],
      ages: ['child', 'tween', 'teen', 'young_adult', 'adult', 'mature_adult'],
      interests: ['crafts_diy', 'art_supplies'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Hand tools',
        body: 'Working with wood and leather, at a starter scale.',
        intents: [
          {
            query: 'wood carving kit beginner',
            label: `${interestLabel('crafts_diy')} · carving`,
            why: 'A complete start: knife, wood, instructions.',
            maxPrice: 60,
          },
          {
            query: 'leather working kit',
            label: `${interestLabel('crafts_diy')} · leather`,
            why: 'Produces something useful on the first attempt.',
            maxPrice: 70,
          },
        ],
      },
      {
        heading: 'Mark making',
        body: 'Pens, paper and the tools that make practice pleasant.',
        intents: [
          {
            query: 'artist sketchbook set',
            label: `${interestLabel('art_supplies')} · paper`,
            why: 'Paper quality is the least obvious, most felt upgrade.',
            maxPrice: 40,
          },
          {
            query: 'alcohol marker set',
            label: `${interestLabel('art_supplies')} · markers`,
            why: 'The set people buy one pen at a time instead.',
            maxPrice: 80,
          },
        ],
      },
      {
        heading: 'The bench',
        body: 'The tools between an idea and an object.',
        intents: [
          {
            query: 'craft organizer box',
            label: `${interestLabel('crafts_diy')} · crafts · organizer`,
            why: 'The project starts when the pieces are findable.',
            maxPrice: 35,
          },
          {
            query: 'rotary cutter and mat',
            label: `${interestLabel('crafts_diy')} · crafts · rotary set`,
            why: 'Straight cuts, sewn or quilted.',
            maxPrice: 45,
          },
          {
            query: 'wood carving knife set',
            label: `${interestLabel('crafts_diy')} · crafts · carving`,
            why: 'A knife and a block is a whole evening.',
            maxPrice: 60,
          },
        ],
      },
      {
        heading: 'The kit in a box',
        body: 'For the beginner: one project, everything included, no decisions.',
        intents: [
          {
            query: 'beginner embroidery kit',
            label: `${interestLabel('crafts_diy')} · crafts · embroidery`,
            why: 'An evening, a hoop, and a finished thing.',
            maxPrice: 35,
          },
          {
            query: 'beginner pottery kit',
            label: `${interestLabel('crafts_diy')} · crafts · pottery`,
            why: 'Wheel optional, clay not.',
            maxPrice: 60,
          },
          {
            query: 'wool yarn bundle',
            label: `${interestLabel('crafts_diy')} · crafts · yarn`,
            why: 'For the knitter who will never splurge on good wool.',
            maxPrice: 50,
          },
        ],
      },
    ],
    related: ['little-hands', 'reading-nook'],
  },
  {
    slug: 'reading-nook',
    title: 'The reading nook',
    deck: 'Around the book, not the book.',
    editorial:
      'Buying books for readers is a guess. Buying the things around reading is not: light that does not glare, a stand that saves a wrist, a blanket that makes an hour disappear.',
    accent: 'violet',
    icon: 'reading',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: ['child', 'tween', 'teen', 'young_adult', 'adult', 'mature_adult', 'senior'],
      interests: ['reading'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Read comfortably',
        body: 'Light and posture, the two things that end a reading streak.',
        intents: [
          {
            query: 'book light rechargeable',
            label: `${interestLabel('reading')} · light`,
            why: 'For the reader with a sleeping partner.',
            maxPrice: 30,
          },
          {
            query: 'book stand lap',
            label: `${interestLabel('reading')} · stand`,
            why: 'Hands-free reading is a small revelation.',
            maxPrice: 45,
          },
        ],
      },
      {
        heading: 'The nook',
        body: 'The objects that make a corner a place to stay.',
        intents: [
          {
            query: 'reading pillow back support',
            label: `${interestLabel('reading')} · comfort`,
            why: 'Cheap comfort that gets used daily.',
            maxPrice: 50,
          },
          {
            query: 'bookends wood',
            label: `${interestLabel('reading')} · shelves`,
            why: 'Turns a stack into a shelf.',
            maxPrice: 35,
          },
        ],
      },
      {
        heading: 'The light',
        body: 'Reading is a light problem before it is a time problem.',
        intents: [
          {
            query: 'clip on reading light',
            label: `${interestLabel('reading')} · clip light`,
            why: 'One chapter, no overhead glare.',
            maxPrice: 25,
          },
          {
            query: 'bamboo book stand',
            label: `${interestLabel('reading')} · stand`,
            why: 'Two hands free, meaning a pen and a cup.',
            maxPrice: 35,
          },
          {
            query: 'reading glasses',
            label: `${interestLabel('reading')} · glasses`,
            why: 'Cheap, useful, and they will not admit the number.',
            maxPrice: 30,
          },
        ],
      },
      {
        heading: 'The shelf',
        body: 'Where the finished books go, and how they travel.',
        intents: [
          {
            query: 'bookends',
            label: `${interestLabel('reading')} · bookends`,
            why: 'A shelf without them is a leaning pile.',
            maxPrice: 35,
          },
          {
            query: 'padded book sleeve',
            label: `${interestLabel('reading')} · sleeve`,
            why: 'For the bag that also holds keys.',
            maxPrice: 30,
          },
          {
            query: 'e reader',
            label: `${interestLabel('reading')} · eReader`,
            why: 'The gift that makes a long plane quiet.',
            maxPrice: 140,
          },
        ],
      },
    ],
    related: ['tea-and-slow-mornings', 'tabletop-night'],
  },
  {
    slug: 'tabletop-night',
    title: 'Tabletop night',
    deck: 'Games for a table of four.',
    editorial:
      'The best board game gift is the one that gets played, which usually means lighter than the hobbyist would pick and prettier than the purist would admit. These are gateway games, plus the kit that makes them last.',
    accent: 'rose',
    icon: 'boardGames',
    tags: {
      recipients: ['partner', 'friend', 'child', 'parent'],
      ages: ['child', 'tween', 'teen', 'young_adult', 'adult', 'mature_adult'],
      interests: ['board_games'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Play together',
        body: 'Gateway games and party boxes.',
        intents: [
          {
            query: 'family board game',
            label: `${interestLabel('board_games')} · game`,
            why: 'Rated for the table, not the shelf.',
            maxPrice: 60,
          },
          {
            query: 'party game cards',
            label: `${interestLabel('board_games')} · party`,
            why: 'Works with people who do not play games.',
            maxPrice: 35,
          },
        ],
      },
      {
        heading: 'Keep it playable',
        body: 'Sleeves, inserts and the organisation that stops games dying.',
        intents: [
          {
            query: 'card sleeves board game',
            label: `${interestLabel('board_games')} · sleeves`,
            why: 'The gift only a player appreciates.',
            maxPrice: 30,
          },
          {
            query: 'board game organizer insert',
            label: `${interestLabel('board_games')} · insert`,
            why: 'Cuts setup time, which is what stops games coming out.',
            maxPrice: 55,
          },
        ],
      },
      {
        heading: 'The table',
        body: 'Expansions, sleeves, and the small parts that keep a game playable.',
        intents: [
          {
            query: 'board game expansion',
            label: `${interestLabel('board_games')} · tabletop · expansion`,
            why: 'Makes the game they already love new again.',
            maxPrice: 60,
          },
          {
            query: 'card sleeves',
            label: `${interestLabel('board_games')} · tabletop · sleeves`,
            why: 'Cheap insurance for a game played weekly.',
            maxPrice: 20,
          },
          {
            query: 'dice tray',
            label: `${interestLabel('board_games')} · tabletop · dice tray`,
            why: 'Stops the dice landing under the fridge.',
            maxPrice: 30,
          },
        ],
      },
      {
        heading: 'The shelf',
        body: 'The three kinds of game a household actually plays.',
        intents: [
          {
            query: 'strategy board game',
            label: `${interestLabel('board_games')} · tabletop · strategy`,
            why: 'For the group that already meets monthly.',
            maxPrice: 70,
          },
          {
            query: 'party game',
            label: `${interestLabel('board_games')} · tabletop · party`,
            why: 'The one that gets pulled out at every dinner.',
            maxPrice: 45,
          },
          {
            query: 'jigsaw puzzle 1000 piece',
            label: `${interestLabel('board_games')} · tabletop · puzzle`,
            why: 'A shared activity that does not need talking.',
            maxPrice: 30,
          },
        ],
      },
    ],
    related: ['gaming-night', 'reading-nook'],
  },
  {
    slug: 'dog-or-cat',
    title: 'Dog or cat person',
    deck: 'A gift for them, via the animal.',
    editorial:
      'Pet gifts are really household gifts. These are the things owners put off buying because they are for the animal and not for them: a bed that supports, a puzzle that tires, a brush that actually works.',
    accent: 'amber',
    icon: 'pets',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other'],
      ages: [...ADULT_AGES, 'teen'],
      interests: ['pets'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Comfort',
        body: 'Beds and blankets, sized properly.',
        intents: [
          {
            query: 'orthopedic dog bed',
            label: `${interestLabel('pets')} · bed`,
            why: 'The upgrade older animals need and owners delay.',
          },
          {
            query: 'cat cave bed',
            label: `${interestLabel('pets')} · cat`,
            why: 'Cats decide; this one gets decided for.',
            maxPrice: 70,
          },
        ],
      },
      {
        heading: 'Play & care',
        body: 'Puzzles, brushes and the grooming they tolerate.',
        intents: [
          {
            query: 'dog puzzle toy',
            label: `${interestLabel('pets')} · puzzle`,
            why: 'Tires a dog without a walk.',
            maxPrice: 40,
          },
          {
            query: 'pet grooming brush',
            label: `${interestLabel('pets')} · brush`,
            why: 'The one that removes hair instead of moving it.',
            maxPrice: 35,
          },
        ],
      },
      {
        heading: 'The bed and the bowl',
        body: 'Where they sleep and what they eat out of, at the level the house actually uses.',
        intents: [
          {
            query: 'memory foam dog bed',
            label: `${interestLabel('pets')} · bed`,
            why: 'For the older dog, and the less mobile cat.',
            maxPrice: 110,
          },
          {
            query: 'elevated cat bed',
            label: `${interestLabel('pets')} · cat bed`,
            why: 'Warm radiators and cold floors, solved.',
            maxPrice: 60,
          },
          {
            query: 'ceramic pet bowl set',
            label: `${interestLabel('pets')} · bowls`,
            why: 'No plastic smell, no sliding across the floor.',
            maxPrice: 45,
          },
        ],
      },
      {
        heading: 'Play and grooming',
        body: 'The half of pet ownership that gets used after dinner.',
        intents: [
          {
            query: 'puzzle feeder dog toy',
            label: `${interestLabel('pets')} · feeder`,
            why: 'Fifteen minutes of quiet, gained.',
            maxPrice: 35,
          },
          {
            query: 'cat feather wand toy',
            label: `${interestLabel('pets')} · toy`,
            why: 'The most reliable gift in the catalogue.',
            maxPrice: 20,
          },
          {
            query: 'deshedding pet brush',
            label: `${interestLabel('pets')} · grooming`,
            why: 'The sofa says thank you.',
            maxPrice: 30,
          },
        ],
      },
    ],
    related: ['little-hands'],
  },
  {
    slug: 'little-hands',
    title: 'Little hands',
    deck: 'For the toddler-to-kid stretch.',
    editorial:
      'Toys for this age get one of two deaths: outgrown in a month, or broken in a week. These are the open-ended ones — blocks, building, pretend play — that survive both, plus the storage that keeps the floor walkable.',
    accent: 'emerald',
    icon: 'kidsToys',
    tags: {
      recipients: ['child', 'partner', 'friend', 'parent'],
      ages: ['toddler', 'child', 'tween'],
      interests: ['toys_play'],
      pricePoints: ['budget', 'midrange'],
    },
    sections: [
      {
        heading: 'Build',
        body: 'Blocks and sets that grow with the child.',
        intents: [
          {
            query: 'wooden building blocks',
            label: `${interestLabel('toys_play')} · blocks`,
            why: 'Open-ended, and survives being sat on.',
            maxPrice: 60,
          },
          {
            query: 'magnetic tiles building set',
            label: `${interestLabel('toys_play')} · tiles`,
            why: 'The toy that keeps working from three to nine.',
            maxPrice: 80,
          },
        ],
      },
      {
        heading: 'Play pretend',
        body: 'Kitchen, shop, doctor — the props that start a story.',
        intents: [
          {
            query: 'play kitchen accessories',
            label: `${interestLabel('toys_play')} · pretend`,
            why: 'Cheap props, hours of play.',
            maxPrice: 45,
          },
          {
            query: 'plush stuffed animal',
            label: `${interestLabel('toys_play')} · plush`,
            why: 'The reliable gift when you do not know the child.',
            maxPrice: 35,
          },
        ],
      },
      {
        heading: 'Play that lasts',
        body: 'Toys that survive their age and someone else’s child.',
        intents: [
          {
            query: 'wooden train set',
            label: `${interestLabel('toys_play')} · kids · blocks`,
            why: 'The toy that gets inherited.',
            maxPrice: 50,
          },
          {
            query: 'magnetic tiles set',
            label: `${interestLabel('toys_play')} · kids · tiles`,
            why: 'Bridges, houses, and an hour of quiet.',
            maxPrice: 60,
          },
          {
            query: 'play kitchen',
            label: `${interestLabel('toys_play')} · kids · kitchen`,
            why: 'The gift parents photograph for years.',
            maxPrice: 130,
          },
        ],
      },
      {
        heading: 'The making and the reading',
        body: 'The two habits worth starting before school does.',
        intents: [
          {
            query: 'childrens picture book set',
            label: `${interestLabel('toys_play')} · kids · books`,
            why: 'A bedtime that stops being a negotiation.',
            maxPrice: 40,
          },
          {
            query: 'kids art supply kit',
            label: `${interestLabel('toys_play')} · kids · art`,
            why: 'Cover the table and let them destroy it.',
            maxPrice: 40,
          },
          {
            query: 'balance bike',
            label: `${interestLabel('toys_play')} · kids · balance bike`,
            why: 'How they learn the two-wheeler.',
            maxPrice: 110,
          },
        ],
      },
    ],
    related: ['make-something', 'home-glow'],
  },
  {
    slug: 'first-apartment',
    title: 'First apartment',
    deck: 'The things nobody buys themselves at 22.',
    editorial:
      'A first apartment is furnished with hand-me-downs and optimism. The gaps are always the same: a decent pan, a lamp that is not overhead, storage that is not a cardboard box. Small budget, big effect.',
    accent: 'blue',
    icon: 'apartment',
    tags: {
      recipients: ['child', 'friend', 'partner', 'other'],
      ages: ['teen', 'young_adult'],
      interests: ['home_decor', 'organization', 'cooking'],
      pricePoints: ['budget'],
    },
    sections: [
      {
        heading: 'Kitchen basics',
        body: 'The few pieces worth buying well, once.',
        intents: [
          {
            query: 'nonstick frying pan set',
            label: 'Kitchen basics · pan',
            why: 'Replaces the scratched one they inherited.',
            maxPrice: 50,
          },
          {
            query: 'mixing bowls nesting set',
            label: 'Kitchen basics · bowls',
            why: 'The thing you notice missing the first time you bake.',
            maxPrice: 35,
          },
        ],
      },
      {
        heading: 'Make it a home',
        body: 'Light, storage and something on the wall.',
        intents: [
          {
            query: 'floor lamp arc',
            label: `${interestLabel('home_decor')} · lamp`,
            why: 'Overhead light is what makes a place feel temporary.',
            maxPrice: 80,
          },
          {
            query: 'storage baskets fabric',
            label: `${interestLabel('organization')} · storage`,
            why: 'Cheap order for a room with no cupboards.',
            maxPrice: 40,
          },
        ],
      },
      {
        heading: 'The kitchen starter',
        body: 'Cooking for one needs less than a wedding list, and more than a microwave.',
        intents: [
          {
            query: 'nonstick frying pan',
            label: `${interestLabel('home_decor')} · apartment · pan`,
            why: 'One pan, every meal, no seasoning ritual.',
            maxPrice: 45,
          },
          {
            query: 'kitchen utensil set',
            label: `${interestLabel('home_decor')} · apartment · utensils`,
            why: 'The drawer that has been using one spoon.',
            maxPrice: 40,
          },
          {
            query: 'small rice cooker',
            label: `${interestLabel('home_decor')} · apartment · rice cooker`,
            why: 'Cheap, and used more than the oven.',
            maxPrice: 60,
          },
        ],
      },
      {
        heading: 'The boring essentials',
        body: 'The five things nobody puts on a wishlist and everybody needs.',
        intents: [
          {
            query: 'bath towel set cotton',
            label: `${interestLabel('home_decor')} · apartment · towels`,
            why: 'Real towels, not hotel borrows.',
            maxPrice: 60,
          },
          {
            query: 'bedside table lamp',
            label: `${interestLabel('home_decor')} · apartment · lamp`,
            why: 'A room reads as furnished with just this.',
            maxPrice: 50,
          },
          {
            query: 'wall mounted coat rack',
            label: `${interestLabel('home_decor')} · apartment · hooks`,
            why: 'Stops the chair from being the closet.',
            maxPrice: 35,
          },
        ],
      },
    ],
    related: ['desk-with-intent', 'kitchen-that-cooks'],
  },
  {
    slug: 'under-fifty',
    title: 'Under $50, thoughtfully',
    deck: 'Small budget, no filler.',
    editorial:
      'A tight budget is not an excuse for a novelty gift. These are the sub-$50 things that people keep: the bottle, the socks, the light, the game. Each is chosen to feel like more than it cost.',
    accent: 'slate',
    icon: 'budget',
    tags: {
      recipients: ['partner', 'friend', 'parent', 'other', 'child'],
      ages: EVERY_AGE,
      interests: ['coffee', 'reading', 'candles_scents', 'board_games', 'fitness'],
      pricePoints: ['budget'],
    },
    sections: [
      {
        heading: 'Used daily',
        body: 'The things that disappear into a routine.',
        intents: [
          {
            query: 'insulated travel mug',
            label: 'Every day · mug',
            why: 'Replaces something they already carry.',
            maxPrice: 45,
          },
          {
            query: 'merino wool socks',
            label: 'Every day · socks',
            why: 'The most reliably appreciated cheap gift.',
            maxPrice: 35,
          },
        ],
      },
      {
        heading: 'A small pleasure',
        body: 'One good object instead of three forgettable ones.',
        intents: [
          {
            query: 'scented candle',
            label: 'A pleasure · candle',
            why: 'Works for almost every adult.',
            maxPrice: 40,
          },
          {
            query: 'pocket notebook pen set',
            label: 'A pleasure · notebook',
            why: 'For the person who still writes things down.',
            maxPrice: 30,
          },
        ],
      },
      {
        heading: 'Under twenty',
        body: 'The stocking-price gifts that are actually wanted.',
        intents: [
          {
            query: 'ceramic coffee mug',
            label: `${interestLabel('coffee')} · under $20 · mug`,
            why: 'The third mug is always the favourite.',
            maxPrice: 20,
          },
          {
            query: 'scented bath salts',
            label: `${interestLabel('coffee')} · under $20 · bath`,
            why: 'An evening, gift-wrapped.',
            maxPrice: 20,
          },
          {
            query: 'mini desk plant',
            label: `${interestLabel('coffee')} · under $20 · plant`,
            why: 'A living object for a desk.',
            maxPrice: 20,
          },
        ],
      },
      {
        heading: 'Twenty to fifty',
        body: 'The next tier: small upgrades that still land.',
        intents: [
          {
            query: 'insulated water bottle',
            label: `${interestLabel('coffee')} · under $50 · bottle`,
            why: 'Used daily, gifted often.',
            maxPrice: 50,
          },
          {
            query: 'bluetooth speaker mini',
            label: `${interestLabel('coffee')} · under $50 · speaker`,
            why: 'A small room, a small sound.',
            maxPrice: 50,
          },
          {
            query: 'leather card holder',
            label: `${interestLabel('coffee')} · under $50 · card holder`,
            why: 'The wallet for the three cards they use.',
            maxPrice: 50,
          },
        ],
      },
    ],
    related: ['coffee-ritual', 'reading-nook'],
  },
  {
    slug: 'big-gesture',
    title: 'The big gesture',
    deck: 'When the occasion deserves the real thing.',
    editorial:
      'Some gifts are meant to be remembered. That means fewer options and a higher bar: a piece of jewelry that will not date, a watch sized for their wrist, headphones they would never buy themselves. Spend here, and spend once.',
    accent: 'violet',
    icon: 'luxury',
    tags: {
      recipients: ['partner', 'parent', 'friend'],
      ages: ADULT_AGES,
      interests: ['jewelry', 'watches', 'audio'],
      pricePoints: ['luxury'],
    },
    sections: [
      {
        heading: 'Keepsakes',
        body: 'Jewelry and watches chosen to be worn for a decade.',
        intents: [
          {
            query: 'gold hoop earrings 14k',
            label: `${interestLabel('jewelry')} · earrings`,
            why: 'The shape that never looks dated.',
          },
          {
            query: 'luxury automatic watch',
            label: `${interestLabel('watches')} · watch`,
            why: 'A milestone object, not an accessory.',
          },
        ],
      },
      {
        heading: 'The upgrade',
        body: 'The object they would never justify themselves.',
        intents: [
          {
            query: 'premium noise cancelling headphones',
            label: `${interestLabel('audio')} · headphones`,
            why: 'A daily-use luxury, which is the best kind.',
          },
          {
            query: 'cashmere robe',
            label: 'At home · robe',
            why: 'Feels like a hotel, lives in a wardrobe.',
            maxPrice: 400,
          },
        ],
      },
      {
        heading: 'The object gift',
        body: 'When the point is the price tag, and the thing has to justify it.',
        intents: [
          {
            query: 'noise cancelling headphones',
            label: `${interestLabel('jewelry')} · gesture · headphones`,
            why: 'The gift that changes the commute.',
            maxPrice: 400,
          },
          {
            query: 'smartwatch',
            label: `${interestLabel('jewelry')} · gesture · smartwatch`,
            why: 'Worn every day, unlike most expensive gifts.',
            maxPrice: 400,
          },
          {
            query: 'espresso machine',
            label: `${interestLabel('jewelry')} · gesture · espresso`,
            why: 'A machine they would never buy themselves.',
            maxPrice: 700,
          },
        ],
      },
      {
        heading: 'The experience gift',
        body: 'Or the gift that is a year of something rather than a box.',
        intents: [
          {
            query: 'gift card dinner for two',
            label: `${interestLabel('jewelry')} · gesture · dining`,
            why: 'Some gifts are better spent together.',
            maxPrice: 200,
          },
          {
            query: 'concert ticket voucher',
            label: `${interestLabel('jewelry')} · gesture · tickets`,
            why: 'A night rather than an object.',
            maxPrice: 250,
          },
        ],
      },
    ],
    related: ['small-shiny-things', 'wrist-check'],
  },
];

// ── Lookups & facets ───────────────────────────────────────────────────

const bySlug = new Map(CURATIONS.map((curation) => [curation.slug, curation]));

export function curationBySlug(slug: string): Curation | undefined {
  return bySlug.get(slug);
}

export function curationIntents(curation: Curation): CurationIntent[] {
  return curation.sections.flatMap((section) => section.intents).slice(0, CURATION_LIMITS.maxIntents);
}

export function curationSearchCount(curation: Curation): number {
  return curationIntents(curation).length;
}

/** Guides that mention any of these interests, in catalogue order. */
export function curationsForInterests(ids: readonly InterestId[]): Curation[] {
  if (ids.length === 0) return [];
  const wanted = new Set(ids);
  return CURATIONS.filter((curation) => curation.tags.interests.some((id) => wanted.has(id)));
}

export interface CurationFilter {
  relation?: RecipientRelation;
  bracket?: AgeBracket;
  interest?: InterestId;
  pricePoint?: PricePoint;
}

export function matchesCurationFilter(curation: Curation, filter: CurationFilter): boolean {
  const { tags } = curation;
  if (filter.relation && !tags.recipients.includes(filter.relation)) return false;
  if (filter.bracket && !tags.ages.includes(filter.bracket)) return false;
  if (filter.interest && !tags.interests.includes(filter.interest)) return false;
  if (filter.pricePoint && !tags.pricePoints.includes(filter.pricePoint)) return false;
  return true;
}

export function filterCurations(filter: CurationFilter): Curation[] {
  return CURATIONS.filter((curation) => matchesCurationFilter(curation, filter));
}

/**
 * Guides for a saved recipient, best first.
 *
 * A guide is only recommended when it shares at least one interest — a guide
 * is *about* something, and "for a partner" alone is not a recommendation, it
 * is the whole catalogue. Relation, age band and budget then order the
 * shortlist. Scoring is deterministic and legible, and ties break on the
 * catalogue order, which is editorial.
 */
export function curationsForRecipient(input: {
  interests: readonly InterestId[];
  relation?: RecipientRelation;
  bracket?: AgeBracket;
  priceCeiling?: number;
}): Curation[] {
  const interests = new Set(input.interests);
  const scored = CURATIONS.map((curation, index) => {
    const sharedInterests = curation.tags.interests.filter((id) => interests.has(id)).length;
    const relationMatch = input.relation && curation.tags.recipients.includes(input.relation) ? 1 : 0;
    const ageMatch = input.bracket && curation.tags.ages.includes(input.bracket) ? 1 : 0;
    const budgetMatch =
      input.priceCeiling !== undefined && curation.tags.pricePoints.includes('budget') ? 1 : 0;
    return {
      curation,
      index,
      score: sharedInterests * 3 + relationMatch * 2 + ageMatch * 2 + budgetMatch,
    };
  });

  return scored
    .filter((entry) => entry.curation.tags.interests.some((id) => interests.has(id)))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.curation);
}

/** Related guides, by explicit link first, then shared tags. */
export function relatedCurations(curation: Curation, limit = 3): Curation[] {
  const explicit = (curation.related ?? [])
    .map((slug) => bySlug.get(slug))
    .filter((entry): entry is Curation => Boolean(entry));

  if (explicit.length >= limit) return explicit.slice(0, limit);

  const seen = new Set([curation.slug, ...explicit.map((entry) => entry.slug)]);
  const overlap = CURATIONS.filter((entry) => !seen.has(entry.slug))
    .map((entry) => {
      const shared = entry.tags.interests.filter((id) => curation.tags.interests.includes(id)).length;
      return { entry, shared };
    })
    .filter(({ shared }) => shared > 0)
    .sort((a, b) => b.shared - a.shared);

  return [...explicit, ...overlap.map(({ entry }) => entry)].slice(0, limit);
}

// ── Compiling a guide into searches ────────────────────────────────────

/**
 * Turn one guide into gift intent requests, the same contract Gift Genie
 * uses. The intent id embeds the section so the page can group products back
 * into the editorial sections they came from.
 */
export function curationToIntentRequests(curation: Curation): GiftIntentRequest[] {
  const requests: GiftIntentRequest[] = [];
  curation.sections.forEach((section, sectionIndex) => {
    section.intents.forEach((intent, intentIndex) => {
      if (requests.length >= CURATION_LIMITS.maxIntents) return;
      requests.push({
        intentId: `curation/${curation.slug}/${sectionIndex}/${intentIndex}`,
        query: intent.query.slice(0, 80),
        label: intent.label.slice(0, 60),
        families: ['interest'],
        why: intent.why.slice(0, 240),
        ...(intent.maxPrice !== undefined ? { maxPrice: intent.maxPrice } : {}),
        ...(intent.brands ? { brands: intent.brands.slice(0, 20) } : {}),
        ...(intent.categories ? { categories: intent.categories.slice(0, 10) } : {}),
      });
    });
  });
  return requests;
}

/** Section index encoded in an intent id, or null when it is not ours. */
export function sectionIndexFromIntentId(intentId: string): number | null {
  const match = /^curation\/[^/]+\/(\d+)\//.exec(intentId);
  return match ? Number(match[1]) : null;
}

export function slugFromIntentId(intentId: string): string | null {
  const match = /^curation\/([^/]+)\//.exec(intentId);
  return match ? match[1] : null;
}
