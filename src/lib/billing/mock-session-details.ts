export function isMockCheckoutSessionId(sessionId: string): boolean {
  return sessionId.startsWith('cs_test_mock');
}

export function mockCheckoutSessionDetails(sessionId: string) {
  const isTrialMock =
    sessionId === 'cs_test_mock_trial' || sessionId.includes('_trial_');
  const isPaymentMock = sessionId.includes('_payment');
  const trialEndUnix = Math.floor(Date.now() / 1000) + 14 * 24 * 60 * 60;
  const baseMode = isPaymentMock ? 'payment' : 'subscription';

  if (isTrialMock) {
    return {
      success: true,
      amount_paid: 0,
      currency: 'GBP',
      order_id: `test_order_${sessionId}`,
      payment_status: 'paid',
      status: 'complete',
      mode: 'subscription',
      addon_catalog_id: '',
      subscription_status: 'trialing',
      trial_end_unix: trialEndUnix,
      is_trial_checkout: true,
      recurring_amount: 9.99,
    };
  }

  if (isPaymentMock) {
    return {
      success: true,
      amount_paid: 7.99,
      currency: 'GBP',
      order_id: `test_order_${sessionId}`,
      payment_status: 'unpaid',
      status: 'open',
      mode: baseMode,
      addon_catalog_id: 'sms_pack_100',
      subscription_status: null,
      is_trial_checkout: false,
      recurring_amount: null,
    };
  }

  return {
    success: true,
    amount_paid: 9.99,
    currency: 'GBP',
    order_id: `test_order_${sessionId}`,
    payment_status: 'paid',
    status: 'complete',
    mode: baseMode,
    addon_catalog_id: '',
    subscription_status: 'active',
    is_trial_checkout: false,
    recurring_amount: 9.99,
  };
}