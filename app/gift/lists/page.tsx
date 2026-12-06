import type { Metadata } from 'next';
import GiftListsView from '@/components/GiftListsView';

export const metadata: Metadata = {
  title: 'Gift lists — Emporika',
  description:
    'Shortlists you keep while you decide: save gift ideas from a guide or from Gift Genie, add your own notes, and share a link when someone asks what to get.',
};

/**
 * Gift lists. Stored in the browser (`lib/gift-lists.ts`); a shared list
 * travels in the URL fragment of the link the shopper copies, never through
 * a server.
 */
export default function GiftListsPage() {
  return <GiftListsView />;
}
