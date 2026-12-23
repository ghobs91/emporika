import { normalizeCountryCode } from '@/search/shipping';

/**
 * Where the shopper is, as far as the browser can honestly tell us.
 *
 * `country` is always present (geolocation when granted, otherwise the locale
 * or timezone, then US as the app's historical default) so every search has a
 * locality. `postalCode` is only present when geolocation/reverse-geocoding or
 * an older cached ZIP provided one.
 */
export interface UserLocation {
  country: string;
  postalCode?: string;
  city?: string;
  region?: string;
  source: 'geolocation' | 'cache' | 'locale' | 'timezone' | 'default';
}

const LOCATION_KEY = 'user_location';

const TIMEZONE_COUNTRY: Record<string, string> = {
  'Asia/Kolkata': 'IN',
  'Asia/Calcutta': 'IN',
  'Asia/Dhaka': 'BD',
  'Asia/Karachi': 'PK',
  'Asia/Jakarta': 'ID',
  'Asia/Makassar': 'ID',
  'Asia/Jayapura': 'ID',
  'Asia/Singapore': 'SG',
  'Asia/Kuala_Lumpur': 'MY',
  'Asia/Manila': 'PH',
  'Asia/Bangkok': 'TH',
  'Asia/Ho_Chi_Minh': 'VN',
  'Asia/Saigon': 'VN',
  'Asia/Shanghai': 'CN',
  'Asia/Hong_Kong': 'HK',
  'Asia/Taipei': 'TW',
  'Asia/Tokyo': 'JP',
  'Asia/Seoul': 'KR',
  'Europe/London': 'GB',
  'Europe/Dublin': 'IE',
  'Europe/Berlin': 'DE',
  'Europe/Paris': 'FR',
  'Europe/Madrid': 'ES',
  'Europe/Rome': 'IT',
  'Europe/Amsterdam': 'NL',
  'Europe/Brussels': 'BE',
  'Europe/Vienna': 'AT',
  'Europe/Zurich': 'CH',
  'Europe/Stockholm': 'SE',
  'Europe/Oslo': 'NO',
  'Europe/Copenhagen': 'DK',
  'Europe/Helsinki': 'FI',
  'Europe/Warsaw': 'PL',
  'Europe/Lisbon': 'PT',
  'Europe/Athens': 'GR',
  'Europe/Istanbul': 'TR',
  'Australia/Sydney': 'AU',
  'Australia/Melbourne': 'AU',
  'Australia/Brisbane': 'AU',
  'Australia/Perth': 'AU',
  'Pacific/Auckland': 'NZ',
  'America/Toronto': 'CA',
  'America/Vancouver': 'CA',
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Denver': 'US',
  'America/Los_Angeles': 'US',
  'America/Phoenix': 'US',
  'America/Anchorage': 'US',
  'Pacific/Honolulu': 'US',
  'America/Mexico_City': 'MX',
  'America/Sao_Paulo': 'BR',
  'America/Argentina/Buenos_Aires': 'AR',
  'Africa/Johannesburg': 'ZA',
  'Africa/Lagos': 'NG',
  'Africa/Nairobi': 'KE',
  'Africa/Cairo': 'EG',
};

/** Country from the browser's timezone (the likeliest current locality), then its locale, then the old US default. */
export function inferLocationFromEnvironment(): UserLocation {
  if (typeof Intl !== 'undefined') {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const fromZone = timezone ? TIMEZONE_COUNTRY[timezone] : undefined;
    if (fromZone) return { country: fromZone, source: 'timezone' };
  }
  if (typeof navigator !== 'undefined') {
    const candidates = [navigator.language, ...(navigator.languages ?? [])];
    for (const locale of candidates) {
      if (!locale) continue;
      const parts = locale.split(/[-_]/);
      if (parts.length > 1) {
        const region = normalizeCountryCode(parts[parts.length - 1]);
        if (region) return { country: region, source: 'locale' };
      }
    }
  }
  return { country: 'US', source: 'default' };
}

function readStoredLocation(): UserLocation | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LOCATION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserLocation>;
      const country = normalizeCountryCode(parsed.country);
      if (country) {
        return {
          country,
          postalCode: typeof parsed.postalCode === 'string' && parsed.postalCode ? parsed.postalCode : undefined,
          city: typeof parsed.city === 'string' && parsed.city ? parsed.city : undefined,
          region: typeof parsed.region === 'string' && parsed.region ? parsed.region : undefined,
          source: 'cache',
        };
      }
    }
  } catch {
    // A corrupt cache must never break a search.
  }
  return null;
}

/**
 * Synchronous view for initial render. Falls back to locale/timezone (never
 * blocks on a geolocation prompt), so a page load can render with a locality.
 */
export function getCachedUserLocation(): UserLocation | null {
  if (typeof window === 'undefined') return null;
  const stored = readStoredLocation();
  if (stored) return stored;
  const cachedZip = localStorage.getItem('user_zip_code') || undefined;
  const env = inferLocationFromEnvironment();
  return {
    ...env,
    ...(cachedZip ? { postalCode: cachedZip } : {}),
  };
}

/**
 * Resolve the shopper's location: geolocation + reverse geocode when allowed,
 * else the cached value, else locale/timezone. Never throws.
 */
export async function getUserLocation(): Promise<UserLocation> {
  if (typeof window === 'undefined') {
    return { country: 'US', source: 'default' };
  }

  const cached = readStoredLocation();

  if (typeof navigator !== 'undefined' && navigator.geolocation) {
    try {
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          timeout: 10000,
          maximumAge: 300000,
        });
      });

      const { latitude, longitude } = position.coords;
      const response = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&zoom=18&addressdetails=1`,
        {
          headers: {
            'User-Agent': 'Emporika Shopping App',
          },
        }
      );

      if (response.ok) {
        const data = await response.json();
        const address = data.address ?? {};
        const country =
          normalizeCountryCode(address.country_code) ??
          normalizeCountryCode(address.country) ??
          cached?.country ??
          inferLocationFromEnvironment().country;
        const postalCode =
          typeof address.postcode === 'string' && address.postcode ? address.postcode : cached?.postalCode;
        const location: UserLocation = {
          country,
          postalCode,
          city: address.city || address.town || address.village || address.municipality || undefined,
          region: address.state || undefined,
          source: 'geolocation',
        };
        localStorage.setItem(LOCATION_KEY, JSON.stringify(location));
        if (postalCode) localStorage.setItem('user_zip_code', postalCode);
        return location;
      }
    } catch (error) {
      console.error('Error getting user location:', error);
    }
  }

  if (cached) return cached;

  const fallback = getCachedUserLocation() ?? inferLocationFromEnvironment();
  return fallback;
}

/**
 * Get user's ZIP/postal code from browser geolocation. Kept for existing
 * callers; new code should use `getUserLocation` so the country travels too.
 */
export async function getUserZipCode(): Promise<string | null> {
  const location = await getUserLocation();
  return location.postalCode ?? null;
}

/**
 * Get cached ZIP code from localStorage
 */
export function getCachedZipCode(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('user_zip_code');
}

/**
 * Clear cached location data
 */
export function clearCachedLocation(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('user_zip_code');
  localStorage.removeItem(LOCATION_KEY);
  localStorage.removeItem('target_store_id');
  localStorage.removeItem('target_store_zip');
}
