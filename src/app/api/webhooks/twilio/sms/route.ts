import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import twilio from 'twilio';
import { encryptToken } from '@/lib/crypto';
import {
  extractTwilioWebhookParams,
  verifyTwilioWebhookRequest,
} from '@/lib/env/twilio-webhook-auth';
import { handleInboundTwilioSms } from '@/lib/twilio-sms/handle-inbound-sms';
import { countSmsSegments, recordOutboundSmsUsage } from '@/lib/sms/sms-allowance';
export const dynamic = 'force-dynamic';

function phoneLast4(value: string): string {
  const digits = value.replace(/\D/g, '');
  const tail = digits.slice(-4);
  return tail ? `***${tail}` : '****';
}

function getSupabaseAdmin() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Supabase environment variables are missing');
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function twimlResponse(messageText: string) {
  const cleanText = messageText.replace(/[*#`]/g, '').trim();
  const VoiceResponse = twilio.twiml.MessagingResponse;
  const twiml = new VoiceResponse();
  if (cleanText) {
    twiml.message(cleanText);
  }

  return new NextResponse(twiml.toString(), {
    status: 200,
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
    },
  });
}

async function parseTwilioFields(request: NextRequest): Promise<{ from: string; to: string; body: string }> {
  const params = await extractTwilioWebhookParams(request);
  const from =
    params.From ||
    params.from ||
    request.nextUrl.searchParams.get('From') ||
    request.nextUrl.searchParams.get('from') ||
    '';
  const to =
    params.To ||
    params.to ||
    request.nextUrl.searchParams.get('To') ||
    request.nextUrl.searchParams.get('to') ||
    '';
  const body =
    params.Body ||
    params.body ||
    request.nextUrl.searchParams.get('Body') ||
    request.nextUrl.searchParams.get('body') ||
    '';
  return { from, to, body };
}

export async function GET(request: NextRequest) {
  return POST(request);
}

export async function POST(request: NextRequest) {
  if (process.env.GEMINI_API_KEY && !process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = process.env.GEMINI_API_KEY;
  }

  const twilioAuth = await verifyTwilioWebhookRequest(request);
  if (!twilioAuth.ok) return twilioAuth.response;

  try {
    const { from: fromNumber, to: toNumber, body: messageBody } = await parseTwilioFields(request);

    if (!fromNumber || !messageBody) {
      console.warn('[Twilio SMS Webhook] Missing From or Body parameter');
      return twimlResponse('Thank you for reaching out. Please send a valid text message.');
    }

    console.log(`[Twilio SMS Webhook] Inbound SMS from ${phoneLast4(fromNumber)} to ${phoneLast4(toNumber)}`);

    const supabaseAdmin = getSupabaseAdmin();

    const codeMatch = messageBody.match(/\b(\d{3})-?(\d{3})\b/);
    const digitsTo = toNumber.replace(/[^\d]/g, '');

    if (codeMatch && digitsTo) {
      const codeDigits = `${codeMatch[1]}${codeMatch[2]}`;
      const isWhatsAppRelated =
        messageBody.toLowerCase().includes('whatsapp') ||
        fromNumber.toLowerCase().includes('whatsapp') ||
        messageBody.toLowerCase().includes('code');

      if (isWhatsAppRelated) {
        const tailTo = digitsTo.slice(-9);
        const { data: verifyingAccounts } = await supabaseAdmin
          .from('whatsapp_accounts')
          .select('id, tenant_id, twilio_number_sid, display_phone, status, updated_at')
          .in('status', ['verifying', 'pending'])
          .order('updated_at', { ascending: false });

        const matchedAccount = (verifyingAccounts || []).find((acc) => {
          const cleanDisplay = (acc.display_phone || '').replace(/[^\d]/g, '');
          return cleanDisplay.endsWith(tailTo) || (digitsTo && cleanDisplay.includes(digitsTo));
        });

        if (matchedAccount) {
          console.log(`[Twilio SMS] Intercepted WhatsApp verification code for tenant ${matchedAccount.tenant_id}`);
          await supabaseAdmin.from('whatsapp_verification_codes').insert({
            tenant_id: matchedAccount.tenant_id,
            twilio_number_sid: matchedAccount.twilio_number_sid || null,
            phone_number: toNumber,
            code_enc: encryptToken(codeDigits),
            method: 'SMS',
            expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
          });

          return twimlResponse('');
        }
      }
    }

    const mockModelReply =
      request.headers.get('x-mock-model-reply') || request.headers.get('x-mock-sms-model-reply');
    const mockPass2Reply =
      request.headers.get('x-mock-pass2-reply') || request.headers.get('x-mock-sms-pass2-reply');

    const outcome = await handleInboundTwilioSms(
      supabaseAdmin,
      { from: fromNumber, to: toNumber, body: messageBody },
      { mockModelReply, mockPass2Reply },
    );

    if (outcome.kind === 'error') {
      return twimlResponse(outcome.message);
    }

    // Meter outbound segment(s) for the AI reply. Do not block the reply when allowance is exhausted
    // (voice blocks new inbound calls, not SMS responses to a customer who already texted in).
    if (outcome.tenantId && outcome.message.trim()) {
      try {
        await recordOutboundSmsUsage(
          supabaseAdmin,
          outcome.tenantId,
          countSmsSegments(outcome.message),
          'Inbound SMS AI reply',
          outcome.message,
        );
      } catch (meterErr: unknown) {
        const message = meterErr instanceof Error ? meterErr.message : String(meterErr);
        console.error('[Twilio SMS] Outbound reply metering failed:', message);
      }
    }

    return twimlResponse(outcome.message);
  } catch {
    console.error('[Twilio SMS Webhook] Error');
    return twimlResponse('Thank you for contacting us. We have received your message and will get back to you shortly.');
  }
}
