import { NextResponse } from 'next/server';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { requireUser } from '@/lib/auth/require-superadmin';
import { resolveAppEnv } from '@/lib/env/live-supabase-guard';
import {
  isMockCheckoutSessionId,
  mockCheckoutSessionDetails,
} from '@/lib/billing/mock-session-details';

export const dynamic = 'force-dynamic';

async function loadProfileTenantId(userId: string): Promise<string | null> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) return null;

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin
    .from('profiles')
    .select('tenant_id')
    .eq('id', userId)
    .maybeSingle();
  if (error || !data?.tenant_id) return null;
  return String(data.tenant_id);
}

export async function GET(req: Request) {
  try {
    const auth = await requireUser(req);
    if (!auth.ok) {
      return auth.response;
    }

    const { searchParams } = new URL(req.url);
    const sessionId = searchParams.get('session_id') || searchParams.get('sessionId');

    if (!sessionId) {
      return NextResponse.json({ error: 'Missing session_id' }, { status: 400 });
    }

    if (
      sessionId.includes('{CHECKOUT_SESSION_ID}')
      || sessionId.includes('%7B')
      || sessionId.includes('%7b')
    ) {
      return NextResponse.json({ error: 'Invalid session_id' }, { status: 400 });
    }

    if (isMockCheckoutSessionId(sessionId)) {
      if (resolveAppEnv(process.env) === 'production') {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
      }
      return NextResponse.json(mockCheckoutSessionDetails(sessionId));
    }

    const apiKey = process.env.STRIPE_SECRET_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'Billing is not configured' }, { status: 503 });
    }

    const stripe = new Stripe(apiKey, {
      apiVersion: '2023-10-16' as any,
    });

    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['subscription'],
    });

    const sessionTenantId = (session.metadata?.tenant_id || '').trim();
    const userTenantId = await loadProfileTenantId(auth.userId);
    if (!userTenantId || !sessionTenantId || sessionTenantId !== userTenantId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const amountPaid =
      typeof session.amount_total === 'number' ? session.amount_total / 100 : 0;
    const currency = (session.currency || 'GBP').toUpperCase();

    const subscription =
      session.subscription && typeof session.subscription === 'object'
        ? (session.subscription as Stripe.Subscription)
        : null;
    const subscriptionStatus = subscription?.status ?? null;
    const trialEndUnix = subscription?.trial_end ?? null;

    let orderOrSubscriptionId = '';
    if (typeof session.subscription === 'string') {
      orderOrSubscriptionId = session.subscription;
    } else if (subscription?.id) {
      orderOrSubscriptionId = subscription.id;
    } else if (typeof session.payment_intent === 'string') {
      orderOrSubscriptionId = session.payment_intent;
    } else if (session.payment_intent && typeof (session.payment_intent as any).id === 'string') {
      orderOrSubscriptionId = (session.payment_intent as any).id;
    } else {
      orderOrSubscriptionId = session.id;
    }

    const recurringAmount =
      subscription?.items?.data?.[0]?.price?.unit_amount != null
        ? subscription.items.data[0].price.unit_amount / 100
        : amountPaid > 0
          ? amountPaid
          : null;

    const isTrialCheckout =
      amountPaid === 0 &&
      (subscriptionStatus === 'trialing' || trialEndUnix != null);

    const checkoutMode = session.mode === 'payment' ? 'payment' : 'subscription';

    return NextResponse.json({
      success: true,
      amount_paid: amountPaid,
      currency,
      order_id: orderOrSubscriptionId,
      payment_status: session.payment_status,
      status: session.status,
      mode: checkoutMode,
      addon_catalog_id: session.metadata?.addon_catalog_id || '',
      plan_tier: session.metadata?.plan_tier || 'base_tier',
      selected_addons: session.metadata?.selected_addons || '',
      subscription_status: subscriptionStatus,
      trial_end_unix: trialEndUnix,
      is_trial_checkout: isTrialCheckout,
      recurring_amount: recurringAmount,
    });
  } catch (err: unknown) {
    const code = typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: string }).code)
      : '';
    const message = err instanceof Error ? err.message : 'Failed to fetch session details';
    console.error('[Session Details API] Error:', err);
    if (code === 'resource_missing' || /no such checkout\.session/i.test(message)) {
      return NextResponse.json({ error: 'Checkout session not found' }, { status: 404 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}