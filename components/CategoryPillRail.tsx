'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  POPULAR_CATEGORIES,
  getPopularCategoryConfig,
} from '@/types/categories';
import type { PopularCategory } from '@/types/categories';
import {
  Smartphone,
  Home,
  Dumbbell,
  Gamepad2,
  HeartPulse,
  Baby,
  BookOpen,
  BadgePercent,
  type LucideIcon,
} from 'lucide-react';

export const CATEGORY_STYLES: Record<PopularCategory, { icon: LucideIcon; className: string }> = {
  electronics: {
    icon: Smartphone,
    className: 'bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300',
  },
  home: {
    icon: Home,
    className: 'bg-amber-100 text-amber-600 dark:bg-amber-900/40 dark:text-amber-300',
  },
  sports: {
    icon: Dumbbell,
    className: 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/40 dark:text-emerald-300',
  },
  toys: {
    icon: Gamepad2,
    className: 'bg-purple-100 text-purple-600 dark:bg-purple-900/40 dark:text-purple-300',
  },
  'health-beauty': {
    icon: HeartPulse,
    className: 'bg-rose-100 text-rose-600 dark:bg-rose-900/40 dark:text-rose-300',
  },
  baby: {
    icon: Baby,
    className: 'bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300',
  },
  'books-music-movies': {
    icon: BookOpen,
    className: 'bg-orange-100 text-orange-600 dark:bg-orange-900/40 dark:text-orange-300',
  },
};

/** Strip the leading emoji from category names (e.g. "📱 Electronics" → "Electronics"). */
function cleanCategoryName(name: string): string {
  return name.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '').trim();
}

/**
 * Horizontal, swipeable rail of category pills (shop.app-style).
 *
 * Rendered inside the sticky header, directly under the search row, so it
 * stays pinned while the page scrolls. Every pill is a fixed-width snap point
 * inside a single scrolling row: narrow viewports swipe through it, wide ones
 * show the whole set. The scrollbar is hidden on all breakpoints.
 */
export default function CategoryPillRail() {
  const pathname = usePathname();
  // Front-page popular categories: the four Best Buy/eBay/Walmart shelves,
  // plus Walmart+eBay-only Health & Beauty, Baby and Books/Music/Movies.
  // Fashion remains absent because Best Buy has no apparel taxonomy.
  const categories = POPULAR_CATEGORIES.map((id) => getPopularCategoryConfig(id));

  return (
    <nav aria-label="Browse categories" className="-mx-4 sm:-mx-6">
      <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide snap-x snap-mandatory scroll-px-4 sm:scroll-px-6 px-4 sm:px-6 py-0.5">
        <Link
          href="/deals"
          className={`group flex shrink-0 snap-start items-center gap-2 rounded-full border py-1 pl-1 pr-3.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 ${
            pathname === '/deals'
              ? 'border-red-300 bg-red-50 text-red-700 dark:border-red-700 dark:bg-red-900/30 dark:text-red-200'
              : 'border-gray-200 bg-white text-gray-700 hover:border-gray-400 hover:bg-gray-50 dark:border-[#3a3a3a] dark:bg-[#1d1d1d] dark:text-gray-200 dark:hover:border-gray-500 dark:hover:bg-[#242424]'
          }`}
          aria-label="Deals"
          aria-current={pathname === '/deals' ? 'page' : undefined}
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-red-100 text-red-600 transition-transform duration-200 group-hover:scale-105 group-active:scale-95 dark:bg-red-900/40 dark:text-red-300">
            <BadgePercent size={16} strokeWidth={2} />
          </span>
          <span className="whitespace-nowrap">Deals</span>
        </Link>
        {categories.map((cat) => {
          const style = CATEGORY_STYLES[cat.id];
          const Icon = style.icon;
          const name = cleanCategoryName(cat.name);
          return (
            <Link
              key={cat.id}
              href={`/category/${cat.id}`}
              className="group flex shrink-0 snap-start items-center gap-2 rounded-full border border-gray-200 bg-white py-1 pl-1 pr-3.5 text-sm font-medium text-gray-700 transition-colors hover:border-gray-400 hover:bg-gray-50 dark:border-[#3a3a3a] dark:bg-[#1d1d1d] dark:text-gray-200 dark:hover:border-gray-500 dark:hover:bg-[#242424] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
              aria-label={`Popular ${name}`}
            >
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-full transition-transform duration-200 group-hover:scale-105 group-active:scale-95 ${style.className}`}
              >
                <Icon size={16} strokeWidth={2} />
              </span>
              <span className="whitespace-nowrap">{name}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
