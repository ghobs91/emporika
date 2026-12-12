// ── What the banner says a vote did ────────────────────────────────────
//
// The banner is rendered by every surface (search grid, home rows, deals,
// explore), and each one re-ranks its own list. Naming `movements[0]` — the
// biggest jump anywhere in the list — was wrong: the card that moves furthest
// is a side effect of the re-rank, not the product the shopper voted on, so the
// same unrelated product was announced for every vote ("Sony WH-CH720N … moved
// up 8 spots"). This module names the voted product's own movement and nothing
// else; when that product did not move, or is not in this list, it says the
// vote was saved instead of inventing a move.

import type { Movement } from './rerank';
import type { Suppression, TasteFacets } from './ledger';

const NAME_LIMIT = 42;

function shortName(name: string): string {
  return name.length > NAME_LIMIT ? `${name.slice(0, NAME_LIMIT)}…` : name;
}

function spotWord(count: number): string {
  return count === 1 ? 'spot' : 'spots';
}

export interface VoteNarrationInput {
  direction: 'up' | 'down';
  /** The vote that just happened, from the event stream — not this list's view. */
  facets: TasteFacets;
  /** Movements in the list this banner sits above. */
  movements: readonly Movement[];
  hiddenCount: number;
  suppressed: Suppression | null;
  reason?: string | undefined;
}

export interface VoteNarration {
  headline: string;
  detail: string;
}

export function narrateVote({
  direction,
  facets,
  movements,
  hiddenCount,
  suppressed,
  reason,
}: VoteNarrationInput): VoteNarration {
  if (direction === 'up') {
    // Only this product's movement is claimed. Other cards do move — that is
    // what a re-rank is — but saying so as a headline describes the wrong card.
    const voted = movements.find((movement) => movement.id === facets.productId);
    const climbed = voted && voted.direction === 'up' ? voted : undefined;
    const distance = climbed ? Math.abs(climbed.from - climbed.to) : 0;
    const headline = climbed
      ? `${shortName(climbed.name)} moved up ${distance} ${spotWord(distance)}`
      : 'Taste saved — it will shape your next search';
    const detail = reason
      ? `Learned: ${reason.toLowerCase()}`
      : movements.length > 1
        ? `${movements.length} items re-ranked`
        : 'Saved to your profile';
    return { headline, detail };
  }

  const headline = suppressed
    ? `${suppressed.label[0].toUpperCase()}${suppressed.label.slice(1)} hidden from your lists`
    : hiddenCount > 0
      ? `Hidden from these results${hiddenCount > 1 ? ` (${hiddenCount})` : ''}`
      : 'We will show fewer like this';
  const detail = suppressed
    ? 'Two thumbs-down and the whole group goes — undo to bring it back'
    : hiddenCount > 0
      ? 'Your other picks moved up'
      : 'Saved to your profile';
  return { headline, detail };
}
