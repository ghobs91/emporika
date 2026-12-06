'use client';

import Link from 'next/link';
import { getAllCategories } from '@/types/categories';
import type { ProductCategory } from '@/types/categories';
import { Smartphone, Home, Shirt, Dumbbell, Gamepad2, type LucideIcon } from 'lucide-react';

type BrowseCategory = Exclude<ProductCategory, 'all'>;

const CATEGORY_STYLES: Record<BrowseCategory, { icon: LucideIcon; className: string }> = {
  electronics: {
    icon: Smartphone,
    className: 'bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300',
  },
  home: {
    icon: Home,
    className: 'bg-amber-100 text-amber-600 dark:bg-amber-900/40 dark:text-amber-300',
  },
  fashion: {
    icon: Shirt,
    className: 'bg-pink-100 text-pink-600 dark:bg-pink-900/40 dark:text-pink-300',
  },
  sports: {
    icon: Dumbbell,
    className: 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/40 dark:text-emerald-300',
  },
  toys: {
    icon: Gamepad2,
    className: 'bg-purple-100 text-purple-600 dark:bg-purple-900/40 dark:text-purple-300',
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
  const categories = getAllCategories().filter(
    (cat): cat is (typeof cat) & { id: BrowseCategory } => cat.id !== 'all'
  );

  return (
    <nav aria-label="Browse categories" className="-mx-4 sm:-mx-6">
      <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide snap-x snap-mandatory scroll-px-4 sm:scroll-px-6 px-4 sm:px-6 py-0.5">
        {categories.map((cat) => {
          const style = CATEGORY_STYLES[cat.id];
          const Icon = style.icon;
          const name = cleanCategoryName(cat.name);
          return (
            <Link
              key={cat.id}
              href={`/explore?category=${cat.id}`}
              className="group flex shrink-0 snap-start items-center gap-2 rounded-full border border-gray-200 bg-white py-1 pl-1 pr-3.5 text-sm font-medium text-gray-700 transition-colors hover:border-gray-400 hover:bg-gray-50 dark:border-[#3a3a3a] dark:bg-[#1d1d1d] dark:text-gray-200 dark:hover:border-gray-500 dark:hover:bg-[#242424] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
              aria-label={`Explore ${name}`}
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
