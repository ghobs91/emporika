import { notFound } from 'next/navigation';
import CategoryPopularClient from './CategoryPopularClient';
import {
  POPULAR_CATEGORIES,
  getPopularCategoryConfig,
  isPopularCategory,
} from '@/types/categories';

export const dynamic = 'force-dynamic';

function cleanCategoryName(name: string): string {
  return name.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '').trim();
}

export function generateStaticParams() {
  return POPULAR_CATEGORIES.map((category) => ({ category }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ category: string }>;
}) {
  const { category } = await params;
  if (!isPopularCategory(category)) {
    return { title: 'Category — Emporika' };
  }
  return {
    title: `Popular ${cleanCategoryName(getPopularCategoryConfig(category).name)} — Emporika`,
  };
}

export default async function CategoryPage({
  params,
}: {
  params: Promise<{ category: string }>;
}) {
  const { category } = await params;
  if (!isPopularCategory(category)) notFound();
  return <CategoryPopularClient category={category} />;
}
