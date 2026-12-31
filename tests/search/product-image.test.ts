import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearPageImageCache,
  fetchPageImage,
  isSafePublicHttpUrl,
  parsePageImage,
  resolvePageImage,
} from '@/lib/product-image';

afterEach(() => {
  clearPageImageCache();
});

describe('isSafePublicHttpUrl', () => {
  it('accepts ordinary public product URLs', () => {
    expect(isSafePublicHttpUrl('https://www.lowes.com/pd/x/123')).toBe(true);
    expect(isSafePublicHttpUrl('http://shop.example.co.uk/product')).toBe(true);
  });

  it('rejects non-http schemes, credentials, and local/private hosts', () => {
    expect(isSafePublicHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafePublicHttpUrl('ftp://example.com/a')).toBe(false);
    expect(isSafePublicHttpUrl('https://user:pass@example.com/a')).toBe(false);
    expect(isSafePublicHttpUrl('http://localhost:3000/api')).toBe(false);
    expect(isSafePublicHttpUrl('http://foo.local/')).toBe(false);
    expect(isSafePublicHttpUrl('http://192.168.1.9/')).toBe(false);
    expect(isSafePublicHttpUrl('http://10.0.0.1/')).toBe(false);
    expect(isSafePublicHttpUrl('http://169.254.169.254/latest')).toBe(false);
    expect(isSafePublicHttpUrl('http://127.0.0.1/')).toBe(false);
    expect(isSafePublicHttpUrl('http://[::1]/')).toBe(false);
    expect(isSafePublicHttpUrl('http://internal/')).toBe(false);
  });
});

describe('parsePageImage', () => {
  it('reads og:image regardless of attribute order or quoting style', () => {
    const html = `
      <meta content='https://cdn.example.com/photo.jpg' property='og:image'/>
      <meta property="og:title" content="Widget">
    `;
    expect(parsePageImage(html, 'https://shop.example.com/p/1')).toBe(
      'https://cdn.example.com/photo.jpg'
    );
  });

  it('resolves relative image URLs against the page URL', () => {
    const html = '<meta property="og:image" content="/media/widget.jpg">';
    expect(parsePageImage(html, 'https://shop.example.com/p/1')).toBe(
      'https://shop.example.com/media/widget.jpg'
    );
  });

  it('falls back to twitter:image when og:image is missing', () => {
    const html = '<meta name="twitter:image" content="https://cdn.example.com/tw.jpg">';
    expect(parsePageImage(html, 'https://shop.example.com/p/1')).toBe(
      'https://cdn.example.com/tw.jpg'
    );
  });

  it('skips an unusable candidate and takes the next one', () => {
    const html = `
      <meta property="og:image" content="https://shop.example.com/assets/logo.png">
      <meta property="og:image" content="https://cdn.example.com/product.jpg">
    `;
    expect(parsePageImage(html, 'https://shop.example.com/p/1')).toBe(
      'https://cdn.example.com/product.jpg'
    );
  });

  it('never returns an unsafe image URL', () => {
    const html = '<meta property="og:image" content="http://127.0.0.1/internal.png">';
    expect(parsePageImage(html, 'https://shop.example.com/p/1')).toBeUndefined();
  });
});

describe('fetchPageImage', () => {
  it('follows a public redirect and parses the destination page', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://shop.example.com/p/1') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://www.example.com/product/1' },
        });
      }
      return new Response(
        '<meta property="og:image" content="https://cdn.example.com/final.jpg">',
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }) as unknown as typeof fetch;

    await expect(
      fetchPageImage('https://shop.example.com/p/1', { fetchImpl })
    ).resolves.toBe('https://cdn.example.com/final.jpg');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('returns undefined for a blocked page', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response('Access Denied', { status: 403, headers: { 'content-type': 'text/html' } })
    ) as unknown as typeof fetch;

    await expect(
      fetchPageImage('https://www.lowes.com/pd/x/1', { fetchImpl })
    ).resolves.toBeUndefined();
  });

  it('returns undefined when the request hangs past the timeout', async () => {
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    await expect(
      fetchPageImage('https://www.bestbuy.com/site/x/1', { fetchImpl, timeoutMs: 20 })
    ).resolves.toBeUndefined();
  });
});

describe('resolvePageImage', () => {
  it('caches a lookup so repeated queries do not refetch', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response('<meta property="og:image" content="https://cdn.example.com/a.jpg">', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })
    ) as unknown as typeof fetch;

    const first = await resolvePageImage('https://shop.example.com/p/1', { fetchImpl });
    const second = await resolvePageImage('https://shop.example.com/p/1', { fetchImpl });
    expect(first).toBe('https://cdn.example.com/a.jpg');
    expect(second).toBe('https://cdn.example.com/a.jpg');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
