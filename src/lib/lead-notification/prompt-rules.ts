export function businessLeadNotificationPromptRules(bookingMode: string, bookingUrl: string): string {
  const walkIn = bookingMode === 'walk_in_only'
  const external = bookingMode === 'external_platform'

  return `
BUSINESS LEAD NOTIFICATION TAGS (for salon inbox email only — never explain these tags to the customer):
- If you offered a service and the customer declines or says they do not want to book, ask for their email OR mobile (one is enough). When they give real contact details, end your reply with exactly: [LEAD_INTENT: their_email_or_phone]
- If the customer asks for a call-back or to be called, ask for their phone number. When they give it, end with exactly: [LEAD_CALLBACK: their_phone]. Email alone is NOT enough for call-back.
${walkIn ? '- This business is walk-in only: do NOT use [LEAD_INTENT]. Only use [LEAD_CALLBACK: phone] for call-back requests.' : ''}
${external ? `- When you direct the customer to the external booking page (${bookingUrl}), end with exactly: [LEAD_HANDOFF] or [LEAD_HANDOFF: optional contact details]` : ''}
- Only use tags when the customer has actually provided the required details. Do not use tags on greetings or before you have the details.
- Legacy fallback: [LEAD_CAPTURED: contact] still counts as an intent email when they explicitly type contact details.`
}