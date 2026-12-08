export function isMockCheckoutSessionId(sessionId: string): boolean {
  return sessionId.startsWith('cs_test_mock');
}

export function mockCheckoutSessionDetails(sessionId: string) {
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