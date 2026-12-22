import { sendSystemEmail } from '@/lib/email/system/send-system-email';
import {
  WHATSAPP_ALLOWANCE_RUNOUT,
  WHATSAPP_ALLOWANCE_WARNING,
  WHATSAPP_MESSAGE_TAKEN,
} from '@/lib/email/system/templates/whatsapp';
import { loadAccountEmailContext } from '@/lib/email/system/triggers/batch2/account';
import { londonBillingMonth } from '@/lib/sms/sms-runout';
import {
  loadTenantWhatsAppAllowance,
  WHATSAPP_USAGE_FEATURE_ID,
  type WhatsAppAllowanceBalance,
} from '@/lib/whatsapp/whatsapp-allowance';
import { USAGE_ALERT_WARNING_PERCENT } from '@/lib/usage-alerts';

type LedgerClient = { from: (table: string) => any };

export const WHATSAPP_RUNOUT_CUSTOMER_REPLY =
  "Thanks, we've passed your message to the salon. They will get back to you.";

export function whatsappPeriodKey(allocated: number, now = new Date()): string {
  return `${londonBillingMonth(now)}:${Math.max(0, Math.floor(Number(allocated) || 0))}`;
}

export function whatsappThresholdIdempotencyKey(input: {
  level: 'warning' | 'limit';
  tenantId: string;
  periodKey: string;
}): string {
  return `usage:${WHATSAPP_USAGE_FEATURE_ID}:${input.level}:${input.tenantId}:${input.periodKey}`;
}

export async function observeWhatsAppBalanceAfterUse(
  tenantId: string,
  supabase?: LedgerClient,
): Promise<void> {
  const snapshot = await loadTenantWhatsAppAllowance(tenantId, supabase as LedgerClient);
  if (!snapshot.ok || snapshot.balance.allocated <= 0) return;

  const account = await loadAccountEmailContext(tenantId);
  if (!account.ok) return;

  const { allocated, consumed, remaining } = snapshot.balance;
  const periodKey = whatsappPeriodKey(allocated);

  if (remaining <= 0 || consumed >= allocated) {
    await sendSystemEmail({
      templateKey: WHATSAPP_ALLOWANCE_RUNOUT,
      tenantId,
      to: account.account.email,
      idempotencyKey: whatsappThresholdIdempotencyKey({ level: 'limit', tenantId, periodKey }),
      data: {
        businessName: account.account.businessName,
        billingUrl: account.account.billingUrl,
      },
    });
    return;
  }

  const percentUsed = (consumed / allocated) * 100;
  if (percentUsed >= USAGE_ALERT_WARNING_PERCENT) {
    await sendSystemEmail({
      templateKey: WHATSAPP_ALLOWANCE_WARNING,
      tenantId,
      to: account.account.email,
      idempotencyKey: whatsappThresholdIdempotencyKey({ level: 'warning', tenantId, periodKey }),
      data: {
        businessName: account.account.businessName,
        billingUrl: account.account.billingUrl,
        used: String(consumed),
        total: String(allocated),
      },
    });
  }
}

export async function notifyWhatsAppMessageTaken(input: {
  tenantId: string;
  messageId: string;
  customerPhone: string;
  messageBody: string;
}): Promise<void> {
  const account = await loadAccountEmailContext(input.tenantId);
  if (!account.ok) return;

  await sendSystemEmail({
    templateKey: WHATSAPP_MESSAGE_TAKEN,
    tenantId: input.tenantId,
    to: account.account.email,
    idempotencyKey: `whatsapp:taken:${input.tenantId}:${input.messageId}`.slice(0, 200),
    data: {
      businessName: account.account.businessName,
      billingUrl: account.account.billingUrl,
      customerPhone: input.customerPhone,
      messageBody: input.messageBody.slice(0, 500),
    },
  });
}

export function whatsappRunOutNotice(balance: WhatsAppAllowanceBalance | null): boolean {
  return Boolean(balance && balance.allocated > 0 && balance.remaining <= 0);
}
