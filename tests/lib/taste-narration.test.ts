import { describe, expect, it } from 'vitest';
import { narrateVote } from '@/lib/taste/narration';
import { facetsFor, type Suppression } from '@/lib/taste/ledger';
import type { Movement } from '@/lib/taste/rerank';

const votedFacets = facetsFor({
  id: 'voted',
  name: 'Bose QuietComfort Ultra Headphones',
  brand: 'Bose',
  price: 349,
});

const movement = (
  id: string,
  name: string,
  from: number,
  to: number,
  direction: 'up' | 'down'
): Movement => ({ id, name, from, to, direction });

describe('vote narration', () => {
  it('names the product the shopper voted on, not the biggest mover', () => {
    const narration = narrateVote({
      direction: 'up',
      facets: votedFacets,
      // The re-rank displaces an unrelated card much further than the vote did.
      movements: [
        movement(
          'other',
          'Sony WH-CH720N Black Wireless Bluetooth Noise Cancelling',
          108,
          0,
          'up'
        ),
        movement('voted', 'Bose QuietComfort Ultra Headphones', 5, 1, 'up'),
      ],
      hiddenCount: 0,
      suppressed: null,
      reason: 'More headphones because you liked them',
    });
    expect(narration.headline).toBe('Bose QuietComfort Ultra Headphones moved up 4 spots');
    expect(narration.headline).not.toContain('Sony');
  });

  it('never announces a move when the voted product is not in this list', () => {
    const narration = narrateVote({
      direction: 'up',
      facets: votedFacets,
      movements: [movement('other', 'Sony WH-CH720N Headphones', 9, 1, 'up')],
      hiddenCount: 0,
      suppressed: null,
    });
    expect(narration.headline).toBe('Taste saved — it will shape your next search');
  });

  it('does not call a slide down a move up', () => {
    const narration = narrateVote({
      direction: 'up',
      facets: votedFacets,
      movements: [movement('voted', 'Bose QuietComfort Ultra Headphones', 0, 1, 'down')],
      hiddenCount: 0,
      suppressed: null,
    });
    expect(narration.headline).toBe('Taste saved — it will shape your next search');
  });

  it('uses the singular for a one-place move and reports the re-rank size', () => {
    const narration = narrateVote({
      direction: 'up',
      facets: votedFacets,
      movements: [
        movement('voted', 'Bose QuietComfort Ultra Headphones', 2, 1, 'up'),
        movement('other', 'Sony WH-CH720N Headphones', 8, 7, 'up'),
      ],
      hiddenCount: 0,
      suppressed: null,
    });
    expect(narration.headline).toBe('Bose QuietComfort Ultra Headphones moved up 1 spot');
    expect(narration.detail).toBe('2 items re-ranked');
  });

  it('truncates a long product name at 42 characters', () => {
    const long = 'Sony WH-CH720N Black Wireless Bluetooth Noise Cancelling Stereo Headphones';
    const narration = narrateVote({
      direction: 'up',
      facets: votedFacets,
      movements: [movement('voted', long, 10, 2, 'up')],
      hiddenCount: 0,
      suppressed: null,
    });
    expect(narration.headline).toBe(`${long.slice(0, 42)}… moved up 8 spots`);
  });

  it('names the suppressed group on a downvote', () => {
    const suppressed: Suppression = {
      dimension: 'type',
      key: 'headphones',
      label: 'headphones',
      weight: -1.6,
    };
    const narration = narrateVote({
      direction: 'down',
      facets: votedFacets,
      movements: [],
      hiddenCount: 4,
      suppressed,
    });
    expect(narration.headline).toBe('Headphones hidden from your lists');
  });

  it('counts hidden results on a downvote without a group suppression', () => {
    const narration = narrateVote({
      direction: 'down',
      facets: votedFacets,
      movements: [],
      hiddenCount: 2,
      suppressed: null,
    });
    expect(narration.headline).toBe('Hidden from these results (2)');
    expect(narration.detail).toBe('Your other picks moved up');
  });

  it('stays honest when a downvote hid nothing in this list', () => {
    const narration = narrateVote({
      direction: 'down',
      facets: votedFacets,
      movements: [],
      hiddenCount: 0,
      suppressed: null,
    });
    expect(narration.headline).toBe('We will show fewer like this');
    expect(narration.detail).toBe('Saved to your profile');
  });
});
