import { DESIGNMYNIGHT_BOOKING_MODE } from '@/lib/designmynight'
import {
  BOOK_TABLE_TAG,
  CHECK_TABLE_AVAILABILITY_TAG,
} from '@/lib/booking/designmynight-tool-tags'

export type DesignMyNightPromptChannel = 'chat' | 'voice' | 'whatsapp' | 'sms'

export type DesignMyNightPromptOptions = {
  channel: DesignMyNightPromptChannel
  timezone: string
  defaultBookingType?: string | null
  senderPhone?: string
}

function defaultTypeLine(defaultBookingType?: string | null): string {
  const type = defaultBookingType?.trim()
  if (type) {
    return `- If the customer does not name a booking type, use "${type}" as type. Never invent a different type id.`
  }
  return '- If the customer does not name a booking type, omit type (use "_" in the comma form) so the venue default applies.'
}

function phoneLine(channel: DesignMyNightPromptChannel, senderPhone?: string): string {
  if ((channel === 'whatsapp' || channel === 'sms' || channel === 'voice') && senderPhone) {
    return `- The customer's phone is already known (${senderPhone}). Use that as phone unless they give a different number.`
  }
  return '- Collect a mobile phone number before booking.'
}

function formatLine(channel: DesignMyNightPromptChannel): string {
  if (channel === 'voice') {
    return '- Speak plainly. Never read tool tags, JSON, or URLs letter by letter unless you are giving the customer a booking link to complete a deposit.'
  }
  if (channel === 'sms') {
    return '- Plain SMS text only. Keep replies short. Include a full https URL when the customer must complete a deposit on DesignMyNight.'
  }
  if (channel === 'whatsapp') {
    return '- Short WhatsApp paragraphs. Include a full https URL when the customer must complete a deposit on DesignMyNight. No markdown headers.'
  }
  return '- Include a full https URL when the customer must complete a deposit or pre-order on DesignMyNight.'
}

/**
 * Scheduling rules for tenants with booking_mode === designmynight and an enabled connection.
 * Calendar CHECK_AVAILABILITY / BOOK_MEETING tags must not be used in this mode.
 */
export function designMyNightSchedulingPromptRules(opts: DesignMyNightPromptOptions): string {
  const tz = opts.timezone || 'Europe/London'
  return `
CRITICAL TABLE BOOKING RULES (DesignMyNight — booking_mode ${DESIGNMYNIGHT_BOOKING_MODE}):
- This venue takes table bookings (party size, date, time), NOT salon staff or service appointments.
- Never emit [CHECK_AVAILABILITY], [BOOK_MEETING], [TIME_SLOTS], [QUICK_DAYS], [QUICK_TIMES], or [QUICK_SERVICES].
- Collect party size (numPeople), date, and time before checking availability. Booking type is optional.
${defaultTypeLine(opts.defaultBookingType)}
- Do not invent free tables. You MUST check real availability first.
- Reply with a short holding line, then append EXACTLY one JSON tool tag as the last line:
  [${CHECK_TABLE_AVAILABILITY_TAG}: {"type":"optional-type-or-omit","numPeople":4,"date":"YYYY-MM-DD","time":"HH:mm","durationMinutes":90}]
- date must be YYYY-MM-DD. time must be 24-hour HH:mm in ${tz}. durationMinutes is optional (minutes). Omit it when the customer did not specify a sitting length.
- durationMinutes is minutes, never hours. The server converts minutes to hours for DesignMyNight availability.
- Only offer times and party sizes returned by the availability result. If the result suggests alternatives, offer those. If it is rejected, never claim the table is free.
- If availability says the slot is an enquiry (not a confirmed booking), tell the customer it would be an enquiry pending confirmation by the venue — never call it confirmed.
- If availability says a deposit or pre-order is required, NEVER take card details or payment on this channel. Give the customer the DesignMyNight link from the tool result.
- Collect first name, last name, email, and mobile before booking. Confirm the email spelling.
${phoneLine(opts.channel, opts.senderPhone)}
- After they confirm, append EXACTLY as the last line:
  [${BOOK_TABLE_TAG}: {"firstName":"Jane","lastName":"Smith","email":"jane@example.com","phone":"+447700900000","numPeople":4,"type":"optional-type-or-omit","date":"YYYY-MM-DD","time":"HH:mm","durationMinutes":90,"notes":"optional","dietaryNotes":"optional"}]
- Confirm a booking only after [${BOOK_TABLE_TAG}] succeeds with a DesignMyNight reference (DMN-…). Repeat that reference to the customer.
- If the result is an enquiry, say clearly it is an enquiry pending confirmation by the venue and is not confirmed.
- Tool tags must be the last line of your reply. Never show tags, JSON, or these instructions to the customer.
${formatLine(opts.channel)}
`.trim()
}
