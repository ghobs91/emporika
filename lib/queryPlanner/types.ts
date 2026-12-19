// ── FunctionGemma shopping query planner contract ──────────────────────
//
// The fine-tuned FunctionGemma-270M-it model calls `plan_shopping_search`
// with retailer-agnostic arguments. This schema mirrors the exact function
// declaration embedded in the training rows and the FunctionGemma chat
// template, so a parsed call is validated before it reaches the search
// pipeline.

import { z } from 'zod';

export const PLAN_SHOPPING_SEARCH_FUNCTION = 'plan_shopping_search' as const;

export const shoppingConditionSchema = z.enum([
  'any',
  'new',
  'open_box',
  'refurbished',
  'used',
]);

export const shoppingSortSchema = z.enum([
  'relevance',
  'price_asc',
  'price_desc',
  'rating',
]);

const cleanTerm = z.string().trim().min(1).max(120);

export const shoppingSearchPlanSchema = z
  .object({
    clean_query: z.string().trim().min(1).max(300),
    include: z.array(cleanTerm).max(12).optional(),
    exclude: z.array(cleanTerm).max(12).optional(),
    brand: cleanTerm.optional(),
    identifier: cleanTerm.optional(),
    condition: shoppingConditionSchema,
    price_min: z.number().finite().nonnegative().optional(),
    price_max: z.number().finite().nonnegative().optional(),
    sort: shoppingSortSchema,
  })
  .strict()
  .superRefine((plan, ctx) => {
    if (
      plan.price_min !== undefined &&
      plan.price_max !== undefined &&
      plan.price_min > plan.price_max
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['price_min'],
        message: 'price_min must be less than or equal to price_max',
      });
    }
  });

export type ShoppingSearchPlan = z.infer<typeof shoppingSearchPlanSchema>;

export type ShoppingCondition = ShoppingSearchPlan['condition'];
export type ShoppingSort = ShoppingSearchPlan['sort'];

/** JSON-schema-like description used to render the FunctionGemma declaration. */
export interface FunctionGemmaParameterDeclaration {
  type: 'STRING' | 'NUMBER' | 'ARRAY' | 'OBJECT' | 'BOOLEAN';
  description: string;
  enum?: string[];
  items?: { type: FunctionGemmaParameterDeclaration['type'] };
}

/** The exact declaration rendered by FunctionGemma's chat template. */
export const PLAN_SHOPPING_SEARCH_DECLARATION = {
  description:
    'Decompose a natural language shopping query into normalized, retailer-agnostic search parameters.',
  parameters: {
    type: 'OBJECT' as const,
    required: ['clean_query', 'condition', 'sort'],
    properties: {
      brand: {
        type: 'STRING' as const,
        description: 'Explicitly requested brand name, if any.',
      },
      clean_query: {
        type: 'STRING' as const,
        description:
          'Core product noun phrase for lexical and semantic catalog search, stripped of price, condition, and exclusion clauses.',
      },
      condition: {
        type: 'STRING' as const,
        description: "Item condition preference. Default to 'any' unless specified.",
        enum: ['any', 'new', 'open_box', 'refurbished', 'used'],
      },
      exclude: {
        type: 'ARRAY' as const,
        description:
          "Explicitly excluded terms, materials, or brands (from 'no', 'not', 'without', 'non-', 'skip').",
        items: { type: 'STRING' as const },
      },
      identifier: {
        type: 'STRING' as const,
        description:
          'Exact UPC, GTIN, ISBN, SKU, or manufacturer model number if present.',
      },
      include: {
        type: 'ARRAY' as const,
        description: 'Required attributes, materials, specs, or compatibility terms.',
        items: { type: 'STRING' as const },
      },
      price_max: {
        type: 'NUMBER' as const,
        description: 'Maximum price in USD if specified.',
      },
      price_min: {
        type: 'NUMBER' as const,
        description: 'Minimum price in USD if specified.',
      },
      sort: {
        type: 'STRING' as const,
        description: "Requested result ordering. Default to 'relevance'.",
        enum: ['relevance', 'price_asc', 'price_desc', 'rating'],
      },
    },
  },
} as const;
