'use client';

import { useState, useEffect } from 'react';
import {
  clearCachedLocation,
  getCachedUserLocation,
  getUserLocation,
  type UserLocation,
} from '@/lib/geolocation';

interface TargetStoreInfo {
  storeId: string;
  zip: string;
}

export function useTargetStore() {
  const [storeInfo, setStoreInfo] = useState<TargetStoreInfo | null>(null);
  // Seed synchronously from localStorage so the first search fired by the
  // results route already carries the shopper's cached country and postal
  // code instead of racing the effect that resolves geolocation below.
  const [location, setLocation] = useState<UserLocation | null>(() => getCachedUserLocation());
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const initializeStore = async () => {
      try {
        setIsLoading(true);

        // Check localStorage cache first
        const cachedStoreId = localStorage.getItem('target_store_id');
        const cachedZip = localStorage.getItem('target_store_zip');
        const cachedLocation = getCachedUserLocation();

        if (cachedLocation) {
          setLocation(cachedLocation);
        }

        if (cachedStoreId && cachedZip) {
          setStoreInfo({ storeId: cachedStoreId, zip: cachedZip });
          if (!cachedLocation) {
            setLocation({ country: 'US', postalCode: cachedZip, source: 'cache' });
          }
          setIsLoading(false);
          return;
        }

        // Resolve the shopper's locality (country + postal) for shipping.
        // The cached view is synchronous and may only contain locale/timezone
        // defaults, so when no postal is known yet ask geolocation for it.
        const resolvedLocation = cachedLocation?.postalCode
          ? cachedLocation
          : await getUserLocation();
        setLocation(resolvedLocation);

        const zipCode = resolvedLocation.postalCode ?? cachedZip ?? null;

        if (zipCode) {
          // The nearest-store lookup goes through Target's Redsky host, which is
          // edge-blocked (see search/providers/availability.ts). The ZIP is still
          // the shopper's destination and drives shipping/pickup filtering for
          // every other retailer, so it must not be discarded along with it.
          const fallback = { storeId: '', zip: zipCode };

          try {
            const response = await fetch(`/api/target/nearest-store?zip=${zipCode}`);
            const data = response.ok ? await response.json() : null;

            if (data?.storeId && data?.zip) {
              const info = { storeId: data.storeId, zip: data.zip };
              setStoreInfo(info);

              // Cache the result
              localStorage.setItem('target_store_id', data.storeId);
              localStorage.setItem('target_store_zip', data.zip);
            } else {
              setStoreInfo(fallback);
            }
          } catch {
            setStoreInfo(fallback);
          }
        }
      } catch (err) {
        console.error('Error initializing Target store:', err);
        setError(err instanceof Error ? err.message : 'Failed to get store info');
      } finally {
        setIsLoading(false);
      }
    };

    initializeStore();
  }, []);

  const refreshStore = async () => {
    // Clear cache and reinitialize
    clearCachedLocation();
    setStoreInfo(null);
    setLocation(null);
    setIsLoading(true);

    try {
      const resolvedLocation = await getUserLocation();
      setLocation(resolvedLocation);

      const zipCode = resolvedLocation.postalCode ?? null;
      if (zipCode) {
        const fallback = { storeId: '', zip: zipCode };

        try {
          const response = await fetch(`/api/target/nearest-store?zip=${zipCode}`);
          const data = response.ok ? await response.json() : null;

          if (data?.storeId && data?.zip) {
            const info = { storeId: data.storeId, zip: data.zip };
            setStoreInfo(info);
            localStorage.setItem('target_store_id', data.storeId);
            localStorage.setItem('target_store_zip', data.zip);
          } else {
            setStoreInfo(fallback);
          }
        } catch {
          setStoreInfo(fallback);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh store');
    } finally {
      setIsLoading(false);
    }
  };

  return { storeInfo, location, isLoading, error, refreshStore };
}
