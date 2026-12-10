import { describe, expect, it } from 'vitest';
import { detectBrand, isKnownBrand, matchBrandInText } from '@/search/deals/brands';

describe('detectBrand', () => {
  it('matches a brand anywhere in the title as a whole token', () => {
    expect(detectBrand('Sony WH-1000XM5 Wireless Headphones')).toBe('sony');
    expect(detectBrand('Instant Pot Duo 6 Quart')).toBe('instant pot');
    expect(detectBrand('onn. 20" Soundbar')).toBe('onn');
  });

  it('does not match inside another word', () => {
    expect(detectBrand('Fresh Pineapple Chunks')).toBeUndefined();
    expect(detectBrand('Sharkbite Push Fitting')).toBeUndefined();
    expect(detectBrand('Shark Navigator Lift-Away Vacuum')).toBe('shark');
  });

  it('falls back to the merchant brand field', () => {
    expect(detectBrand('MAG6R 6-1/2" Speakers', 'Sonance')).toBe('sonance');
  });

  it('returns undefined for marketplace no-name sellers', () => {
    expect(detectBrand('PrettyCare Cordless Stick Vacuum Cleaner')).toBeUndefined();
    expect(detectBrand('KANFUAQ Cordless Vacuum Cleaner')).toBeUndefined();
  });
});

describe('matchBrandInText', () => {
  it('reports the leftmost brand, not the first one in the lexicon', () => {
    // \"threshold\" is a known brand further down the list; the product is a
    // Roborock either way.
    expect(
      matchBrandInText('Roborock Saros 20 – AdaptiLift Chassis for Smooth Threshold Climbing')
    ).toMatchObject({ brand: 'roborock', index: 0 });
    expect(matchBrandInText('Threshold Ramps for Doorways')).toMatchObject({
      brand: 'threshold',
      index: 0,
    });
  });

  it('keeps the original casing of the matched text', () => {
    expect(matchBrandInText('LEVIS 505 Regular Fit Jeans')).toMatchObject({
      brand: 'levis',
      text: 'LEVIS',
    });
  });

  it('returns undefined when nothing matches', () => {
    expect(matchBrandInText('Cordless Vacuum Cleaner')).toBeUndefined();
    expect(matchBrandInText('')).toBeUndefined();
  });
});

describe('isKnownBrand', () => {
  it('accepts exact merchant brand names', () => {
    expect(isKnownBrand('Hisense')).toBe(true);
    expect(isKnownBrand('bObsweep')).toBe(true);
  });

  it('rejects empty or unrecognised values', () => {
    expect(isKnownBrand(undefined)).toBe(false);
    expect(isKnownBrand('Yangming Trading Co')).toBe(false);
  });
});
