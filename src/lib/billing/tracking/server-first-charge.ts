/**
 * Server-side Meta CAPI / GA4 Measurement Protocol for the first paid subscription_cycle
 * invoice (STYL-450). Disabled until advertising consent is persisted per tenant — do not
 * invent a schema here.
 */

export type ServerFirstChargeInput = {
  tenantId: string;
  invoiceId: string;
  amountPaidPence: number;
  currency: string;
  billingReason: string;
};

export type ServerFirstChargeResult = {
  sent: boolean;
  reason: string;
};

async function readAdvertisingConsentForTenant(_tenantId: string): Promise<boolean> {
  return false;
}

async function sendMetaCapiPurchase(input: {
  eventId: string;
  value: number;
  currency: string;
}): Promise<boolean> {
  const pixelId = (process.env.META_PIXEL_ID || process.env.NEXT_PUBLIC_FB_PIXEL_ID || '').trim();
  const accessToken = (process.env.META_CAPI_ACCESS_TOKEN || '').trim();
  if (!pixelId || !accessToken) {
    console.warn('[analytics] Meta CAPI Purchase skipped (missing META_PIXEL_ID or META_CAPI_ACCESS_TOKEN)');
    return false;
  }

  const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(accessToken)}`;
  const body = {
    data: [
      {
        event_name: 'Purchase',
        event_time: Math.floor(Date.now() / 1000),
        event_id: input.eventId,
        action_source: 'website',
        custom_data: {
          currency: input.currency,
          value: input.value,
        },
      },
    ],
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    console.warn('[analytics] Meta CAPI Purchase request failed', { status: res.status });
    return false;
  }
  return true;
}

async function sendGa4MeasurementProtocolPurchase(input: {
  transactionId: string;
  value: number;
  currency: string;
}): Promise<boolean> {
  const measurementId = (process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || '').trim();
  const apiSecret = (process.env.GA4_API_SECRET || '').trim();
  if (!measurementId || !apiSecret) {
    console.warn('[analytics] GA4 MP purchase skipped (missing NEXT_PUBLIC_GA_MEASUREMENT_ID or GA4_API_SECRET)');
    return false;
  }

  const url = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;
  const body = {
    client_id: input.transactionId,
    events: [
      {
        name: 'purchase',
        params: {
          transaction_id: input.transactionId,
          value: input.value,
          currency: input.currency,
        },
      },
    ],
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    console.warn('[analytics] GA4 MP purchase request failed', { status: res.status });
    return false;
  }
  return true;
}

/**
 * event_id / transaction_id = Stripe invoice id (no pur_ prefix) so it can match client Purchase dedupe.
 */
export async function maybeSendServerFirstChargeConversion(
  input: ServerFirstChargeInput,
): Promise<ServerFirstChargeResult> {
  if (input.billingReason !== 'subscription_cycle') {
    return { sent: false, reason: 'not_subscription_cycle' };
  }
  if (!input.invoiceId || input.amountPaidPence <= 0) {
    return { sent: false, reason: 'not_paid_invoice' };
  }

  const hasConsent = await readAdvertisingConsentForTenant(input.tenantId);
  if (!hasConsent) {
    return { sent: false, reason: 'no_consent_record' };
  }

  const value = input.amountPaidPence / 100;
  const currency = (input.currency || 'GBP').toUpperCase();
  const eventId = input.invoiceId;

  const metaSent = await sendMetaCapiPurchase({ eventId, value, currency });
  const gaSent = await sendGa4MeasurementProtocolPurchase({
    transactionId: eventId,
    value,
    currency,
  });

  if (!metaSent && !gaSent) {
    return { sent: false, reason: 'providers_unconfigured_or_failed' };
  }
  return { sent: true, reason: 'ok' };
}