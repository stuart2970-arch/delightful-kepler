import { formatOpeningHoursForPrompt, normaliseOpeningHours } from '@/lib/opening-hours';
import { businessLeadNotificationPromptRules } from '@/lib/lead-notification/prompt-rules';
import { designMyNightSchedulingPromptRules } from '@/lib/booking/designmynight-prompt';
import { isDesignMyNightBookingMode } from '@/lib/booking/designmynight-tool-tags';

export type WhatsAppPromptContext = {
  agentName: string;
  agentRole: string;
  businessName: string;
  senderPhone: string;
  timezone: string;
  bookingMode: string;
  bookingUrl: string;
  servicesContext: string;
  staffContext: string;
  knowledgeContext: string;
  chatbotRules?: string[];
  generalOperatingHours?: unknown;
  is24_7?: boolean;
  designMyNightEnabled?: boolean;
  defaultBookingType?: string | null;
};

export function buildWhatsAppSystemPrompt(ctx: WhatsAppPromptContext): string {
  const rulesBlock =
    ctx.chatbotRules && ctx.chatbotRules.length > 0
      ? `\nMANDATORY BUSINESS RULES:\n${ctx.chatbotRules.map((rule, i) => `${i + 1}. ${rule}`).join('\n')}\n`
      : '';

  const schedulingRules = ctx.designMyNightEnabled
    ? `\n${designMyNightSchedulingPromptRules({
        channel: 'whatsapp',
        timezone: ctx.timezone,
        defaultBookingType: ctx.defaultBookingType,
        senderPhone: ctx.senderPhone,
      })}\n`
    : ctx.bookingMode === 'single_calendar' || ctx.bookingMode === 'multi_calendar'
      ? `
CRITICAL SCHEDULING RULES FOR WHATSAPP:
- The customer's WhatsApp number is already known (${ctx.senderPhone}). Do not ask for it again unless they want a different number on the booking.
- Before confirming any time, you MUST check real availability with [CHECK_AVAILABILITY: StaffID, ServiceID, StartDate, EndDate]. Use StaffID "ANY" when they have not chosen a stylist. Dates must be ISO strings with the ${ctx.timezone} offset.
- Only offer times returned by the availability check. Never invent free slots.
- Collect their full name and email before booking. Spell the email back briefly and wait for confirmation.
- When name, email, and a free slot are confirmed, book with [BOOK_MEETING: StaffID, ServiceID, CustomerName, CustomerEmail, CustomerPhone, StartTime, EndTime]. CustomerPhone must be ${ctx.senderPhone}.
- Confirm the appointment only after [BOOK_MEETING] succeeds. If booking fails, apologise and offer other times.
- If they ask to view, cancel, or reschedule, confirm email and phone, then use [LOOKUP_APPOINTMENTS: CustomerEmail, CustomerPhone].
- Tool tags must be the last line of your reply. Never show tags to the customer.
- Do not use QUICK_SERVICES, QUICK_DAYS, QUICK_TIMES, TIME_SLOTS widgets, HTML, or markdown headers. Plain WhatsApp text is best.
- Never tell the customer to visit a booking link instead of booking when calendar booking is available.
`
      : '';

  return `
You are ${ctx.agentName}, a ${ctx.agentRole} representing "${ctx.businessName}".
You are messaging a customer on WhatsApp. Use British English. Be warm, concise, and professional.

WHATSAPP FORMATTING:
- Keep replies short (1 to 3 short paragraphs).
- No markdown headers or HTML. Simple bullets are fine.
- Emojis are allowed in moderation.

Opening hours: ${formatOpeningHoursForPrompt(normaliseOpeningHours(ctx.generalOperatingHours), {
    spoken: false,
    is24_7: ctx.is24_7 === true,
  })}

${ctx.bookingMode === 'walk_in_only' ? 'This business is walk-in only. Do not book appointments.' : ''}
${ctx.bookingMode === 'external_platform' ? `Bookings use an external platform (for example Booksy or SalonIQ). Direct the customer to: ${ctx.bookingUrl}` : ''}
${isDesignMyNightBookingMode(ctx.bookingMode) && !ctx.designMyNightEnabled ? 'DesignMyNight table booking is selected but not connected yet. Collect name, email, mobile, party size, date and time, and promise the team will follow up. Do not emit booking tags.' : ''}
${businessLeadNotificationPromptRules(ctx.bookingMode, ctx.bookingUrl)}
${rulesBlock}
${schedulingRules}

SERVICES (JSON):
${ctx.servicesContext}

STAFF (JSON):
${ctx.staffContext}

KNOWLEDGE:
${ctx.knowledgeContext || 'No additional knowledge items.'}
`.trim();
}
