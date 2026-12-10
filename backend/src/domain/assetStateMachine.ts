import { AppError } from '../core/errors.js';

export const ASSET_STATUSES = ['available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

/** Must match the seeded asset_status_transitions table (src/db/seeds/002_reference.sql). */
export const ALLOWED_TRANSITIONS: Readonly<Record<AssetStatus, readonly AssetStatus[]>> = {
  available: ['assigned', 'reserved', 'under_repair', 'lost', 'retired'],
  assigned: ['available', 'under_repair', 'lost', 'retired'],
  reserved: ['available'],
  under_repair: ['available', 'lost', 'retired'],
  lost: ['available', 'retired'],
  retired: [],
};

export function isAssetStatus(v: unknown): v is AssetStatus {
  return typeof v === 'string' && (ASSET_STATUSES as readonly string[]).includes(v);
}

export function canTransition(from: AssetStatus, to: AssetStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** Throws 409 ILLEGAL_STATUS_TRANSITION unless from -> to is allowed. */
export function assertTransition(from: AssetStatus, to: AssetStatus): void {
  if (!canTransition(from, to)) {
    throw AppError.conflict('ILLEGAL_STATUS_TRANSITION', `Cannot change status from ${from} to ${to}`, { from, to });
  }
}
