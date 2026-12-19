import { describe, expect, it } from 'vitest';
import { groundSearchArgs } from '@/lib/webllm/query-grounding';
import { searchProductsArgsSchema } from '@/lib/webllm/functiongemma';

const parseArgs = (args: Record<string, unknown>) => searchProductsArgsSchema.parse(args);

describe('groundSearchArgs', () => {
  it('drops invented color, size and limit for an unqualified product query', () => {
    const args = parseArgs({
      query: 'robot vacuum with roller mop',
      color: 'white',
      size: 'small',
      limit: 1,
      required_features: ['roller mop'],
    });

    expect(groundSearchArgs(args, 'robot vacuum with roller mop')).toEqual({
      query: 'robot vacuum with roller mop',
      required_features: ['roller mop'],
    });
  });

  it('keeps every argument the shopper actually stated', () => {
    const query = 'Nike black waterproof shoes under $80 size 10 top 5 cheapest';
    const args = parseArgs({
      query: 'Nike black waterproof shoes',
      brands: ['Nike'],
      color: 'black',
      size: '10',
      max_price: 80,
      currency: 'USD',
      limit: 5,
      sort: 'price_low_to_high',
      required_features: ['waterproof'],
    });

    expect(groundSearchArgs(args, query)).toEqual({
      query: 'Nike black waterproof shoes',
      brands: ['Nike'],
      color: 'black',
      size: '10',
      max_price: 80,
      currency: 'USD',
      limit: 5,
      sort: 'price_low_to_high',
      required_features: ['waterproof'],
    });
  });

  it('drops invented brands, features and other unsupported constraints', () => {
    const args = parseArgs({
      query: 'coffee maker',
      brands: ['DeLonghi'],
      required_features: ['stainless steel'],
      exclude_brands: ['Keurig'],
      exclusions: ['plastic'],
      min_price: 50,
      max_price: 500,
      sort: 'rating',
      free_shipping: true,
      min_rating: 4,
    });

    expect(groundSearchArgs(args, 'coffee maker')).toEqual({
      query: 'coffee maker',
    });
  });

  it('removes legacy retailer and condition fields', () => {
    const args = parseArgs({
      query: 'New Balance 327 sneakers',
      brands: ['New Balance'],
      condition: 'new',
      retailers: ['ebay'],
    });

    expect(groundSearchArgs(args, 'New Balance 327 sneakers')).toEqual({
      query: 'New Balance 327 sneakers',
      brands: ['New Balance'],
    });
  });

  it('requires a size cue for numeric sizes but allows a stated size word', () => {
    expect(
      groundSearchArgs(
        parseArgs({ query: 'robot vacuum', size: '10' }),
        'robot vacuum 10'
      )
    ).toEqual({ query: 'robot vacuum' });
    expect(
      groundSearchArgs(
        parseArgs({ query: 'robot vacuum', size: 'small' }),
        'small robot vacuum'
      )
    ).toEqual({ query: 'robot vacuum', size: 'small' });
  });
});
