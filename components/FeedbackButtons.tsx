'use client';

// ── Shopper taste votes ─────────────────────────────────────────────────
//
// The one control that makes learning visible: a vote immediately re-ranks the
// list the shopper is looking at (see lib/taste/rerank.ts) and is remembered
// across queries. Clicking the same thumb again undoes it, which is why the
// control is a toggle rather than a radio pair.
//
// Two layouts, one behaviour:
//   `bar`     — two equal pills spanning the bottom of a product card. This is
//               the default on every card surface, so the control reads as part
//               of the card rather than an accessory floating under the price.
//   `compact` — the icon pair alone, for tight rows (detail sheets, carousels
//               of thumbnails) where a full-width bar would be out of scale.
//
// The burst is decorative only — the accessible state is `aria-pressed`, and
// every animation is disabled under `prefers-reduced-motion`.

import { useCallback, useEffect, useRef, useState } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useTaste } from '@/hooks/useTaste';
import type { TasteFacets } from '@/lib/taste/ledger';

export interface FeedbackButtonsProps {
  facets: TasteFacets;
  /** `bar` (default): equal pills across the card foot. `compact`: icons only. */
  variant?: 'bar' | 'compact';
  className?: string;
  onVote?: (direction: 'up' | 'down', facets: TasteFacets) => void;
}

const BURST_MS = 650;

export default function FeedbackButtons({
  facets,
  variant = 'bar',
  className = '',
  onVote,
}: FeedbackButtonsProps) {
  const { isVoted, vote, undo } = useTaste();
  const current = isVoted(facets.productId);
  const [burst, setBurst] = useState<{ direction: 'up' | 'down'; key: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bar = variant === 'bar';

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const handle = useCallback(
    (direction: 'up' | 'down') => {
      const value = direction === 'up' ? 1 : -1;
      if (current === value) {
        undo(facets);
        setBurst(null);
        return;
      }
      vote(facets, direction);
      onVote?.(direction, facets);
      setBurst({ direction, key: Date.now() });
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setBurst(null), BURST_MS);
    },
    [current, facets, onVote, undo, vote]
  );

  const up = current === 1;
  const down = current === -1;

  return (
    <div
      className={[
        bar ? 'grid w-full grid-cols-2 gap-1.5' : 'flex items-center gap-1.5',
        className,
      ].join(' ')}
    >
      <div className="relative">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            handle('up');
          }}
          aria-pressed={up}
          data-taste-thumb="up"
          aria-label={
            up
              ? `Undo "more like this" for ${facets.label ?? facets.productId}`
              : `More like ${facets.label ?? 'this'}`
          }
          title={up ? 'Undo — remove this signal' : 'More like this'}
          className={[
            'group relative inline-flex items-center justify-center gap-1.5 rounded-full border transition-all duration-200',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60',
            bar ? 'h-8 w-full text-[11.5px] font-medium' : 'h-8 w-8',
            up
              ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shadow-[0_0_0_3px_rgba(16,185,129,0.12)]'
              : 'border-zinc-200/80 bg-white/70 text-zinc-500 hover:border-emerald-400 hover:text-emerald-600 dark:border-zinc-700/80 dark:bg-zinc-900/60 dark:text-zinc-400 dark:hover:border-emerald-500 dark:hover:text-emerald-400',
          ].join(' ')}
        >
          <ThumbsUp
            size={bar ? 13 : 14}
            strokeWidth={2.2}
            className={`shrink-0 transition-transform duration-300 ${up ? '-translate-y-px scale-110' : 'group-hover:-translate-y-px group-active:scale-90'}`}
          />
          {bar && <span>{up ? 'Liked' : 'Like'}</span>}
        </button>
        {burst?.direction === 'up' && <Burst key={burst.key} tone="up" />}
      </div>

      <div className="relative">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            handle('down');
          }}
          aria-pressed={down}
          data-taste-thumb="down"
          aria-label={
            down
              ? `Undo "not for me" for ${facets.label ?? facets.productId}`
              : `Not for me: ${facets.label ?? 'this'}`
          }
          title={down ? 'Undo — remove this signal' : 'Not for me'}
          className={[
            'group relative inline-flex items-center justify-center gap-1.5 rounded-full border transition-all duration-200',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/60',
            bar ? 'h-8 w-full text-[11.5px] font-medium' : 'h-8 w-8',
            down
              ? 'border-rose-500/70 bg-rose-500/15 text-rose-600 dark:text-rose-400 shadow-[0_0_0_3px_rgba(244,63,94,0.12)]'
              : 'border-zinc-200/80 bg-white/70 text-zinc-500 hover:border-rose-400 hover:text-rose-600 dark:border-zinc-700/80 dark:bg-zinc-900/60 dark:text-zinc-400 dark:hover:border-rose-500 dark:hover:text-rose-400',
          ].join(' ')}
        >
          <ThumbsDown
            size={bar ? 13 : 14}
            strokeWidth={2.2}
            className={`shrink-0 transition-transform duration-300 ${down ? 'translate-y-px scale-110' : 'group-hover:translate-y-px group-active:scale-90'}`}
          />
          {bar && <span>{down ? 'Hidden' : 'Hide'}</span>}
        </button>
        {burst?.direction === 'down' && <Burst key={burst.key} tone="down" />}
      </div>
    </div>
  );
}

/** Eight dots thrown outward, purely decorative. */
function Burst({ tone }: { tone: 'up' | 'down' }) {
  const dots = Array.from({ length: 8 }, (_, index) => index);
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 motion-reduce:hidden">
      {dots.map((index) => (
        <span
          key={index}
          className={`taste-burst absolute left-1/2 top-1/2 h-1.5 w-1.5 rounded-full ${
            tone === 'up' ? 'bg-emerald-400' : 'bg-rose-400'
          }`}
          style={{ '--burst-angle': `${index * 45}deg`, '--burst-distance': '18px' } as React.CSSProperties}
        />
      ))}
    </span>
  );
}
