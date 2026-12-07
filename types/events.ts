// ── Interaction events ──────────────────────────────────────────────────
//
// The wire contract for behavioural events. Everything downstream —
// co-visitation, the row bandit, offline evaluation — is derived from these
// records, so the schema is the boundary: unknown fields are rejected, strings
// are length-capped, and numbers are bounded.
//
// Events are anonymous. `sessionId` identifies a browsing session and is
// regenerated per tab; `profileId` is a durable random id in localStorage. No
// email, IP, or account identifier is part of the contract, and the server does
// not store the request's IP address alongside an event.

import { z } from 'zod';

export const EVENT_KINDS = [
  'impression',
  'click',
  'add_to_cart',
  'purchase',
  'dismiss',
] as const;

export type EventKind = (typeof EVENT_KINDS)[number];

export const EVENT_SURFACES = ['home', 'search', 'explore', 'deals', 'gift'] as const;

export type EventSurface = (typeof EVENT_SURFACES)[number];

/**
 * The product a card was showing. Carried on the event itself so a
 * recommendation can be rendered from the event log alone — the snapshot does
 * not need a second retailer call to know a title, image, or price.
 */
export const EventProductSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(300),
  /** Canonical product type slug (see search/product-type.ts). */
  type: z.string().min(1).max(64).optional(),
  brand: z.string().min(1).max(120).optional(),
  price: z.number().nonnegative().max(1_000_000).optional(),
  image: z.string().min(1).max(1200).optional(),
  url: z.string().min(1).max(2400).optional(),
  /** Retailer source id (`walmart`, `shopify`, …). */
  provider: z.string().min(1).max(40).optional(),
});

export type EventProduct = z.infer<typeof EventProductSchema>;

export const ClientEventSchema = z.object({
  /** Client-generated idempotency key. Duplicates are dropped on build. */
  id: z.string().min(8).max(64),
  kind: z.enum(EVENT_KINDS),
  /** Epoch milliseconds, client clock. */
  ts: z.number().int().positive(),
  sessionId: z.string().min(8).max(64),
  profileId: z.string().min(8).max(64).optional(),
  surface: z.enum(EVENT_SURFACES).optional(),
  /** Row the card lived in (e.g. `home:electronics`). */
  rowId: z.string().min(1).max(80).optional(),
  /** 0-based card position inside the row. */
  slot: z.number().int().min(0).max(500).optional(),
  /** Bandit arm that produced the row, for reward attribution. */
  armId: z.string().min(1).max(120).optional(),
  /** Search query, when the surface has one. Never sent for home rows. */
  query: z.string().min(1).max(300).optional(),
  product: EventProductSchema.optional(),
  /** For impressions: how many cards this event covers (usually 1). */
  count: z.number().int().min(1).max(100).optional(),
});

export type ClientEvent = z.infer<typeof ClientEventSchema>;

export const EventBatchSchema = z.object({
  events: z.array(ClientEventSchema).min(1).max(100),
});

export type EventBatch = z.infer<typeof EventBatchSchema>;

/** Batch ack returned by `POST /api/events`. */
export interface EventIngestResult {
  accepted: number;
  duplicates: number;
  rejected: number;
  driver: string;
}
