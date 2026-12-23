import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { generateText, embed } from 'ai';
import { google } from '@ai-sdk/google';
import {
  sendWhatsAppMessage,
  markWhatsAppMessageAsRead,
  sendMessengerMessage,
  sendInstagramMessage,
  validateMetaSignature,
} from '@/lib/meta';
import { decryptToken } from '@/lib/crypto';
import { secretsEqual } from '@/lib/security/secrets-equal';
import {
  MESSAGE_TEMPLATE_STATUS_UPDATE_FIELD,
  applyTemplateStatusUpdate,
  parseTemplateStatusUpdate,
} from '@/lib/channels/whatsapp-template-status';
import { handleWhatsAppAssistantReply } from '@/lib/channels/handle-whatsapp-reply';
import { dispatchWhatsAppCustomerReply } from '@/lib/channels/whatsapp-dispatch';
import { parseWhatsAppInboundAt } from '@/lib/channels/whatsapp-session-window';
import {
  findWhatsAppAccountByPhoneNumberId,
  logUnmatchedWhatsAppPhoneNumberId,
  resolveWhatsAppBusinessAccessToken,
} from '@/lib/whatsapp/resolve-inbound-account';
import {
  evaluateWhatsAppReplyGate,
  logWhatsAppReplyBlocked,
  notifyWhatsAppRepliesBlockedOnce,
} from '@/lib/whatsapp/whatsapp-reply-gate';
import {
  checkWhatsAppAllowance,
  recordOutboundWhatsAppAiUsage,
} from '@/lib/whatsapp/whatsapp-allowance';
import {
  notifyWhatsAppMessageTaken,
  observeWhatsAppBalanceAfterUse,
  WHATSAPP_RUNOUT_CUSTOMER_REPLY,
} from '@/lib/whatsapp/whatsapp-runout';

export const dynamic = 'force-dynamic';

function getSupabaseAdmin() {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Supabase service role environment variables are missing');
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * GET: Meta Webhook Verification Handshake
 * Meta sends hub.mode=subscribe, hub.verify_token, and hub.challenge
 */
export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const mode = searchParams.get('hub.mode');
  const verifyToken = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  console.log(`[Meta Webhook Handshake] mode: "${mode}"`);

  if (mode === 'subscribe') {
    const expectedToken = (process.env.META_VERIFY_TOKEN || '').trim();
    if (expectedToken && secretsEqual(verifyToken || '', expectedToken)) {
      console.log('[Meta Webhook Handshake] Verification successful!');
      return new NextResponse(challenge || 'challenge_accepted', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    // Also check if any chatbot has a custom verify token matching this
    try {
      const supabaseAdmin = getSupabaseAdmin();
      const { data: matchedBot } = await supabaseAdmin
        .from('chatbots')
        .select('id')
        .eq('meta_verify_token', verifyToken)
        .limit(1)
        .maybeSingle();

      if (matchedBot) {
        console.log(`[Meta Webhook Handshake] Verified via chatbot ${matchedBot.id}`);
        return new NextResponse(challenge || 'challenge_accepted', {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        });
      }
    } catch (err) {
      console.warn('[Meta Webhook Handshake] Database verify token check failed:', err);
    }

    console.warn('[Meta Webhook Handshake] Verification token mismatch');
    return new NextResponse('Verification token mismatch', { status: 403 });
  }

  return new NextResponse('Invalid webhook verification mode', { status: 400 });
}

/**
 * POST: Inbound Messages from WhatsApp Cloud API, Instagram Messaging & Facebook Messenger
 */
export async function POST(request: NextRequest) {
  if (process.env.GEMINI_API_KEY && !process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = process.env.GEMINI_API_KEY;
  }

  try {
    const rawBody = await request.text();
    const signature = request.headers.get('x-hub-signature-256');

    // Always require a valid X-Hub-Signature-256 over this raw body.
    // A missing header is rejected. A missing or whitespace-only META_APP_SECRET
    // fails closed inside validateMetaSignature.
    const isValid = validateMetaSignature(rawBody, signature, process.env.META_APP_SECRET);
    if (!isValid) {
      console.warn('[Meta Webhook] Signature validation failed');
      return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 401 });
    }

    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    const supabaseAdmin = getSupabaseAdmin();
    const mockModelReply =
      request.headers.get('x-mock-model-reply') || request.headers.get('x-mock-whatsapp-model-reply');
    const mockPass2Reply =
      request.headers.get('x-mock-pass2-reply') || request.headers.get('x-mock-whatsapp-pass2-reply');

    // -------------------------------------------------------------
    // 1. WHATSAPP CLOUD API PARSING
    // -------------------------------------------------------------
    if (payload.entry && Array.isArray(payload.entry)) {
      for (const entry of payload.entry) {
        // Check WhatsApp changes
        if (entry.changes && Array.isArray(entry.changes)) {
          for (const change of entry.changes) {
            // WA-8: keep stored template statuses in sync with Meta.
            // Resolve the owning business by WABA id only; never fall back to another tenant.
            if (change.field === MESSAGE_TEMPLATE_STATUS_UPDATE_FIELD && change.value) {
              const update = parseTemplateStatusUpdate(entry.id, change.value);
              if (update) {
                await applyTemplateStatusUpdate(supabaseAdmin, update);
              }
              continue;
            }

            // Handle quality & account updates
            if (change.field === 'phone_number_quality_update' && change.value) {
              const qualityVal = change.value;
              const phoneId = qualityVal.phone_number_id;
              const quality = qualityVal.event || qualityVal.current_limit;
              if (phoneId && quality) {
                await supabaseAdmin
                  .from('whatsapp_accounts')
                  .update({ quality_rating: quality, updated_at: new Date().toISOString() })
                  .eq('phone_number_id', phoneId);
              }
            }

            if (change.field === 'messages' && change.value) {
              const value = change.value;

              // A. Process message delivery/read/failure statuses
              if (value.statuses && Array.isArray(value.statuses)) {
                for (const st of value.statuses) {
                  const waMsgId = st.id;
                  const statusStr = st.status; // 'sent', 'delivered', 'read', 'failed'
                  const pricingCategory = st.pricing?.category || null;
                  const isBillable = typeof st.pricing?.billable === 'boolean' ? st.pricing.billable : null;
                  const errorObj = st.errors ? st.errors : null;

                  try {
                    const { data: existingMsg } = await supabaseAdmin
                      .from('whatsapp_messages')
                      .select('tenant_id, pricing_category')
                      .eq('wa_message_id', waMsgId)
                      .maybeSingle();

                    const { data: updatedMsg } = await supabaseAdmin
                      .from('whatsapp_messages')
                      .update({
                        status: statusStr,
                        pricing_category: pricingCategory,
                        billable: isBillable,
                        error_details: errorObj,
                      })
                      .eq('wa_message_id', waMsgId)
                      .select('tenant_id')
                      .maybeSingle();

                    const tenantId = updatedMsg?.tenant_id;
                    const alreadyCategorised = Boolean(existingMsg?.pricing_category);
                    if (tenantId && pricingCategory && !alreadyCategorised) {
                      const today = new Date().toISOString().split('T')[0];
                      const { data: existingUsage } = await supabaseAdmin
                        .from('whatsapp_usage_daily')
                        .select('id, by_category, outbound')
                        .eq('tenant_id', tenantId)
                        .eq('date', today)
                        .maybeSingle();

                      const currentCat = existingUsage?.by_category || {
                        service: 0,
                        utility: 0,
                        marketing: 0,
                        authentication: 0,
                      };
                      currentCat[pricingCategory] = (currentCat[pricingCategory] || 0) + 1;

                      await supabaseAdmin.from('whatsapp_usage_daily').upsert(
                        {
                          tenant_id: tenantId,
                          date: today,
                          outbound: existingUsage?.outbound || 0,
                          by_category: currentCat,
                          updated_at: new Date().toISOString(),
                        },
                        { onConflict: 'tenant_id,date' }
                      );
                    }
                  } catch (statusErr) {
                    console.warn('[Meta Webhook] Status update warning:', statusErr);
                  }
                }

                if (!value.messages) {
                  return NextResponse.json({ status: 'statuses_processed' }, { status: 200 });
                }
              }

              // B. Process Inbound Messages
              if (value.messages && Array.isArray(value.messages)) {
                for (const msg of value.messages) {
                  const phoneNumberId = value.metadata?.phone_number_id;
                  const senderPhone = msg.from; // Customer's phone number
                  const messageId = msg.id;
                  const contactName = value.contacts?.[0]?.profile?.name || 'Customer';

                  // 1. Deduplication / Idempotency check
                  if (messageId) {
                    const { data: existingMsg } = await supabaseAdmin
                      .from('whatsapp_messages')
                      .select('id')
                      .eq('wa_message_id', messageId)
                      .maybeSingle();

                    if (existingMsg) {
                      console.log(`[Meta Webhook] Duplicate WhatsApp message ${messageId} ignored.`);
                      continue;
                    }
                  }

                  let incomingText = '';
                  if (msg.type === 'text') {
                    incomingText = msg.text?.body || '';
                  } else if (msg.type === 'button') {
                    incomingText = msg.button?.text || '';
                  } else if (msg.type === 'interactive') {
                    incomingText =
                      msg.interactive?.button_reply?.title ||
                      msg.interactive?.list_reply?.title ||
                      '';
                  }

                  if (!incomingText) continue;

                  console.log(
                    `[Meta WhatsApp Inbound] From ${senderPhone} to phoneId ${phoneNumberId}: "${incomingText}"`
                  );

                  // 2. Resolve Tenant Account from whatsapp_accounts only (WA-1)
                  const waAccount = await findWhatsAppAccountByPhoneNumberId(supabaseAdmin, phoneNumberId);
                  if (!waAccount) {
                    logUnmatchedWhatsAppPhoneNumberId(phoneNumberId);
                    continue;
                  }

                  const waTenantId = waAccount.tenant_id;
                  const waAccountStatus = waAccount.status || undefined;
                  let waDecryptedToken: string | undefined;
                  if (waAccount.business_token_enc) {
                    try {
                      waDecryptedToken = decryptToken(waAccount.business_token_enc);
                    } catch {
                      console.warn('[Meta Webhook] Token decrypt error for matched WhatsApp account', {
                        phoneNumberId: phoneNumberId || 'missing',
                      });
                    }
                  }

                  // 3. Upsert whatsapp_contacts & track 24h customer service window
                  let contactId: string | null = null;
                  let isOptedOut = false;
                  const lastInboundAt = parseWhatsAppInboundAt(msg.timestamp);

                  if (waTenantId) {
                    try {
                      const { data: contact } = await supabaseAdmin
                        .from('whatsapp_contacts')
                        .upsert(
                          {
                            tenant_id: waTenantId,
                            wa_id: senderPhone,
                            profile_name: contactName,
                            last_inbound_at: lastInboundAt.toISOString(),
                            updated_at: new Date().toISOString(),
                          },
                          { onConflict: 'tenant_id,wa_id' }
                        )
                        .select('id, opted_out')
                        .single();

                      if (contact) {
                        contactId = contact.id;
                        isOptedOut = Boolean(contact.opted_out);
                      }
                    } catch (cErr) {
                      console.warn('[Meta Webhook] Contact upsert error:', cErr);
                    }
                  }

                  // 4. Opt-Out (STOP / UNSUBSCRIBE) & Opt-In (START) Handling
                  const normalizedText = incomingText.trim().toUpperCase();
                  if (
                    normalizedText === 'STOP' ||
                    normalizedText === 'UNSUBSCRIBE' ||
                    normalizedText === 'CANCEL' ||
                    normalizedText === 'QUIT'
                  ) {
                    if (waTenantId && contactId) {
                      await supabaseAdmin
                        .from('whatsapp_contacts')
                        .update({ opted_out: true, opted_out_at: new Date().toISOString() })
                        .eq('id', contactId);
                    }

                    // Record inbound message
                    await recordInboundWhatsAppMessage(supabaseAdmin, waTenantId, contactId, messageId, incomingText);

                    // Acknowledge opt-out via WhatsApp using the owning business token only
                    const dispatchToken = resolveWhatsAppBusinessAccessToken(waDecryptedToken);
                    if (dispatchToken && phoneNumberId) {
                      await dispatchWhatsAppCustomerReply({
                        phoneNumberId,
                        to: senderPhone,
                        accessToken: dispatchToken,
                        lastInboundAt,
                        freeFormText:
                          'You have been unsubscribed from automated messages. Reply START to resubscribe.',
                        customerName: contactName,
                      });
                    }
                    continue;
                  }

                  if (normalizedText === 'START') {
                    if (waTenantId && contactId) {
                      await supabaseAdmin
                        .from('whatsapp_contacts')
                        .update({ opted_out: false, opted_out_at: null })
                        .eq('id', contactId);
                    }

                    await recordInboundWhatsAppMessage(supabaseAdmin, waTenantId, contactId, messageId, incomingText);

                    const dispatchToken = resolveWhatsAppBusinessAccessToken(waDecryptedToken);
                    if (dispatchToken && phoneNumberId) {
                      await dispatchWhatsAppCustomerReply({
                        phoneNumberId,
                        to: senderPhone,
                        accessToken: dispatchToken,
                        lastInboundAt,
                        freeFormText:
                          'Welcome back! You have resubscribed to messages. How can we help you today? 😊',
                        customerName: contactName,
                      });
                    }
                    continue;
                  }

                  // If user is opted out, do not dispatch automated AI response
                  if (isOptedOut) {
                    console.log(`[Meta Webhook] User ${senderPhone} has opted out. Skipping response.`);
                    await recordInboundWhatsAppMessage(supabaseAdmin, waTenantId, contactId, messageId, incomingText);
                    continue;
                  }

                  // Record inbound message in whatsapp_messages & increment daily usage
                  await recordInboundWhatsAppMessage(supabaseAdmin, waTenantId, contactId, messageId, incomingText);

                  const replyGate = await evaluateWhatsAppReplyGate(
                    { tenantId: waTenantId, accountStatus: waAccountStatus },
                    supabaseAdmin,
                  );
                  if (!replyGate.allowed) {
                    logWhatsAppReplyBlocked(waTenantId, replyGate.reason);
                    await notifyWhatsAppRepliesBlockedOnce(waTenantId, replyGate.reason);
                    continue;
                  }

                  const allowance = await checkWhatsAppAllowance(waTenantId, supabaseAdmin);
                  if (!allowance.allowed) {
                    console.warn('[Meta Webhook] WhatsApp AI reply skipped: allowance', {
                      tenantId: waTenantId,
                      reason: allowance.reason,
                    });
                    await observeWhatsAppBalanceAfterUse(waTenantId, supabaseAdmin);
                    await notifyWhatsAppMessageTaken({
                      tenantId: waTenantId,
                      messageId: messageId || `missing-${Date.now()}`,
                      customerPhone: senderPhone,
                      messageBody: incomingText,
                    });
                    const runoutToken = resolveWhatsAppBusinessAccessToken(waDecryptedToken);
                    if (runoutToken && phoneNumberId) {
                      const { data: runoutTenant } = await supabaseAdmin
                        .from('tenants')
                        .select('company_name, booking_url')
                        .eq('id', waTenantId)
                        .maybeSingle();
                      const sendResult = await dispatchWhatsAppCustomerReply({
                        phoneNumberId,
                        to: senderPhone,
                        accessToken: runoutToken,
                        lastInboundAt,
                        freeFormText: WHATSAPP_RUNOUT_CUSTOMER_REPLY,
                        customerName: contactName,
                        businessName: runoutTenant?.company_name || undefined,
                        bookingUrl: runoutTenant?.booking_url || undefined,
                      });
                      if (sendResult.success && sendResult.data?.messages?.[0]?.id) {
                        await supabaseAdmin.from('whatsapp_messages').insert({
                          tenant_id: waTenantId,
                          contact_id: contactId || null,
                          wa_message_id: sendResult.data.messages[0].id,
                          direction: 'outbound',
                          type: sendResult.mode === 'template' ? 'template' : 'text',
                          status: 'sent',
                          body: sendResult.body,
                          billable: false,
                        });
                      }
                    }
                    continue;
                  }

                  // 5. WhatsApp replies use the shared booking engine after WA-1/2/3 gates.
                  const replyToken = resolveWhatsAppBusinessAccessToken(waDecryptedToken);
                  await handleWhatsAppAssistantReply({
                    supabaseAdmin,
                    tenantId: waTenantId,
                    phoneNumberId: phoneNumberId || '',
                    senderPhone,
                    senderName: contactName,
                    incomingText,
                    messageId,
                    accessToken: replyToken,
                    contactId,
                    lastInboundAt,
                    mockModelReply,
                    mockPass2Reply,
                  });
                }
              }
            }
          }
        }

        // -------------------------------------------------------------
        // 2. FACEBOOK MESSENGER & INSTAGRAM MESSAGING PARSING
        // -------------------------------------------------------------
        if (entry.messaging && Array.isArray(entry.messaging)) {
          const isInstagram = payload.object === 'instagram';
          const channel = isInstagram ? 'instagram' : 'messenger';

          for (const event of entry.messaging) {
            // Ignore delivery / read echoes
            if (event.delivery || event.read || event.message?.is_echo) {
              continue;
            }

            const senderId = event.sender?.id;
            const recipientId = event.recipient?.id;
            const incomingText = event.message?.text || event.postback?.title || '';
            const messageId = event.message?.mid;

            if (!incomingText || !senderId) continue;

            console.log(
              `[Meta ${channel.toUpperCase()} Inbound] From ${senderId} to ${recipientId}: "${incomingText}"`
            );

            await processMessageJourney({
              supabaseAdmin,
              channel,
              userSessionId: `${channel}_${senderId}`,
              senderId,
              senderName: isInstagram ? 'Instagram User' : 'Facebook User',
              recipientId,
              incomingText,
              messageId,
            });
          }
        }
      }
    }

    return NextResponse.json({ success: true, processed: true }, { status: 200 });
  } catch (error: any) {
    console.error('[Meta Webhook API] Error handling webhook:', error);
    return NextResponse.json(
      { error: error.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}

/**
 * Records an inbound WhatsApp message in the whatsapp_messages table and updates daily usage.
 */
async function recordInboundWhatsAppMessage(
  supabaseAdmin: any,
  tenantId?: string,
  contactId?: string | null,
  messageId?: string,
  incomingText?: string
) {
  if (!tenantId || !messageId) return;
  try {
    await supabaseAdmin.from('whatsapp_messages').insert({
      tenant_id: tenantId,
      contact_id: contactId || null,
      wa_message_id: messageId,
      direction: 'inbound',
      type: 'text',
      status: 'received',
      body: incomingText,
    });

    const today = new Date().toISOString().split('T')[0];
    const { data: usage } = await supabaseAdmin
      .from('whatsapp_usage_daily')
      .select('id, inbound')
      .eq('tenant_id', tenantId)
      .eq('date', today)
      .maybeSingle();

    await supabaseAdmin.from('whatsapp_usage_daily').upsert(
      {
        tenant_id: tenantId,
        date: today,
        inbound: (usage?.inbound || 0) + 1,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'tenant_id,date' }
    );
  } catch (err) {
    console.warn('[Meta Webhook] Inbound message record warning:', err);
  }
}

/**
 * Core Conversational Journey Engine
 * Resolves Chatbot -> Retrieves RAG Chunks -> Generates Gemini Response -> Dispatches Outbound Message
 */
async function processMessageJourney(params: {
  supabaseAdmin: any;
  channel: 'whatsapp' | 'instagram' | 'messenger';
  userSessionId: string;
  senderId: string;
  senderName: string;
  phoneNumberId?: string;
  displayPhone?: string;
  recipientId?: string;
  incomingText: string;
  messageId?: string;
  waTenantId?: string;
  waDecryptedToken?: string;
  waAccountStatus?: string;
  contactId?: string | null;
}) {
  const {
    supabaseAdmin,
    channel,
    userSessionId,
    senderId,
    senderName,
    phoneNumberId,
    recipientId,
    incomingText,
    messageId,
    waTenantId,
    waDecryptedToken,
    contactId,
  } = params;

  // 1. Resolve Tenant & Chatbot
  let chatbot: any = null;
  let tenant: any = null;

  if (channel === 'whatsapp') {
    if (!waTenantId) {
      logUnmatchedWhatsAppPhoneNumberId(phoneNumberId);
      return { success: false, replyText: '' };
    }

    const { data: tenantRow } = await supabaseAdmin
      .from('tenants')
      .select('*')
      .eq('id', waTenantId)
      .maybeSingle();
    tenant = tenantRow;

    if (phoneNumberId) {
      const { data: bot } = await supabaseAdmin
        .from('chatbots')
        .select('*')
        .eq('tenant_id', waTenantId)
        .eq('whatsapp_phone_number_id', phoneNumberId)
        .limit(1)
        .maybeSingle();
      chatbot = bot;

      if (!chatbot) {
        const { data: jsonBot } = await supabaseAdmin
          .from('chatbots')
          .select('*')
          .eq('tenant_id', waTenantId)
          .eq('configuration_json->>whatsapp_phone_number_id', phoneNumberId)
          .limit(1)
          .maybeSingle();
        chatbot = jsonBot;
      }
    }

    if (!chatbot) {
      const { data: tenantBot } = await supabaseAdmin
        .from('chatbots')
        .select('*')
        .eq('tenant_id', waTenantId)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      chatbot = tenantBot;
    }

    if (!chatbot) {
      console.warn('[Meta Webhook] Matched WhatsApp account has no chatbot for this tenant', {
        phoneNumberId: phoneNumberId || 'missing',
        tenantId: waTenantId,
      });
      return { success: false, replyText: '' };
    }
  } else if (channel === 'instagram') {
    if (recipientId) {
      const { data: bot } = await supabaseAdmin
        .from('chatbots')
        .select('*, tenants(*)')
        .eq('instagram_account_id', recipientId)
        .limit(1)
        .maybeSingle();
      if (bot) {
        chatbot = bot;
        tenant = bot.tenants;
      } else {
        const { data: jsonBot } = await supabaseAdmin
          .from('chatbots')
          .select('*, tenants(*)')
          .eq('configuration_json->>instagram_account_id', recipientId)
          .limit(1)
          .maybeSingle();
        if (jsonBot) {
          chatbot = jsonBot;
          tenant = jsonBot.tenants;
        }
      }
    }
  } else if (channel === 'messenger') {
    if (recipientId) {
      const { data: bot } = await supabaseAdmin
        .from('chatbots')
        .select('*, tenants(*)')
        .eq('messenger_page_id', recipientId)
        .limit(1)
        .maybeSingle();
      if (bot) {
        chatbot = bot;
        tenant = bot.tenants;
      } else {
        const { data: jsonBot } = await supabaseAdmin
          .from('chatbots')
          .select('*, tenants(*)')
          .eq('configuration_json->>messenger_page_id', recipientId)
          .limit(1)
          .maybeSingle();
        if (jsonBot) {
          chatbot = jsonBot;
          tenant = jsonBot.tenants;
        }
      }
    }
  }

  // Instagram and Messenger keep the previous unmatched fallback. WhatsApp never uses it.
  if (!chatbot && channel !== 'whatsapp') {
    const { data: fallbackBot } = await supabaseAdmin
      .from('chatbots')
      .select('*, tenants(*)')
      .neq('id', '00000000-0000-0000-0000-000000000000')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (fallbackBot) {
      chatbot = fallbackBot;
      tenant = fallbackBot.tenants;
    }
  }

  const tenantId = channel === 'whatsapp' ? waTenantId : tenant?.id || chatbot?.tenant_id;
  const chatbotId = chatbot?.id;
  const botName = chatbot?.name || tenant?.company_name || 'StyleFlo Assistant';

  // WhatsApp uses only the owning business token. Other Meta channels keep their existing token order.
  const metaAccessToken =
    channel === 'whatsapp'
      ? resolveWhatsAppBusinessAccessToken(waDecryptedToken)
      : waDecryptedToken ||
        chatbot?.meta_access_token ||
        tenant?.meta_access_token ||
        process.env.META_ACCESS_TOKEN ||
        process.env.META_WHATSAPP_TOKEN;

  // 2. Mark incoming WhatsApp message as read (blue double ticks)
  if (channel === 'whatsapp' && phoneNumberId && messageId && metaAccessToken) {
    markWhatsAppMessageAsRead(phoneNumberId, messageId, metaAccessToken).catch(() => {});
  }

  // 3. Find or Create Conversation Record
  let conversationId: string | null = null;
  if (tenantId && chatbotId) {
    const { data: existingConv } = await supabaseAdmin
      .from('conversations')
      .select('id')
      .eq('chatbot_id', chatbotId)
      .eq('tenant_id', tenantId)
      .eq('user_session_id', userSessionId)
      .maybeSingle();

    if (existingConv) {
      conversationId = existingConv.id;
    } else {
      const { data: newConv } = await supabaseAdmin
        .from('conversations')
        .insert({
          chatbot_id: chatbotId,
          tenant_id: tenantId,
          user_session_id: userSessionId,
        })
        .select('id')
        .single();

      if (newConv) {
        conversationId = newConv.id;
      }
    }

    // Insert user incoming message
    if (conversationId) {
      await supabaseAdmin.from('messages').insert({
        conversation_id: conversationId,
        tenant_id: tenantId,
        sender_type: 'user',
        text_content: incomingText,
      });
    }
  }

  // 4. Retrieve Vector Knowledge Base Context (RAG)
  let contextText = '';
  if (chatbotId && tenantId) {
    try {
      const { embedding } = await embed({
        model: google.textEmbeddingModel('text-embedding-004'),
        value: incomingText,
      });

      const { data: chunks } = await supabaseAdmin.rpc('match_documents', {
        query_embedding: embedding,
        match_threshold: 0.35,
        match_count: 4,
        targeting_tenant_id: tenantId,
        targeting_chatbot_id: chatbotId,
      });

      if (chunks && chunks.length > 0) {
        contextText = chunks.map((c: any) => c.content).join('\n');
      }
    } catch (err: any) {
      console.warn('[Meta Webhook] Vector RAG embedding fallback:', err.message);
      const { data: fallbackChunks } = await supabaseAdmin
        .from('document_chunks')
        .select('content')
        .eq('chatbot_id', chatbotId)
        .limit(4);

      if (fallbackChunks) {
        contextText = fallbackChunks.map((c: any) => c.content).join('\n');
      }
    }
  }

  // 5. Fetch recent chat history
  let historyPrompt = '';
  if (conversationId) {
    const { data: history } = await supabaseAdmin
      .from('messages')
      .select('sender_type, text_content')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(6);

    if (history) {
      historyPrompt = history
        .slice()
        .reverse()
        .map((h: any) => `${h.sender_type === 'user' ? 'Customer' : 'Assistant'}: ${h.text_content}`)
        .join('\n');
    }
  }

  // 6. Generate Response using Gemini
  const channelDisplay =
    channel === 'whatsapp'
      ? 'WhatsApp'
      : channel === 'instagram'
      ? 'Instagram DM'
      : 'Facebook Messenger';

  const systemInstruction = `
You are the official 24/7 AI Assistant for ${botName}.
You are interacting with a client via ${channelDisplay}.
Customer Name: ${senderName}.

YOUR GOAL:
Provide warm, professional, helpful assistance. Answer questions regarding services, pricing, appointments, opening hours, or general inquiries.

RULES FOR MESSAGING APPS (${channelDisplay}):
1. Keep replies conversational, helpful, and concise (1 to 3 short paragraphs or clear bullet points).
2. Emojis are encouraged and natural for ${channelDisplay}.
3. NO markdown headers (#), HTML tags, or excessive formatting. Plain clean text with simple bullet points (- or •) is best.
4. If you have knowledge context, use it accurately:
"""
${contextText}
"""
5. If the customer wants to book, guide them to provide their preferred date, time, and service or visit the booking link.
`;

  let replyText = `Hi ${senderName}! Thanks for reaching out to ${botName}. How can I help you today? 😊`;

  try {
    const { text: aiResponse } = await generateText({
      model: google('gemini-flash-latest'),
      system: systemInstruction,
      prompt: `Recent Chat History:\n${historyPrompt}\n\nLatest Customer Message: ${incomingText}`,
    });

    if (aiResponse) {
      replyText = aiResponse.trim();
    }
  } catch (llmErr: any) {
    console.error('[Meta Webhook] Gemini generation error:', llmErr.message);
  }

  // 7. Save Assistant Reply to Supabase
  if (conversationId && tenantId) {
    await supabaseAdmin.from('messages').insert({
      conversation_id: conversationId,
      tenant_id: tenantId,
      sender_type: 'bot',
      text_content: replyText,
    });
  }

  // 8. Dispatch Outbound Reply to Meta Graph API
  if (metaAccessToken) {
    if (channel === 'whatsapp') {
      const targetPhoneId = phoneNumberId;
      if (targetPhoneId) {
        const sendResult = await sendWhatsAppMessage({
          phoneNumberId: targetPhoneId,
          to: senderId,
          text: replyText,
          accessToken: metaAccessToken,
        });

        // Record outbound message in whatsapp_messages & increment daily usage
        if (sendResult.success && sendResult.data?.messages?.[0]?.id) {
          const outboundMsgId = sendResult.data.messages[0].id;
          const resolvedTenantId = waTenantId;
          if (resolvedTenantId) {
            try {
              await supabaseAdmin.from('whatsapp_messages').insert({
                tenant_id: resolvedTenantId,
                contact_id: contactId || null,
                wa_message_id: outboundMsgId,
                direction: 'outbound',
                type: 'text',
                status: 'sent',
                body: replyText,
                billable: false,
              });

              await recordOutboundWhatsAppAiUsage(supabaseAdmin, resolvedTenantId);

              const today = new Date().toISOString().split('T')[0];
              const { data: usage } = await supabaseAdmin
                .from('whatsapp_usage_daily')
                .select('id, outbound')
                .eq('tenant_id', resolvedTenantId)
                .eq('date', today)
                .maybeSingle();

              await supabaseAdmin.from('whatsapp_usage_daily').upsert(
                {
                  tenant_id: resolvedTenantId,
                  date: today,
                  outbound: (usage?.outbound || 0) + 1,
                  updated_at: new Date().toISOString(),
                },
                { onConflict: 'tenant_id,date' }
              );
            } catch (err) {
              console.warn('[Meta Webhook] Outbound usage record error:', err);
            }
          }
        }
      } else {
        console.warn('[Meta Webhook] No target WhatsApp Phone Number ID available for dispatch');
      }
    } else if (channel === 'messenger') {
      await sendMessengerMessage({
        recipientId: senderId,
        text: replyText,
        accessToken: metaAccessToken,
        pageId: recipientId,
      });
    } else if (channel === 'instagram') {
      await sendInstagramMessage({
        recipientId: senderId,
        text: replyText,
        accessToken: metaAccessToken,
        igAccountId: recipientId,
      });
    }
  } else {
    console.warn(
      `[Meta Webhook] No Meta Access Token configured for tenant ${tenantId}. Message saved to DB but outbound dispatch skipped.`
    );
  }

  return { success: true, replyText };
}
