// ── Product-page image fallback ─────────────────────────────────────────
//
// Some catalog feeds ship without product media (measured live on Shopify's
// Global Catalog external brands: Lowe's and The Home Depot rows came back
// with `media: []`). Before a card gives up and renders its grey placeholder,
// we make one bounded, cached request to the merchant's product page and read
// its Open Graph image. Deliberately best-effort: blocked, challenged or slow
// pages simply return undefined, never an error or an invented image.

export interface PageImageOptions {
  timeoutMs?: number;
  maxHtmlBytes?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 2_000;
const DEFAULT_MAX_HTML_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const POSITIVE_TTL_MS = 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml',
  'Accept-Language': 'en-US,en;q=0.9',
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
      if (entity[0] === '#') {
        const code =
          entity[1].toLowerCase() === 'x'
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10);
        if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
          try {
            return String.fromCodePoint(code);
          } catch {
            return match;
          }
        }
        return match;
      }
      return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
    });
}

/**
 * Parse a tag's attributes without assuming attribute order or quoting style.
 * Merchant pages emit `content` before `property`, single quotes, and
 * occasionally unquoted values.
 */
function tagAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(tag)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeHtmlEntities(value).trim();
  }
  return attrs;
}

function metaContents(html: string, key: string): string[] {
  const values: string[] = [];
  const tagRe = /<meta\b[^>]*>/gi;
  let tag: RegExpExecArray | null;
  while ((tag = tagRe.exec(html)) !== null) {
    const attrs = tagAttributes(tag[0]);
    const name = (attrs.property ?? attrs.name ?? '').toLowerCase();
    if (name === key.toLowerCase() && attrs.content) {
      values.push(attrs.content);
    }
  }
  return values;
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIpv6(host: string): boolean {
  const h = host.toLowerCase();
  if (h === '::' || h === '::1') return true;
  if (h.startsWith('fc') || h.startsWith('fd')) return true;
  if (/^fe[89ab]/.test(h)) return true;
  if (h.startsWith('ff')) return true;
  // IPv4-mapped address: ::ffff:10.0.0.1
  const mapped = /^::ffff:(.+)$/.exec(h);
  if (mapped) return isPrivateIpv4(mapped[1]);
  return false;
}

/**
 * Reject non-HTTP schemes, credentials and obviously local/private hosts.
 * The URLs come from a catalog feed, but the server must still never be used
 * as an open proxy into a private network.
 */
export function isSafePublicHttpUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;

  const rawHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!rawHost) return false;
  if (
    rawHost === 'localhost' ||
    rawHost.endsWith('.localhost') ||
    rawHost.endsWith('.local') ||
    rawHost.endsWith('.internal')
  ) {
    return false;
  }

  const ipv6 = rawHost.startsWith('[') && rawHost.endsWith(']');
  const host = ipv6 ? rawHost.slice(1, -1) : rawHost;
  if (ipv6 || host.includes(':')) return !isPrivateIpv6(host);
  if (/^\d+(?:\.\d+){3}$/.test(host)) return !isPrivateIpv4(host);
  // A bare single-label host is always local in practice.
  return host.includes('.');
}

function isUsableImageUrl(value: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  if (!isSafePublicHttpUrl(parsed.toString())) return undefined;
  const path = parsed.pathname.toLowerCase();
  if (/(?:^|[/_.-])(?:logo|favicon|sprite|spacer|placeholder|blank)(?:[/_.-]|$)/.test(path)) {
    return undefined;
  }
  return parsed.toString();
}

/**
 * Read the first usable Open Graph / Twitter image from a product page.
 * Relative references are resolved against the final page URL.
 */
export function parsePageImage(html: string, pageUrl: string): string | undefined {
  const keys = [
    'og:image:secure_url',
    'og:image',
    'og:image:url',
    'twitter:image',
    'twitter:image:src',
  ];
  for (const key of keys) {
    for (const raw of metaContents(html, key)) {
      try {
        const resolved = new URL(raw, pageUrl).toString();
        const usable = isUsableImageUrl(resolved);
        if (usable) return usable;
      } catch {
        // Ignore a malformed candidate and try the next one.
      }
    }
  }
  return undefined;
}

async function readTextCapped(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return (await response.text()).slice(0, maxBytes);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.slice(0, remaining));
        total += remaining;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Fetch a product page and return its product image, or undefined when the
 * page blocks us, times out, redirects outside the public web, or has no
 * usable image metadata.
 */
export async function fetchPageImage(
  pageUrl: string,
  options: PageImageOptions = {}
): Promise<string | undefined> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxHtmlBytes = options.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(undefined);
    }, timeoutMs);
  });

  const run = async (): Promise<string | undefined> => {
    let current = pageUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isSafePublicHttpUrl(current)) return undefined;
      const response = await fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: BROWSER_HEADERS,
      });

      if (isRedirect(response.status)) {
        const location = response.headers.get('location');
        try {
          await response.body?.cancel();
        } catch {
          // The redirect body is irrelevant.
        }
        if (!location) return undefined;
        try {
          current = new URL(location, current).toString();
        } catch {
          return undefined;
        }
        continue;
      }

      if (!response.ok) {
        try {
          await response.body?.cancel();
        } catch {
          // Ignore cleanup failures on a rejected page.
        }
        return undefined;
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (contentType && !/text\/html|application\/xhtml/i.test(contentType)) {
        try {
          await response.body?.cancel();
        } catch {
          // Ignore cleanup failures on a non-HTML response.
        }
        return undefined;
      }

      const html = await readTextCapped(response, maxHtmlBytes);
      return parsePageImage(html, current);
    }
    return undefined;
  };

  try {
    return await Promise.race([run(), timeout]);
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface CachedPageImage {
  image: string | undefined;
  expiresAt: number;
}

const imageCache = new Map<string, CachedPageImage>();
const inFlight = new Map<string, Promise<string | undefined>>();

/** Test seam: drop all cached lookups. */
export function clearPageImageCache(): void {
  imageCache.clear();
  inFlight.clear();
}

/**
 * Cached version of `fetchPageImage`. Repeated queries and the same merchant
 * URL across results share one fetch; negative answers are cached briefly so
 * a blocked host does not get hammered on every search.
 */
export async function resolvePageImage(
  pageUrl: string,
  options: PageImageOptions = {}
): Promise<string | undefined> {
  let key: string;
  try {
    const parsed = new URL(pageUrl);
    if (!isSafePublicHttpUrl(parsed.toString())) return undefined;
    parsed.hash = '';
    key = parsed.toString();
  } catch {
    return undefined;
  }

  const now = Date.now();
  const cached = imageCache.get(key);
  if (cached && cached.expiresAt > now) {
    imageCache.delete(key);
    imageCache.set(key, cached);
    return cached.image;
  }
  if (cached) imageCache.delete(key);

  const pending = inFlight.get(key);
  if (pending) return pending;

  const lookup = fetchPageImage(key, options)
    .then((image) => {
      imageCache.set(key, {
        image,
        expiresAt: Date.now() + (image ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
      });
      while (imageCache.size > CACHE_MAX_ENTRIES) {
        const oldest = imageCache.keys().next().value;
        if (oldest === undefined) break;
        imageCache.delete(oldest);
      }
      return image;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, lookup);
  return lookup;
}
