'use client';

// ── FLIP reordering ────────────────────────────────────────────────────
//
// When a vote re-ranks a list, the items must be *seen* moving, not blink into
// new places. Classic FLIP: remember every card's rect, let React commit the
// new order, then animate each card from its old offset to zero.
//
// The Web Animations API is used directly (no dependency, no re-render per
// frame). Elements are found by `data-flip-id`, so any list that wants the
// effect only has to tag its children.

import { useLayoutEffect, useRef } from 'react';

const DURATION_MS = 520;
const EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

export function useReorderAnimation<T extends HTMLElement = HTMLDivElement>(
  signature: string
) {
  const containerRef = useRef<T | null>(null);
  const previous = useRef(new Map<string, DOMRect>());

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const next = new Map<string, DOMRect>();
    const nodes = container.querySelectorAll<HTMLElement>('[data-flip-id]');
    nodes.forEach((node) => {
      const id = node.dataset.flipId;
      if (!id) return;
      const rect = node.getBoundingClientRect();
      next.set(id, rect);
      if (reduceMotion) return;
      const before = previous.current.get(id);
      if (!before) return;
      const dx = before.left - rect.left;
      const dy = before.top - rect.top;
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      node.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
        { duration: DURATION_MS, easing: EASING }
      );
    });

    previous.current = next;
  }, [signature]);

  return containerRef;
}

/** Identity string for a list: the ordered ids, joined. */
export function flipSignature(ids: readonly string[]): string {
  return ids.join('|');
}
