import type { Metadata } from 'next';
import BoardsView from '@/components/BoardsView';

export const metadata: Metadata = {
  title: 'Wishlist boards — Emporika',
  description:
    'Personal boards of products you want to remember: bookmark anything while you shop, organise it into boards, add notes, and come back to it later.',
};

/**
 * Wishlist boards. Stored in the browser (`lib/boards.ts`); nothing here is
 * server-rendered from storage because boards never leave the device.
 */
export default function BoardsPage() {
  return <BoardsView />;
}
