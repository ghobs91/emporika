import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import GiftCuration from '@/components/GiftCuration';
import { CURATIONS, curationBySlug } from '@/search/gift/curations';

/**
 * A single gift guide. The slug is the only addressable identity: the guide's
 * editorial copy is static, and everything below it is fetched live by the
 * client component, so the shell stays cacheable while the products stay fresh.
 */
export function generateStaticParams() {
  return CURATIONS.map((curation) => ({ slug: curation.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const curation = curationBySlug(slug);
  if (!curation) return { title: 'Gift guide not found — Emporika' };

  return {
    title: `${curation.title} — Emporika gift guides`,
    description: `${curation.deck} ${curation.editorial}`.slice(0, 300),
  };
}

export default async function GiftGuidePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const curation = curationBySlug(slug);
  if (!curation) notFound();

  return <GiftCuration curation={curation} />;
}
