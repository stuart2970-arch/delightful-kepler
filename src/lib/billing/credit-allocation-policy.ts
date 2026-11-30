import { PLAN_VOICE_PREFIX } from '@/lib/billing/credit-grant-keys';

/** Purchased one-off packs (voice/SMS) — valid for three months per Terms 3A.2 / 11.4. */
export function isPurchasedPackSectorTag(sectorTag: string | null | undefined): boolean {
  const tag = String(sectorTag || '');
  return tag.startsWith('one_off:');
}

/** Monthly plan or subscription bolt-on grant — resets each billing month (no rollover). */
export function isMonthlyAllowanceSectorTag(sectorTag: string | null | undefined): boolean {
  const tag = String(sectorTag || '');
  if (!tag) return false;
  if (tag.startsWith(PLAN_VOICE_PREFIX)) return true;
  if (tag.startsWith('invoice_addon:')) return true;
  return false;
}

export function endOfUtcMonth(isoStart: string | Date, from = new Date()): string {
  const base = isoStart instanceof Date ? isoStart : new Date(isoStart);
  const anchor = Number.isNaN(base.getTime()) ? from : base;
  const end = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 0, 23, 59, 59, 999));
  return end.toISOString();
}

export function packExpiresAt(from = new Date()): string {
  const expires = new Date(from);
  expires.setMonth(expires.getMonth() + 3);
  return expires.toISOString();
}

export function resolveAllocationExpiresAt(options?: {
  sectorTag?: string | null;
  billingPeriodStart?: string | null;
  now?: Date;
}): string {
  const now = options?.now ?? new Date();
  const sectorTag = options?.sectorTag;
  if (isPurchasedPackSectorTag(sectorTag)) {
    return packExpiresAt(now);
  }
  if (isMonthlyAllowanceSectorTag(sectorTag)) {
    return endOfUtcMonth(options?.billingPeriodStart || now.toISOString(), now);
  }
  // Legacy rows without a tag were subscription bolt-on grants — treat as monthly.
  return endOfUtcMonth(now.toISOString(), now);
}