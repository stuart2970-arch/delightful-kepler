/** Meta customer-service window: free-form replies for 24 hours after the customer's last message. */
export const WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export const WHATSAPP_OUTSIDE_WINDOW_TEMPLATE = 'booking_link';

/**
 * Parses a Meta webhook timestamp (unix seconds, as a string or number).
 * Falls back to `now` when the value is missing or invalid.
 */
export function parseWhatsAppInboundAt(
  raw: unknown,
  now: Date = new Date(),
): Date {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const parsed = new Date(ms);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNumber = Number(raw.trim());
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return parseWhatsAppInboundAt(asNumber, now);
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return now;
}

export function isWithinWhatsAppCustomerServiceWindow(
  lastInboundAt: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!lastInboundAt) return false;
  const inboundMs =
    lastInboundAt instanceof Date ? lastInboundAt.getTime() : Date.parse(String(lastInboundAt));
  if (Number.isNaN(inboundMs)) return false;
  return now.getTime() - inboundMs < WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS;
}
