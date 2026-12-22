import {
  sendWhatsAppMessage,
  sendWhatsAppTemplateMessage,
} from '@/lib/meta';
import {
  WHATSAPP_OUTSIDE_WINDOW_TEMPLATE,
  isWithinWhatsAppCustomerServiceWindow,
} from '@/lib/channels/whatsapp-session-window';

export type DispatchWhatsAppReplyParams = {
  phoneNumberId: string;
  to: string;
  accessToken: string;
  lastInboundAt: Date | string | null | undefined;
  freeFormText: string;
  customerName?: string;
  businessName?: string;
  bookingUrl?: string;
  now?: Date;
};

export type DispatchWhatsAppReplyResult = {
  success: boolean;
  mode: 'text' | 'template';
  data?: { messages?: Array<{ id?: string }> };
  error?: string;
  body: string;
};

function templateComponents(params: DispatchWhatsAppReplyParams) {
  const customer = (params.customerName || 'there').trim() || 'there';
  const business = (params.businessName || 'the salon').trim() || 'the salon';
  const bookingUrl = (params.bookingUrl || 'https://styleflo.ai').trim() || 'https://styleflo.ai';
  return [
    {
      type: 'body',
      parameters: [
        { type: 'text', text: customer },
        { type: 'text', text: business },
        { type: 'text', text: bookingUrl },
      ],
    },
  ];
}

/**
 * Sends a free-form WhatsApp reply inside Meta's 24-hour customer-service window.
 * Outside that window, sends the approved booking_link utility template instead.
 */
export async function dispatchWhatsAppCustomerReply(
  params: DispatchWhatsAppReplyParams,
): Promise<DispatchWhatsAppReplyResult> {
  const insideWindow = isWithinWhatsAppCustomerServiceWindow(params.lastInboundAt, params.now);

  if (insideWindow) {
    const sendResult = await sendWhatsAppMessage({
      phoneNumberId: params.phoneNumberId,
      to: params.to,
      text: params.freeFormText,
      accessToken: params.accessToken,
    });
    return {
      success: sendResult.success,
      mode: 'text',
      data: sendResult.data,
      error: sendResult.error,
      body: params.freeFormText,
    };
  }

  const sendResult = await sendWhatsAppTemplateMessage({
    phoneNumberId: params.phoneNumberId,
    to: params.to,
    templateName: WHATSAPP_OUTSIDE_WINDOW_TEMPLATE,
    languageCode: 'en_GB',
    components: templateComponents(params),
    accessToken: params.accessToken,
  });

  return {
    success: sendResult.success,
    mode: 'template',
    data: sendResult.data,
    error: sendResult.error,
    body: `[template:${WHATSAPP_OUTSIDE_WINDOW_TEMPLATE}]`,
  };
}
