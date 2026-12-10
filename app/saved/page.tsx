import type { Metadata } from 'next';
import SavedSearchesView from '@/components/SavedSearchesView';

export const metadata: Metadata = {
  title: 'Saved searches — Emporika',
  description:
    'Every search you track: the query, the filters that made it yours, and the matches it last found. Stored in this browser.',
};

/**
 * Saved searches (the dock's heart). Reads the same tracked-search store the
 * home page rows use; nothing here is server-rendered from storage, because
 * tracked searches live only in the shopper's browser.
 */
export default function SavedSearchesPage() {
  return <SavedSearchesView />;
}
