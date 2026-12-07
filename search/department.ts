// ── Department resolution ───────────────────────────────────────────────
//
// `lib/categorize-product.ts` scores keywords. It is good at covering a long
// tail, but it is a bag of words, and bag-of-words is wrong for a department
// row: a leather roll-top with a "laptop compartment" and an "iPad sleeve"
// scores as electronics, so the electronics row led with a backpack. The
// observed failure was not that the copy was misleading — it was true — but that
// the product's *use case* was being read as its *kind*.
//
// So a row resolves department by what the product **is** (search/product-type.ts)
// and nothing else. When the taxonomy cannot name the product, the item is
// unresolved (`'all'`) and stays out of the department rows rather than being
// guessed at. Rows have plenty of supply without them: a live run filled all
// five rows to the 48-item cap on taxonomy-resolved items alone.
//
// This is deliberately *not* wired into `lib/categorize-product.ts`: search
// results want recall over the whole catalogue, and a query for "laptop bag"
// must still find bags. Only row composition needs the strict rule.

import type { ProductCategory } from '@/types/categories';
import { classifyProductType, OTHER_PRODUCT_TYPE } from '@/search/product-type';
import { categorizeText } from '@/lib/categorize-product';

/** Departments a row can be built for, in display order. */
export const ROW_DEPARTMENTS = ['electronics', 'home', 'fashion', 'sports', 'toys'] as const;

export type RowDepartment = (typeof ROW_DEPARTMENTS)[number];

export interface DepartmentInput {
  name: string;
  description?: string;
  category?: string;
}

/**
 * Department for a product, from its type alone.
 *
 * The type must come from the product's **name** (or a retailer category
 * slug) — not from its description. Descriptions talk about compatibility:
 * "padded 16-inch laptop compartment" is a backpack, "fits a 13-inch laptop" is
 * a tote, and reading either as "laptops" is exactly how bags led the
 * electronics row. A name is a claim about what the thing is; a description is
 * a claim about what it works with.
 *
 * Returns `'all'` when the taxonomy does not recognise the product, so callers
 * can keep it out of every department row without inventing a placement.
 */
export function resolveDepartment(input: DepartmentInput): ProductCategory {
  const classified = classifyProductType({
    name: input.name,
    ...(input.category ? { category: input.category } : {}),
  });
  // A slug-shaped type the taxonomy cannot place (`department: 'all'`) is just
  // as unresolved as an 'other' type — the slug fallback in classifyProductType
  // returns the raw slug, which is not a department.
  if (classified.department !== 'all' && classified.type !== OTHER_PRODUCT_TYPE) {
    return classified.department;
  }

  // Last resort: the retailer's own category path. A curated shelf name
  // ("housewares", "sporting goods") is a claim about what the item is, which is
  // why it is trusted here while a marketing description is not. Reading it with
  // the existing keyword map keeps one taxonomy for slugs across the app.
  if (input.category) {
    const fromCategory = categorizeText(input.category);
    if (fromCategory !== 'all') return fromCategory;
  }

  return 'all';
}

/**
 * Group products into the row buckets the home page paints.
 *
 * Same shape as `groupProductsByCategory` minus the guesswork: unresolvable
 * products are counted in `unresolved` and appear in no bucket, so a caller can
 * log how much supply the taxonomy failed to cover.
 */
export function groupByDepartment<T extends DepartmentInput>(
  products: readonly T[]
): { groups: Record<RowDepartment, T[]>; unresolved: T[] } {
  const groups: Record<RowDepartment, T[]> = {
    electronics: [],
    home: [],
    fashion: [],
    sports: [],
    toys: [],
  };
  const unresolved: T[] = [];

  for (const product of products) {
    const department = resolveDepartment(product);
    if (department === 'all') {
      unresolved.push(product);
      continue;
    }
    groups[department].push(product);
  }

  return { groups, unresolved };
}
