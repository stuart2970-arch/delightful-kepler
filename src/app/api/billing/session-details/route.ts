import { NextResponse } from 'next/server';
import Stripe from 'stripe';

export const dynamic = 'force-dynamic';

function mockSessionDetails(sessionId: string) {
  const isTrialMock =
    sessionId === 'cs_test_mock_trial' || sessionId.includes('_trial_');
  const trialEndUnix = Math.floor(Date.now() / 1000) + 14 * 24 * 60 * 60;

  if (isTrialMock) {
    return {
      success: true,
      amount_paid: 0,
      currency: 'GBP',
      order_id: `test_order_${sessionId}`,
      payment_status: 'paid',
      status: 'complete',
      subscription_status: 'trialing',
      trial_end_unix: trialEndUnix,
      is_trial_checkout: true,
      recurring_amount: 9.99,
    };
  }

  return {
    success: true,
    amount_paid: 9.99,
    currency: 'GBP',
    order_id: `test_order_${sessionId}`,
    payment_status: 'paid',
    status: 'complete',
    subscription_status: 'active',
    is_trial_checkout: false,
    recurring_amount: 9.99,
  };
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const sessionId = searchParams.get('session_id') || searchParams.get('sessionId');

    if (!sessionId) {
      return NextResponse.json({ error: 'Missing session_id' }, { status: 400 });
    }

    const apiKey = process.env.STRIPE_SECRET_KEY;
    if (!apiKey || sessionId.startsWith('cs_test_mock')) {
      return NextResponse.json(mockSessionDetails(sessionId));
    }

    const stripe = new Stripe(apiKey, {
      apiVersion: '2023-10-16' as any,
    });

    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['subscription'],
    });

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

    return NextResponse.json({
      success: true,
      amount_paid: amountPaid,
      currency,
      order_id: orderOrSubscriptionId,
      payment_status: session.payment_status,
      status: session.status,
      plan_tier: session.metadata?.plan_tier || 'base_tier',
      selected_addons: session.metadata?.selected_addons || '',
      subscription_status: subscriptionStatus,
      trial_end_unix: trialEndUnix,
      is_trial_checkout: isTrialCheckout,
      recurring_amount: recurringAmount,
    });
  } catch (err: any) {
    console.error('[Session Details API] Error:', err);
    return NextResponse.json({ error: err.message || 'Failed to fetch session details' }, { status: 500 });
  }
}