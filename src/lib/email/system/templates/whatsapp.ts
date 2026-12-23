import { renderBrandedSystemEmail } from '../layout'
import type { SystemEmailContent, SystemEmailTemplate } from '../types'

export const WHATSAPP_REPLIES_BLOCKED = 'system.whatsapp.replies-blocked'
export const WHATSAPP_ALLOWANCE_WARNING = 'system.whatsapp.allowance-warning'
export const WHATSAPP_ALLOWANCE_RUNOUT = 'system.whatsapp.allowance-runout'
export const WHATSAPP_MESSAGE_TAKEN = 'system.whatsapp.message-taken'

const BILLING = 'https://staging.styleflo.ai/dashboard?tab=billing'
const BILLING_LABEL = 'Open billing'

function clean(value: string | undefined): string {
  return (value || '').replace(/[\r\n]+/g, ' ').trim()
}

function httpsUrl(value: string | undefined): string | undefined {
  const trimmed = clean(value)
  if (!/^https:\/\/[^\s]+$/.test(trimmed)) return undefined
  return trimmed
}

function branded(input: {
  subject: string
  subtitle: string
  paragraphs: string[]
  billingUrl?: string
}): SystemEmailContent {
  const billingUrl = httpsUrl(input.billingUrl)
  return renderBrandedSystemEmail({
    subject: input.subject,
    title: 'StyleFlo',
    subtitle: input.subtitle,
    paragraphs: input.paragraphs.filter((paragraph) => paragraph.trim().length > 0),
    ctaHref: billingUrl,
    ctaLabel: billingUrl ? BILLING_LABEL : undefined,
  })
}

function business(data: Record<string, string>): string {
  return clean(data.businessName) || 'your business'
}

function template(
  key: string,
  sampleData: Record<string, string>,
  render: (data: Record<string, string>) => SystemEmailContent,
): SystemEmailTemplate {
  return { key, sampleData, render }
}

function repliesBlocked(data: Record<string, string>): SystemEmailContent {
  const name = business(data)
  const reason = clean(data.reason)
  const detail =
    reason === 'account_not_connected'
      ? 'WhatsApp is not connected for this account, so the AI receptionist is not sending replies.'
      : 'The WhatsApp bolt-on is not active on this account, so the AI receptionist is not sending replies.'
  return branded({
    subject: 'WhatsApp AI replies are paused',
    subtitle: 'WhatsApp replies paused',
    billingUrl: data.billingUrl,
    paragraphs: [
      'Hello,',
      `${name}: ${detail}`,
      'Customer messages are still saved when the number is connected. We will not send this notice again.',
      'The StyleFlo team',
    ],
  })
}

function allowanceWarning(data: Record<string, string>): SystemEmailContent {
  const name = business(data)
  const used = clean(data.used) || '0'
  const total = clean(data.total) || '0'
  return branded({
    subject: "You've used 80% of your StyleFlo WhatsApp messages",
    subtitle: 'WhatsApp messages running low',
    billingUrl: data.billingUrl,
    paragraphs: [
      'Hello,',
      `${name} has used 80% of its WhatsApp messages for this period (${used} of ${total}).`,
      'When the allowance and any packs run out, the AI will take a message and email you.',
      'The StyleFlo team',
    ],
  })
}

function allowanceRunOut(data: Record<string, string>): SystemEmailContent {
  const name = business(data)
  return branded({
    subject: 'Your StyleFlo WhatsApp messages have run out',
    subtitle: 'WhatsApp messages used up',
    billingUrl: data.billingUrl,
    paragraphs: [
      'Hello,',
      `${name} has used all of its WhatsApp messages, including any packs.`,
      'Until more messages are available, the AI will take a message from customers and email you.',
      'The StyleFlo team',
    ],
  })
}

function messageTaken(data: Record<string, string>): SystemEmailContent {
  const name = business(data)
  const customer = clean(data.customerPhone) || 'a customer'
  const body = clean(data.messageBody) || '(no text)'
  return branded({
    subject: 'A WhatsApp customer left a message',
    subtitle: 'WhatsApp message taken',
    billingUrl: data.billingUrl,
    paragraphs: [
      'Hello,',
      `${name} has no WhatsApp messages left, so the AI took this message instead of sending an AI reply.`,
      `Customer: ${customer}`,
      `Message: ${body}`,
      'The StyleFlo team',
    ],
  })
}

export const whatsappTemplates: SystemEmailTemplate[] = [
  template(WHATSAPP_REPLIES_BLOCKED, {
    businessName: 'Harbour Salon',
    billingUrl: BILLING,
    reason: 'addon_inactive',
  }, repliesBlocked),
  template(WHATSAPP_ALLOWANCE_WARNING, {
    businessName: 'Harbour Salon',
    billingUrl: BILLING,
    used: '400',
    total: '500',
  }, allowanceWarning),
  template(WHATSAPP_ALLOWANCE_RUNOUT, {
    businessName: 'Harbour Salon',
    billingUrl: BILLING,
  }, allowanceRunOut),
  template(WHATSAPP_MESSAGE_TAKEN, {
    businessName: 'Harbour Salon',
    billingUrl: BILLING,
    customerPhone: '07700 900123',
    messageBody: 'Can I book a cut on Friday?',
  }, messageTaken),
]
