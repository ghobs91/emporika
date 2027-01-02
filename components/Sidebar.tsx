'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Home, Heart, ShoppingBag, BadgePercent, Gift, LayoutGrid } from 'lucide-react';

const buttonBase =
  'relative w-12 h-12 rounded-2xl flex items-center justify-center transition-colors duration-200';

const idleClass =
  'text-gray-500 dark:text-gray-400 hover:bg-gray-100 hover:text-gray-900 dark:hover:bg-[#242424] dark:hover:text-white';

const activeClass =
  'bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300';

interface DockItem {
  key: string;
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  href: string;
}

/**
 * Primary navigation: a persistent left icon rail on desktop (lg+) that
 * becomes a floating liquid-glass dock at the bottom on mobile.
 */
export default function Sidebar() {
  const pathname = usePathname();

  // The rail is shared by `/` and `/search/results`, so active state has to come
  // from the route rather than being hardcoded on Home.
  const isHome = pathname === '/';
  const isDeals = pathname === '/deals';
  const isGift = pathname === '/gift';
  const isBoards = pathname === '/boards' || pathname.startsWith('/boards/');
  // The heart is the saved-search shelf, not a wishlist: it opens the tracked
  // products the shopper pinned (`lib/tracked-searches.ts`).
  const isSaved = pathname === '/saved';

  const dockItems: DockItem[] = [
    { key: 'home', label: 'Home', icon: <Home size={20} />, active: isHome, href: '/' },
    { key: 'deals', label: 'Deals', icon: <BadgePercent size={20} />, active: isDeals, href: '/deals' },
    { key: 'gift', label: 'Gifts', icon: <Gift size={20} />, active: isGift, href: '/gift' },
    { key: 'boards', label: 'Boards', icon: <LayoutGrid size={20} />, active: isBoards, href: '/boards' },
    { key: 'favorites', label: 'Saved', icon: <Heart size={20} />, active: isSaved, href: '/saved' },
  ];

  return (
    <>
      {/* Desktop left icon rail (lg+) */}
      <aside
        className="hidden lg:flex sticky top-0 h-screen w-20 shrink-0 flex-col items-center py-5 gap-1.5 border-r border-gray-200 dark:border-[#2b2b2b] bg-white dark:bg-[#131313] z-40"
        aria-label="Primary navigation"
      >
        {/* Logo */}
        <Link
          href="/"
          className="p-1 mb-5 rounded-xl hover:opacity-75 transition-opacity cursor-pointer"
          aria-label="Emporika home"
        >
          <ShoppingBag size={26} className="text-blue-500 dark:text-blue-400" />
        </Link>

        {/* Home */}
        <Link
          href="/"
          title="Home"
          aria-label="Home"
          aria-current={isHome ? 'page' : undefined}
          className={`${buttonBase} ${isHome ? activeClass : idleClass}`}
        >
          <Home size={22} />
        </Link>

        {/* Deals */}
        <Link
          href="/deals"
          title="Deals"
          aria-label="Deals"
          aria-current={isDeals ? 'page' : undefined}
          className={`${buttonBase} ${isDeals ? activeClass : idleClass}`}
        >
          <BadgePercent size={22} />
        </Link>

        {/* Gift Genie */}
        <Link
          href="/gift"
          title="Gift Genie"
          aria-label="Gift Genie"
          aria-current={isGift ? 'page' : undefined}
          className={`${buttonBase} ${isGift ? activeClass : idleClass}`}
        >
          <Gift size={22} />
        </Link>


        {/* Wishlist boards — products saved to the shopper's own boards */}
        <Link
          href="/boards"
          title="Wishlist boards"
          aria-label="Wishlist boards"
          aria-current={isBoards ? 'page' : undefined}
          className={`${buttonBase} ${isBoards ? activeClass : idleClass}`}
          data-nav-boards=""
        >
          <LayoutGrid size={22} />
        </Link>

        {/* Saved searches — tracked products */}
        <Link
          href="/saved"
          title="Saved searches"
          aria-label="Saved searches"
          aria-current={isSaved ? 'page' : undefined}
          className={`${buttonBase} ${isSaved ? activeClass : idleClass}`}
        >
          <Heart size={22} />
        </Link>

      </aside>

      {/* Mobile floating liquid-glass dock */}
      <nav
        aria-label="Primary navigation"
        className="lg:hidden fixed z-50 left-0 right-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] flex justify-center pointer-events-none"
      >
        <div className="pointer-events-auto flex items-center gap-1 px-2 py-1.5 rounded-3xl bg-gradient-to-b from-white/80 to-white/50 dark:from-white/15 dark:to-white/[0.06] backdrop-blur-xl backdrop-saturate-150 border border-white/70 dark:border-white/10 shadow-lg shadow-black/10 dark:shadow-black/40">
          {dockItems.map((item) => {
            const classes = `relative flex min-w-[3.4rem] flex-col items-center justify-center gap-1 rounded-2xl px-1.5 py-2 transition-colors duration-200 ${
              item.active
                ? 'bg-blue-500/15 text-blue-600 dark:bg-blue-500/25 dark:text-blue-300'
                : 'text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10 hover:text-gray-900 dark:hover:text-white'
            }`;

            return (
              <Link
                key={item.key}
                href={item.href}
                title={item.label}
                aria-label={item.label}
                aria-current={item.active ? 'page' : undefined}
                className={classes}
              >
                {item.icon}
                <span className="text-[10px] font-medium leading-none">{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}
