// ── Department resolution tests ─────────────────────────────────────────
//
// A home row must only contain items whose *kind* belongs to that department.
// The failure these tests pin was live: a Portland Leather tote and a CALPAK
// "Laptop Duffel Backpack" led the electronics row, because their descriptions
// (truthfully) mention a laptop compartment. A description says what a thing is
// compatible with; only the name says what it is.

import { describe, it, expect } from 'vitest';
import { groupByDepartment, resolveDepartment, ROW_DEPARTMENTS } from '@/search/department';

describe('resolveDepartment', () => {
  it('reads the product name, not the description', () => {
    expect(
      resolveDepartment({
        name: 'The Roll Top 20L — Portland Leather',
        description: 'Fits up to a 16-inch laptop, with a padded iPad sleeve and charger pocket.',
      })
    ).toBe('fashion');
  });

  it('does not let a carrier inherit the device it carries', () => {
    expect(resolveDepartment({ name: 'Terra 26L Laptop Duffel Backpack' })).toBe('fashion');
    expect(resolveDepartment({ name: 'Dell XPS 13 Laptop' })).toBe('electronics');
  });

  it('places ordinary products in their department', () => {
    expect(resolveDepartment({ name: 'LG 55" Class C4 OLED evo 4K Smart TV' })).toBe('electronics');
    expect(resolveDepartment({ name: 'All-Clad D3 Stainless 10-Piece Cookware Set' })).toBe('home');
    expect(resolveDepartment({ name: 'Manduka PRO Yoga Mat 6mm' })).toBe('sports');
    expect(resolveDepartment({ name: 'LEGO Icons Bonsai Tree 10281' })).toBe('toys');
  });

  it('accepts a retailer category slug as a last resort', () => {
    // Real Shopify/retailer shelf names for products whose names carry no kind.
    expect(resolveDepartment({ name: 'Mystery Item 42', category: 'home-and-kitchen' })).toBe('home');
    expect(resolveDepartment({ name: 'Mystery Item 43', category: 'sporting-goods > yoga' })).toBe('sports');
  });

  it('still refuses a slug it does not recognise', () => {
    expect(resolveDepartment({ name: 'Mystery Item 44', category: 'housewares' })).toBe('all');
  });

  it('returns all when the taxonomy cannot name the product', () => {
    expect(resolveDepartment({ name: 'Zzqx Pro Gadget' })).toBe('all');
  });
});

describe('groupByDepartment', () => {
  const items = [
    { id: 'tv', name: 'Samsung 65" Class U8000H Crystal UHD 4K Smart TV' },
    { id: 'tote', name: 'The Transport Tote — Portland Leather', description: 'Holds a 13-inch laptop.' },
    { id: 'mat', name: 'Manduka PRO Yoga Mat 6mm' },
    { id: 'weird', name: 'Zzqx Pro Gadget' },
  ];

  it('buckets items by department and collects the unresolved', () => {
    const { groups, unresolved } = groupByDepartment(items);

    expect(groups.electronics.map((item) => item.id)).toEqual(['tv']);
    expect(groups.fashion.map((item) => item.id)).toEqual(['tote']);
    expect(groups.sports.map((item) => item.id)).toEqual(['mat']);
    expect(unresolved.map((item) => item.id)).toEqual(['weird']);
  });

  it('always returns every row department, even when empty', () => {
    const { groups } = groupByDepartment([]);
    expect(Object.keys(groups).sort()).toEqual([...ROW_DEPARTMENTS].sort());
    for (const department of ROW_DEPARTMENTS) expect(groups[department]).toEqual([]);
  });
});
