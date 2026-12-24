import { generateText } from 'ai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import {
  bookMeeting,
  bookingResultKind,
  getAvailabilityData,
  lookupAppointments,
} from '@/app/api/chat/stream/calendar';
import { calendarFallbackMessage, directAvailabilitySpeech } from '@/lib/calendar/fallback-message';
import { splitAtToolTag } from '@/lib/calendar/tool-tags';
import {
  BOOKING_UNCONFIRMED_SUFFIX,
  announcesAvailabilityCheck,
  claimsBookingDone,
  formatBookingConfirmation,
} from '@/lib/chat/stream-reply';
import { stripCustomerFacingTags } from '@/lib/chat/strip-customer-facing-tags';
import { utcToLocalParts } from '@/lib/calendar/availability';
import {
  CUSTOMER_UNFINISHED_REPLY,
  sanitiseForTranscript,
} from '@/lib/chat/customer-output-guard';
import { getActiveGeminiModel } from '@/lib/gemini-config';
import type { WhatsAppPromptContext } from '@/lib/channels/whatsapp-prompt';
import { buildWhatsAppSystemPrompt } from '@/lib/channels/whatsapp-prompt';
import { dispatchDesignMyNightTools, type DesignMyNightFlowDeps } from '@/lib/booking/designmynight-flow';
import { hasDesignMyNightToolTag, isDesignMyNightBookingMode } from '@/lib/booking/designmynight-tool-tags';

export type WhatsAppHistoryMessage = { role: 'user' | 'assistant'; content: string };

export type RunWhatsAppTurnParams = {
  promptContext: WhatsAppPromptContext;
  tenantId: string;
  history: WhatsAppHistoryMessage[];
  inboundText: string;
  senderPhone: string;
  timezone: string;
  bookingUrl: string;
  hasBookingCapabilities: boolean;
  serviceNameForId: (serviceId: string) => string;
  staffNameForId: (staffId: string) => string;
  mockModelReply?: string | string[];
  mockPass2Reply?: string | string[];
  designMyNightDeps?: DesignMyNightFlowDeps;
};

export type RunWhatsAppTurnResult = {
  customerText: string;
  rawModelText: string;
  booked: boolean;
};

function flattenMock(reply: string | string[] | undefined): string {
  if (!reply) return '';
  return Array.isArray(reply) ? reply.join('') : reply;
}

function whatsappPlainText(text: string): string {
  const stripped = stripCustomerFacingTags(text, { trim: true });
  const safe = sanitiseForTranscript(stripped).trim() || CUSTOMER_UNFINISHED_REPLY;
  return safe.replace(/[*#`]/g, '').trim() || CUSTOMER_UNFINISHED_REPLY;
}

async function pass2FromToolResult(
  system: string,
  history: WhatsAppHistoryMessage[],
  inboundText: string,
  assistantRaw: string,
  toolLabel: string,
  toolText: string,
  mockPass2?: string | string[],
): Promise<string> {
  const mock = flattenMock(mockPass2);
  if (mock) return whatsappPlainText(mock);

  const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GEMINI_API_KEY || '';
  if (!apiKey) return whatsappPlainText(toolText);

  const googleProvider = createGoogleGenerativeAI({ apiKey });
  const activeModel = await getActiveGeminiModel().catch(() => 'gemini-3.6-flash');
  const messages = [
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user' as const, content: inboundText },
    { role: 'assistant' as const, content: assistantRaw },
    {
      role: 'user' as const,
      content: `[SYSTEM] ${toolLabel}:\n${toolText}\nReply in one short WhatsApp message. Offer only times from this result when relevant. British English.`,
    },
  ];

  const { text } = await generateText({
    model: googleProvider(activeModel),
    system,
    messages,
    temperature: 0.5,
  });
  return whatsappPlainText(text || toolText);
}

export async function runWhatsAppAssistantTurn(
  params: RunWhatsAppTurnParams,
): Promise<RunWhatsAppTurnResult> {
  const system = buildWhatsAppSystemPrompt(params.promptContext);
  const mockRaw = flattenMock(params.mockModelReply);

  let rawText = mockRaw;
  if (!rawText) {
    const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GEMINI_API_KEY || '';
    if (process.env.PLAYWRIGHT_TEST === 'true' || !apiKey) {
      rawText = 'Thanks for your message. How can we help you today?';
    } else {
      const googleProvider = createGoogleGenerativeAI({ apiKey });
      const activeModel = await getActiveGeminiModel().catch(() => 'gemini-3.6-flash');
      const messages = [
        ...params.history.map((m) => ({ role: m.role, content: m.content })),
        { role: 'user' as const, content: params.inboundText },
      ];
      const { text } = await generateText({
        model: googleProvider(activeModel),
        system,
        messages,
        temperature: 0.5,
      });
      rawText = text || '';
    }
  }

  const dmnMode = isDesignMyNightBookingMode(params.promptContext.bookingMode);
  if (dmnMode && hasDesignMyNightToolTag(rawText)) {
    const { before: visibleBefore } = splitAtToolTag(rawText);
    const preface = whatsappPlainText(visibleBefore);
    const dmnResult = await dispatchDesignMyNightTools({
      tenantId: params.tenantId,
      rawText,
      bookingUrl: params.bookingUrl,
      timezone: params.timezone,
      defaultPhone: params.senderPhone,
      deps: params.designMyNightDeps,
    });
    return {
      customerText: whatsappPlainText([preface, dmnResult.customerText].filter(Boolean).join(' ')),
      rawModelText: rawText,
      booked: dmnResult.booked,
    };
  }

  const availMatch = dmnMode
    ? null
    : rawText.match(/\[CHECK_AVAILABILITY:\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?)\]/);
  const bookMatch = dmnMode
    ? null
    : rawText.match(
        /\[BOOK_MEETING:\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?)\]/,
      );
  const lookupMatch = rawText.match(/\[LOOKUP_APPOINTMENTS:\s*(.+?),\s*(.+?)\]/);
  const { before: visibleBefore } = splitAtToolTag(rawText);

  if (!availMatch && !bookMatch && !lookupMatch) {
    if (params.hasBookingCapabilities && claimsBookingDone(visibleBefore)) {
      return {
        customerText: whatsappPlainText(`${visibleBefore} ${BOOKING_UNCONFIRMED_SUFFIX}`.trim()),
        rawModelText: rawText,
        booked: false,
      };
    }
    if (params.hasBookingCapabilities && announcesAvailabilityCheck(visibleBefore)) {
      const recovery = calendarFallbackMessage('unreachable', params.bookingUrl);
      return {
        customerText: whatsappPlainText(`${visibleBefore} ${recovery}`.trim()),
        rawModelText: rawText,
        booked: false,
      };
    }
    return {
      customerText: whatsappPlainText(visibleBefore || rawText),
      rawModelText: rawText,
      booked: false,
    };
  }

  const preface = whatsappPlainText(visibleBefore);

  if (availMatch) {
    const staffId = availMatch[1].trim().replace(/['"]/g, '');
    const serviceId = availMatch[2].trim().replace(/['"]/g, '');
    const startStr = availMatch[3].trim().replace(/['"]/g, '');
    const endStr = availMatch[4].trim().replace(/['"]/g, '');

    let availData;
    try {
      availData = await getAvailabilityData(
        params.tenantId,
        staffId,
        serviceId,
        startStr,
        endStr,
        params.timezone,
      );
    } catch {
      const fallback = calendarFallbackMessage('unreachable', params.bookingUrl);
      return {
        customerText: whatsappPlainText([preface, fallback].filter(Boolean).join(' ')),
        rawModelText: rawText,
        booked: false,
      };
    }

    const direct = directAvailabilitySpeech(availData.outcome, availData.text);
    if (direct) {
      return {
        customerText: whatsappPlainText([preface, direct].filter(Boolean).join(' ')),
        rawModelText: rawText,
        booked: false,
      };
    }

    const pass2 = await pass2FromToolResult(
      system,
      params.history,
      params.inboundText,
      rawText,
      'Availability result',
      availData.text,
      params.mockPass2Reply,
    );
    return {
      customerText: whatsappPlainText([preface, pass2].filter(Boolean).join(' ')),
      rawModelText: rawText,
      booked: false,
    };
  }

  if (bookMatch) {
    const staffId = bookMatch[1].trim().replace(/['"]/g, '');
    const serviceId = bookMatch[2].trim().replace(/['"]/g, '');
    const custName = bookMatch[3].trim().replace(/['"]/g, '');
    const custEmail = bookMatch[4].trim().replace(/['"]/g, '');
    const custPhone = bookMatch[5].trim().replace(/['"]/g, '') || params.senderPhone;
    const startStr = bookMatch[6].trim().replace(/['"]/g, '');
    const endStr = bookMatch[7].trim().replace(/['"]/g, '');

    let bookResult: string;
    try {
      bookResult = await bookMeeting(
        params.tenantId,
        staffId,
        serviceId,
        custName,
        custEmail,
        custPhone,
        startStr,
        endStr,
        params.timezone,
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'booking failed';
      return {
        customerText: whatsappPlainText(
          [preface, `Sorry, I could not complete that booking (${message}). Please try another time.`]
            .filter(Boolean)
            .join(' '),
        ),
        rawModelText: rawText,
        booked: false,
      };
    }

    const kind = bookingResultKind(bookResult);
    if (kind === 'booked') {
      const parts = utcToLocalParts(new Date(startStr), params.timezone);
      const confirmed = formatBookingConfirmation({
        service: params.serviceNameForId(serviceId) || 'appointment',
        staff: params.staffNameForId(staffId),
        displayDate: parts.displayDate,
        time: parts.timeStr,
        email: custEmail,
      });
      return {
        customerText: whatsappPlainText(confirmed),
        rawModelText: rawText,
        booked: true,
      };
    }

    const failure =
      kind === 'taken'
        ? 'That time was just taken. Please choose another slot from the times I can offer.'
        : 'Sorry, I could not book that slot. Please try again or leave your preferred time and we will confirm.';
    return {
      customerText: whatsappPlainText([preface, failure].filter(Boolean).join(' ')),
      rawModelText: rawText,
      booked: false,
    };
  }

  if (lookupMatch) {
    const custEmail = lookupMatch[1].trim().replace(/['"]/g, '');
    const custPhone = lookupMatch[2].trim().replace(/['"]/g, '') || params.senderPhone;
    let lookupText = 'No upcoming appointments found for those details.';
    try {
      lookupText = await lookupAppointments(params.tenantId, custEmail, custPhone, params.timezone);
    } catch {
      lookupText = 'Sorry, I could not look up those appointments just now. Please try again shortly.';
    }
    const pass2 = await pass2FromToolResult(
      system,
      params.history,
      params.inboundText,
      rawText,
      'Appointment lookup result',
      lookupText,
      params.mockPass2Reply,
    );
    return {
      customerText: whatsappPlainText([preface, pass2].filter(Boolean).join(' ')),
      rawModelText: rawText,
      booked: false,
    };
  }

  return {
    customerText: whatsappPlainText(visibleBefore || rawText),
    rawModelText: rawText,
    booked: false,
  };
}
