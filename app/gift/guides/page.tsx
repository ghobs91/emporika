import type { Metadata } from 'next';
import GiftGuidesIndex from '@/components/GiftGuidesIndex';

export const metadata: Metadata = {
  title: 'Gift guides — Emporika',
  description:
    'Hand-written gift guides with live retailer products: coffee rituals, first apartments, small shiny things, eleven-dollar upgrade gifts and more.',
};

/**
 * Guide catalogue. Static editorial data, so this page renders without any
 * network call; the products only load when a guide is opened.
 */
export default function GiftGuidesPage() {
  return <GiftGuidesIndex />;
}
