import { sendSystemEmail } from '@/lib/email/system/send-system-email';
import { BATCH1_TRIAL_END_PAYMENT_FAILED } from '@/lib/email/system/templates/batch-1';
import { loadAccountEmailContext } from '@/lib/email/system/triggers/batch2/account';

export async function sendTrialEndPaymentFailedEmail(input: {
  tenantId: string;
  closedOn: string;
  deletionOn: string;
  closureId: string;
  hasNumber?: boolean;
  phoneNumber?: string;
}): Promise<void> {
  const account = await loadAccountEmailContext(input.tenantId);
  if (!account.ok) {
    throw new Error(account.message);
  }

  const result = await sendSystemEmail({
    templateKey: BATCH1_TRIAL_END_PAYMENT_FAILED,
    tenantId: input.tenantId,
    to: account.account.email,
    idempotencyKey: `batch1:trial-end-payment-failed:${input.closureId}`,
    data: {
      businessName: account.account.businessName,
      closedOn: input.closedOn,
      deletionOn: input.deletionOn,
      hasNumber: input.hasNumber ? 'true' : 'false',
      phoneNumber: input.phoneNumber || '',
    },
  });
  if (!result.ok) {
    throw new Error(result.message);
  }
}