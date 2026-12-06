'use client';

// ── Curation glyphs ─────────────────────────────────────────────────────
//
// The guide catalogue lives in `search/gift/curations.ts` and stays free of
// React imports, so each guide carries an icon *key* and the lucide mapping
// lives here. One place to swap a glyph, and the catalogue stays unit-testable.

import {
  Bike,
  Blocks,
  BookOpen,
  Building2,
  CakeSlice,
  Camera,
  Coffee,
  CookingPot,
  Crown,
  CupSoda,
  Dices,
  Dumbbell,
  Flame,
  Gamepad2,
  Gem,
  Headphones,
  Lamp,
  Lightbulb,
  Monitor,
  Mountain,
  Palette,
  PawPrint,
  ShoppingBag,
  Sparkles,
  Sprout,
  Tent,
  Wallet,
  Watch,
  type LucideIcon,
} from 'lucide-react';
import type { CurationIcon as CurationIconKey } from '@/search/gift/curations';

const GLYPHS: Record<CurationIconKey, LucideIcon> = {
  coffee: Coffee,
  tea: CupSoda,
  cooking: CookingPot,
  baking: CakeSlice,
  grill: Flame,
  homeDecor: Lamp,
  plants: Sprout,
  desk: Monitor,
  audio: Headphones,
  gaming: Gamepad2,
  camera: Camera,
  smartHome: Lightbulb,
  beauty: Sparkles,
  bag: ShoppingBag,
  jewelry: Gem,
  watch: Watch,
  camping: Tent,
  hiking: Mountain,
  cycling: Bike,
  fitness: Dumbbell,
  crafts: Palette,
  reading: BookOpen,
  boardGames: Dices,
  pets: PawPrint,
  kidsToys: Blocks,
  apartment: Building2,
  budget: Wallet,
  luxury: Crown,
};

export default function CurationIcon({
  icon,
  size = 17,
  className,
}: {
  icon: CurationIconKey;
  size?: number;
  className?: string;
}) {
  const Glyph = GLYPHS[icon] ?? Coffee;
  return <Glyph size={size} className={className} aria-hidden focusable="false" />;
}
