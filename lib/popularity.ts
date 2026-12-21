// ── Popularity ordering ─────────────────────────────────────────────────
//
// "Most Popular" is only a review-count ordering for products that publish a
// review count. External merchant offers usually carry no rating block at all,
// so treating a missing count as -1 sorted every one of them below the last
// reviewed accessory. Have the reviewed products lead, but weave the unreviewed
// ones through the list rather than burying them; their incoming order (the
// server's relevance ranking) is preserved.

export interface PopularitySignals {
  reviewCount?: number | null;
  rating?: number | null;
}

type Keyed<T> = {
  item: T;
  index: number;
  reviews: number;
  rating: number;
};

/**
 * Order `items` by known review count (and rating as the tie-break), then
 * distribute items with no published review count through that ordering.
 *
 * The highest-reviewed item still leads when one exists. With a single
 * reviewed item and nine unreviewed ones, the reviewed item leads and the
 * unreviewed ones follow in their input order. With one unreviewed item and
 * nine reviewed ones, the unreviewed item lands around the middle instead of
 * at the bottom.
 */
export function orderByPopularity<T>(
  items: readonly T[],
  getSignals: (item: T) => PopularitySignals
): T[] {
  const reviewed: Keyed<T>[] = [];
  const unreviewed: T[] = [];

  items.forEach((item, index) => {
    const { reviewCount, rating } = getSignals(item);
    if (typeof reviewCount === 'number' && Number.isFinite(reviewCount)) {
      reviewed.push({
        item,
        index,
        reviews: reviewCount,
        rating: typeof rating === 'number' && Number.isFinite(rating) ? rating : -1,
      });
    } else {
      unreviewed.push(item);
    }
  });

  reviewed.sort(
    (a, b) => b.reviews - a.reviews || b.rating - a.rating || a.index - b.index
  );

  if (reviewed.length === 0) return [...unreviewed];
  if (unreviewed.length === 0) return reviewed.map((entry) => entry.item);

  // The top reviewed item leads. Spread the remaining reviewed items across
  // the unreviewed slots in proportion to how many of each remain.
  const ordered: T[] = [reviewed[0].item];
  const remainingReviewed = reviewed.length - 1;
  const totalAfterLead = remainingReviewed + unreviewed.length;
  let reviewedIndex = 1;
  let unreviewedIndex = 0;

  while (reviewedIndex < reviewed.length || unreviewedIndex < unreviewed.length) {
    if (reviewedIndex >= reviewed.length) {
      ordered.push(unreviewed[unreviewedIndex++]);
      continue;
    }
    if (unreviewedIndex >= unreviewed.length) {
      ordered.push(reviewed[reviewedIndex++].item);
      continue;
    }

    // Virtual evenly-spaced positions in the remaining slots. Ties favour the
    // unreviewed item so a lone unknown is not always the last card.
    const reviewedPosition =
      ((reviewedIndex - 1 + 0.5) * totalAfterLead) / remainingReviewed;
    const unreviewedPosition =
      ((unreviewedIndex + 0.5) * totalAfterLead) / unreviewed.length;

    if (reviewedPosition < unreviewedPosition) {
      ordered.push(reviewed[reviewedIndex++].item);
    } else {
      ordered.push(unreviewed[unreviewedIndex++]);
    }
  }

  return ordered;
}
