import { NextResponse } from 'next/server';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { requireTenantRole } from '@/lib/auth/require-tenant-role';
import { buildCheckoutLineDescription } from '@/lib/addon-text';
import { applyPublicAddonFilter, isAddonSellable } from '@/lib/addons/public-catalogue';
import { buildBoltOnCheckoutMetadata } from '@/lib/billing/bolt-on';
import { billingCorsHeaders } from '@/lib/billing/app-origin-cors';
import { portalEnvFromRequest, resolvePortalConfigurationId } from '@/lib/billing/portal-config';
import { publicAppPath, safePublicReturnUrl } from '@/lib/env/public-app-url';
import { checkoutContinuePath } from '@/lib/auth/safe-redirect';
import {
  clientStripePriceIds,
  loadAllowlistedStripePriceIds,
} from '@/lib/billing/checkout-price-allowlist';
import {
  applyStripeCheckoutInvoicePresentation,
  buildStripeCustomerInvoiceSettings,
} from '@/lib/billing/stripe-invoice-presentation';
import {
  attachGuestSubscriptionCustomerByEmail,
  ensureTenantStripeCustomerForSubscription,
} from '@/lib/billing/stripe-tenant-customer';
import { lookupHasActiveFoundationSubscription } from '@/lib/billing/foundation-subscription';
import {
  billingCheckoutRateLimit,
  billingClientIp,
  billingPortalRateLimit,
  billingUnauthRateLimit,
  consumeMemoryRateLimit,
} from '@/lib/security/billing-rate-limit';
import {
  buildAddonCheckoutLineItem,
  shouldApplyCustomCheckoutPrice,
} from '@/lib/billing/stripe-addon-checkout';
import { resolveSlidingCheckoutFromCatalog } from '@/lib/billing/sliding-addon-tiers';
import {
  applyFoundationCheckoutTrial,
  foundationCheckoutTrialPeriodDays,
} from '@/lib/billing/signup-checkout-gate';

export const dynamic = 'force-dynamic';

function corsHeaders(req: Request) {
  return billingCorsHeaders(req);
}

function getSupabase() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Supabase environment variables are missing');
  }
  return createClient(supabaseUrl, supabaseKey);
}

function appendQueryParams(baseUrl: string, queryParams: string): string {
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}${queryParams}`;
}

function parseAddonIds(input: any): string[] {
  if (!input) return [];
  if (Array.isArray(input)) return input.map(s => String(s).trim()).filter(Boolean);
  if (typeof input === 'string') {
    return input.split(',').map(s => s.trim()).filter(Boolean);
  }
  return [];
}

function dashboardPathForAddon(addonCatalogId: string): string {
  if (
    addonCatalogId === 'google_calendar_addon' ||
    addonCatalogId === 'microsoft_calendar_addon'
  ) {
    return '/dashboard?tab=scheduling';
  }
  if (addonCatalogId === 'data_pack_500') {
    return '/dashboard?tab=crawler';
  }
  if (
    addonCatalogId === 'landline_addon' ||
    addonCatalogId === 'mobile_addon' ||
    addonCatalogId.startsWith('voice_pack') ||
    addonCatalogId.startsWith('sms_pack')
  ) {
    return '/dashboard?tab=telephony';
  }
  return '/dashboard?tab=billing';
}

function planCheckoutCancelUrl(returnUrl: string | undefined | null): string {
  const registerUrl = publicAppPath('/register');
  const safe = safePublicReturnUrl(returnUrl, registerUrl);
  try {
    const path = new URL(safe).pathname;
    if (path === '/payment-confirmed' || path === '/app') return registerUrl;
    return safe;
  } catch {
    return registerUrl;
  }
}

function isPlaywrightStripeMock(apiKey: string): boolean {
  return process.env.PLAYWRIGHT_TEST === 'true' && apiKey === 'sk_test_mock';
}

function checkoutRateNonce(req: Request): string {
  if (process.env.PLAYWRIGHT_TEST !== 'true') return '';
  return (req.headers.get('x-test-billing-rate-key') || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

function checkoutRateKey(req: Request, suffix: string): string {
  return `billing:checkout:${suffix}:${billingClientIp(req)}:${checkoutRateNonce(req)}`;
}

function signedOutCheckoutLogin(req: Request): NextResponse {
  const next = checkoutContinuePath(req.url);
  return NextResponse.redirect(publicAppPath(`/login?next=${encodeURIComponent(next)}`), 303);
}

function mockStripeCheckoutRedirect(tenantId: string, email?: string | null): NextResponse {
  const response = NextResponse.redirect('https://checkout.stripe.com/c/pay/cs_test_mock', 303);
  response.headers.set('x-checkout-tenant-id', tenantId);
  if (email) response.headers.set('x-checkout-customer-email', email);
  return response;
}

function withCheckoutInvoicePresentation(
  sessionParams: Stripe.Checkout.SessionCreateParams,
): Stripe.Checkout.SessionCreateParams {
  applyStripeCheckoutInvoicePresentation(sessionParams);
  return sessionParams;
}

type SubscriptionCheckoutCustomerHints = {
  tenantId?: string;
  customerId?: string | null;
  email?: string | null;
};

async function prepareSubscriptionCheckoutCustomer(
  stripe: Stripe,
  apiKey: string,
  supabase: ReturnType<typeof getSupabase>,
  sessionParams: Stripe.Checkout.SessionCreateParams,
  hints: SubscriptionCheckoutCustomerHints,
): Promise<void> {
  if (sessionParams.mode !== 'subscription' || isPlaywrightStripeMock(apiKey)) {
    return;
  }
  const email =
    hints.email ||
    (typeof sessionParams.customer_email === 'string' ? sessionParams.customer_email : undefined);

  let customerId: string | undefined;
  if (hints.tenantId) {
    customerId = await ensureTenantStripeCustomerForSubscription(stripe, supabase, {
      tenantId: hints.tenantId,
      stripeCustomerId:
        hints.customerId ||
        (typeof sessionParams.customer === 'string' ? sessionParams.customer : undefined),
      email,
    });
  } else {
    await attachGuestSubscriptionCustomerByEmail(stripe, sessionParams, email);
    return;
  }

  if (customerId) {
    sessionParams.customer = customerId;
    delete sessionParams.customer_email;
  }
}

export async function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}

export async function GET(req: Request) {
  try {
    const ipAllowed = consumeMemoryRateLimit(
      checkoutRateKey(req, 'get:ip'),
      billingCheckoutRateLimit(req),
    );
    if (!ipAllowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: corsHeaders(req) });
    }

    const auth = await requireTenantRole(req, ['owner', 'admin']);
    if (!auth.ok) {
      if (auth.response.status === 401) {
        return signedOutCheckoutLogin(req);
      }
      return withCors(req, auth.response);
    }

    const userAllowed = consumeMemoryRateLimit(
      checkoutRateKey(req, `get:user:${auth.userId}`),
      billingCheckoutRateLimit(req),
    );
    if (!userAllowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: corsHeaders(req) });
    }

    const apiKey = process.env.STRIPE_SECRET_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'Stripe API key not configured on server' }, { status: 500, headers: corsHeaders(req) });
    }

    const { searchParams } = new URL(req.url);
    const returnUrl = searchParams.get('return_url') || searchParams.get('returnUrl');
    const rawAddons = searchParams.get('addons') || searchParams.get('addonCatalogIds');
    const customerEmail = auth.email || undefined;
    const tenantId = auth.tenantId;
    const selectedAddonIds = parseAddonIds(rawAddons);

    const stripe = new Stripe(apiKey, {
      apiVersion: '2023-10-16' as any,
    });

    const supabase = getSupabase();

    // Fetch Foundation plan pricing from subscription_tiers
    const { data: tiers, error: tierError } = await supabase
      .from('subscription_tiers')
      .select('id, name, monthly_price')
      .in('id', ['foundation', 'base_tier'])
      .eq('is_active', true);

    const foundationTier = tiers?.find(t => t.id === 'foundation') || tiers?.find(t => t.id === 'base_tier');
    if (tierError || !foundationTier || foundationTier.monthly_price == null) {
      return NextResponse.json({ error: 'Pricing unavailable' }, { status: 503, headers: corsHeaders(req) });
    }

    const foundationUnitAmount = Math.round(Number(foundationTier.monthly_price) * 100);
    const foundationName = `StyleFlo ${foundationTier.name || 'Foundation Plan'}`;

    const priceData: Stripe.Checkout.SessionCreateParams.LineItem.PriceData = {
      currency: 'gbp',
      product_data: {
        name: foundationName,
        description: '24/7 AI Receptionist Automation with Web Chatbot, Knowledge Base & Modular Bolt-ons',
        metadata: {
          plan_tier: 'base_tier',
          tier: 'base_tier',
          type: 'subscription',
        },
      },
      unit_amount: foundationUnitAmount,
      recurring: {
        interval: 'month',
      },
    };

    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [
      {
        price_data: priceData,
        quantity: 1,
      },
    ];

    // Query addon_catalog in Supabase to ensure prices are driven from /superadmin values
    if (selectedAddonIds.length > 0) {
      const { data: dbAddons, error: addonError } = await supabase
        .from('addon_catalog')
        .select('id, name, description, monthly_price_pence, category, is_active, is_sliding, stripe_price_id, stripe_product_id')
        .in('id', selectedAddonIds);

      if (addonError || !dbAddons) {
        return NextResponse.json({ error: 'Pricing unavailable' }, { status: 503, headers: corsHeaders(req) });
      }

      const dbAddonMap = new Map(dbAddons.map(a => [a.id, a]));

      for (const addonId of selectedAddonIds) {
        const addon = dbAddonMap.get(addonId);
        if (!addon) {
          return NextResponse.json({ error: `Add-on not found in catalog: ${addonId}` }, { status: 400, headers: corsHeaders(req) });
        }

        if (!isAddonSellable(addon)) {
          return NextResponse.json({ error: 'This add-on is not available' }, { status: 400, headers: corsHeaders(req) });
        }

        if (addon.category === 'voice_pack' || addon.category === 'sms_pack' || addon.id.startsWith('voice_pack') || addon.id.startsWith('sms_pack')) {
          return NextResponse.json({ error: 'This pack can be bought from your dashboard after you sign up' }, { status: 400, headers: corsHeaders(req) });
        }

        const built = buildAddonCheckoutLineItem({
          addon,
          unitAmountPence: addon.monthly_price_pence,
          description: buildCheckoutLineDescription(addon),
          recurring: true,
          metadata: {
            addon_catalog_id: addon.id,
            category: addon.category || '',
            type: 'addon',
          },
        });
        if (!built.ok) {
          return NextResponse.json({ error: built.error }, { status: built.status, headers: corsHeaders(req) });
        }
        lineItems.push(built.lineItem);
      }
    }

    const sessionMetadata: Record<string, string> = {
      tenant_id: tenantId,
      plan_tier: 'base_tier',
      plan: 'foundation',
    };
    if (selectedAddonIds.length > 0) {
      sessionMetadata.selected_addons = selectedAddonIds.join(',');
    }

    const defaultConfirmedUrl = publicAppPath('/payment-confirmed');
    const targetSuccessUrl = safePublicReturnUrl(returnUrl, defaultConfirmedUrl);
    const targetCancelUrl = planCheckoutCancelUrl(returnUrl);
    const checkoutMissingUrlFallback = publicAppPath('/register?checkout_error=1');

    const getSessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: 'subscription',
      payment_method_types: ['card'],
      customer_email: customerEmail || undefined,
      line_items: lineItems,
      subscription_data: {
        metadata: sessionMetadata,
      },
      metadata: sessionMetadata,
      success_url: appendQueryParams(targetSuccessUrl, 'checkout_status=success&session_id={CHECKOUT_SESSION_ID}'),
      cancel_url: appendQueryParams(targetCancelUrl, 'checkout_status=cancelled'),
    };
    applyFoundationCheckoutTrial(getSessionParams);
    withCheckoutInvoicePresentation(getSessionParams);
    await prepareSubscriptionCheckoutCustomer(stripe, apiKey, supabase, getSessionParams, {
      tenantId,
      email: customerEmail,
    });

    if (isPlaywrightStripeMock(apiKey)) {
      return mockStripeCheckoutRedirect(tenantId, customerEmail);
    }

    const session = await stripe.checkout.sessions.create(getSessionParams);

    return NextResponse.redirect(session.url || checkoutMissingUrlFallback, 303);
  } catch {
    console.error('[billing checkout] get failed');
    return NextResponse.json({ error: 'Failed to initiate checkout' }, { status: 500, headers: corsHeaders(req) });
  }
}

function withCors(req: Request, response: NextResponse) {
  const headers = corsHeaders(req);
  Object.entries(headers).forEach(([key, value]) => response.headers.set(key, value));
  return response;
}

export async function POST(req: Request) {
  try {
    const auth = await requireTenantRole(req, ['owner', 'admin']);
    if (!auth.ok) {
      if (auth.response.status === 401) {
        const allowed = consumeMemoryRateLimit(
          `billing:401:ip:${billingClientIp(req)}`,
          billingUnauthRateLimit(),
        );
        if (!allowed) {
          return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: corsHeaders(req) });
        }
      }
      return withCors(req, auth.response);
    }

    const apiKey = process.env.STRIPE_SECRET_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'Stripe API key not configured on server' }, { status: 500, headers: corsHeaders(req) });
    }

    const body = await req.json().catch(() => ({}));
    const {
      plan,
      planTier,
      tier,
      priceId,
      addonPriceIds,
      addonCatalogId,
      returnUrl,
      action,
      customPricePence,
      customVoiceMinutes,
      customSms,
      autoTopup,
      autoTopupThreshold,
    } = body;
    const tenantId = auth.tenantId;
    const customerEmail = auth.email || undefined;

    const isPortal = action === 'portal';
    const rateKeyKind = isPortal ? 'portal' : 'checkout';
    const rateLimit = isPortal ? billingPortalRateLimit(req) : billingCheckoutRateLimit(req);
    const userAllowed = consumeMemoryRateLimit(`billing:${rateKeyKind}:user:${auth.userId}`, rateLimit);
    const tenantAllowed = consumeMemoryRateLimit(`billing:${rateKeyKind}:tenant:${tenantId}`, rateLimit);
    if (!userAllowed || !tenantAllowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: corsHeaders(req) });
    }

    const supabase = getSupabase();

    // Mode 3: Customer Portal
    if (action === 'portal') {
      const { configurationId } = resolvePortalConfigurationId(auth, portalEnvFromRequest(req));
      if (!configurationId) {
        return NextResponse.json({
          error: 'Billing portal is not configured.',
          code: 'portal_not_configured',
        }, { status: 503, headers: corsHeaders(req) });
      }

      const { data: tenant } = await supabase
        .from('tenants')
        .select('stripe_customer_id')
        .eq('id', tenantId)
        .maybeSingle();

      const stripeCustomerId = tenant?.stripe_customer_id;
      if (!stripeCustomerId) {
        return NextResponse.json({
          error: 'No Stripe billing profile found for this workspace yet.',
          code: 'no_billing_account',
          noCustomer: true,
        }, { status: 409, headers: corsHeaders(req) });
      }

      const defaultReturnUrl = publicAppPath('/dashboard?tab=billing');
      const portalParams: Stripe.BillingPortal.SessionCreateParams = {
        customer: stripeCustomerId,
        return_url: safePublicReturnUrl(returnUrl, defaultReturnUrl),
        configuration: configurationId,
      };

      if (isPlaywrightStripeMock(apiKey)) {
        return NextResponse.json({
          url: 'https://billing.stripe.com/p/session/test',
          configuration: configurationId,
        }, { headers: corsHeaders(req) });
      }

      const stripe = new Stripe(apiKey, {
        apiVersion: '2023-10-16' as any,
      });
      const session = await stripe.billingPortal.sessions.create(portalParams);
      return NextResponse.json({ url: session.url, configuration: configurationId }, { headers: corsHeaders(req) });
    }

    const stripe = new Stripe(apiKey, {
      apiVersion: '2023-10-16' as any,
    });

    // Mode 2: Add-on to existing subscription (Fixed or Sliding Scale)
    if (addonCatalogId) {
      const { data: rawAddon, error: rawError } = await supabase
        .from('addon_catalog')
        .select('*')
        .eq('id', addonCatalogId)
        .maybeSingle();

      if (rawError || !rawAddon || rawAddon.retired_at) {
        return NextResponse.json({ error: 'Add-on not found in catalog' }, { status: 404 });
      }

      if (!isAddonSellable(rawAddon)) {
        return NextResponse.json({ error: 'This add-on is not available' }, { status: 400, headers: corsHeaders(req) });
      }

      const addon = rawAddon;

      const { data: tenant } = await supabase
        .from('tenants')
        .select('stripe_customer_id, company_name')
        .eq('id', tenantId)
        .maybeSingle();

      let finalPricePence = addon.monthly_price_pence;
      let finalVoiceMinutes = addon.included_voice_minutes || 0;
      let finalSms = addon.included_sms || 0;

      // Validate client-supplied customPricePence against catalogue tiers (STYL-434 / STYL-230).
      if (shouldApplyCustomCheckoutPrice(addon, customPricePence)) {
        const resolved = resolveSlidingCheckoutFromCatalog(addon, customPricePence);
        if (!resolved.ok) {
          return NextResponse.json({ error: resolved.error }, { status: 400, headers: corsHeaders(req) });
        }
        finalPricePence = resolved.pricePence;
        if (addon.max_voice_minutes != null || addon.included_voice_minutes != null) {
          finalVoiceMinutes = resolved.voiceMinutes;
        }
        if (addon.max_sms != null || addon.included_sms != null) {
          finalSms = resolved.sms;
        }
      }

      if (addon.category === 'mobile' || addonCatalogId === 'mobile_addon') {
        finalVoiceMinutes = 0;
      }

      const isOneOff = 
        addon.category === 'sms_pack' || 
        addonCatalogId?.startsWith('sms_pack') ||
        addon.category === 'voice_pack' || 
        addonCatalogId?.startsWith('voice_pack');

      const lineDescription = buildCheckoutLineDescription(addon, {
        voiceMinutes: finalVoiceMinutes,
        sms: finalSms,
      });

      const lineBuild = buildAddonCheckoutLineItem({
        addon,
        unitAmountPence: finalPricePence,
        description: lineDescription,
        recurring: !isOneOff,
        metadata: {
          addon_catalog_id: addonCatalogId,
          tenant_id: tenantId,
        },
      });
      if (!lineBuild.ok) {
        return NextResponse.json({ error: lineBuild.error }, { status: lineBuild.status, headers: corsHeaders(req) });
      }
      const lineItem = lineBuild.lineItem;

      const defaultAppUrl = publicAppPath(dashboardPathForAddon(addonCatalogId));
      const targetSuccessUrl = safePublicReturnUrl(returnUrl, defaultAppUrl);
      const targetCancelUrl = safePublicReturnUrl(returnUrl, defaultAppUrl);

      const sessionMetadata = buildBoltOnCheckoutMetadata({
        tenantId,
        addonCatalogId,
        category: addon.category,
        isSliding: Boolean(addon.is_sliding),
        pricePence: finalPricePence,
        voiceMinutes: finalVoiceMinutes,
        sms: finalSms,
        isOneOff,
        autoTopup,
        autoTopupThreshold,
      });

      const sessionConfig: Stripe.Checkout.SessionCreateParams = {
        mode: isOneOff ? 'payment' : 'subscription',
        payment_method_types: ['card'],
        customer: tenant?.stripe_customer_id || undefined,
        customer_email: (!tenant?.stripe_customer_id && customerEmail) ? customerEmail : undefined,
        line_items: [lineItem],
        metadata: sessionMetadata,
        success_url: appendQueryParams(targetSuccessUrl, `checkout_status=success&addon_id=${addonCatalogId}&session_id={CHECKOUT_SESSION_ID}`),
        cancel_url: appendQueryParams(targetCancelUrl, `checkout_status=cancelled&addon_id=${addonCatalogId}`),
      };

      if (!isOneOff) {
        sessionConfig.subscription_data = {
          metadata: sessionMetadata,
        };
      } else {
        sessionConfig.payment_intent_data = {
          metadata: sessionMetadata,
        };
      }

      if (!tenant?.stripe_customer_id && !customerEmail) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('id')
          .eq('tenant_id', tenantId)
          .limit(1)
          .maybeSingle();

        if (profile?.id) {
          const { data: userData } = await supabase.auth.admin.getUserById(profile.id);
          if (userData?.user?.email) {
            sessionConfig.customer_email = userData.user.email;
          }
        }
      }

      // The local suite uses a placeholder key. A real Stripe test key still creates a live session.
      withCheckoutInvoicePresentation(sessionConfig);
      await prepareSubscriptionCheckoutCustomer(stripe, apiKey, supabase, sessionConfig, {
        tenantId,
        customerId: tenant?.stripe_customer_id,
        email:
          sessionConfig.customer_email ||
          (typeof customerEmail === 'string' ? customerEmail : undefined),
      });

      if (isPlaywrightStripeMock(apiKey)) {
        return NextResponse.json({
          url: 'https://checkout.stripe.com/c/pay/cs_test_mock',
          sessionId: 'cs_test_mock',
          cataloguePricePence: finalPricePence,
          success_url: sessionConfig.success_url,
          cancel_url: sessionConfig.cancel_url,
          metadata: sessionConfig.metadata,
          subscription_data: sessionConfig.subscription_data,
          invoice_creation: sessionConfig.invoice_creation,
          customer_invoice_settings: buildStripeCustomerInvoiceSettings(),
        }, { headers: corsHeaders(req) });
      }

      const session = await stripe.checkout.sessions.create(sessionConfig);
      return NextResponse.json({ url: session.url, sessionId: session.id }, { headers: corsHeaders(req) });
    }

    // Mode 1: New subscription checkout
    const isBaseTierRequest =
      plan === 'foundation' ||
      plan === 'basic' ||
      plan === 'base_tier' ||
      planTier === 'base_tier' ||
      planTier === 'foundation' ||
      tier === 'base_tier' ||
      tier === 'foundation' ||
      tier === 'basic' ||
      priceId === 'foundation' ||
      priceId === 'basic' ||
      priceId === 'base_tier';

    if (isBaseTierRequest || priceId) {
      const suppliedPriceIds = clientStripePriceIds({ priceId, addonPriceIds });
      if (suppliedPriceIds.length > 0) {
        let allowedPrices: Set<string>;
        try {
          allowedPrices = await loadAllowlistedStripePriceIds(supabase);
        } catch {
          return NextResponse.json({ error: 'Pricing unavailable' }, { status: 503, headers: corsHeaders(req) });
        }
        if (suppliedPriceIds.some((id) => !allowedPrices.has(id))) {
          return NextResponse.json({ error: 'Unknown price' }, { status: 400, headers: corsHeaders(req) });
        }
      }

      let lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [];

      if (priceId && priceId !== 'foundation' && priceId !== 'basic' && priceId !== 'base_tier') {
        lineItems.push({
          price: priceId,
          quantity: 1,
        });
      } else {
        // Fetch Foundation plan pricing from subscription_tiers
        const { data: tiers, error: tierError } = await supabase
          .from('subscription_tiers')
          .select('id, name, monthly_price')
          .in('id', ['foundation', 'base_tier'])
          .eq('is_active', true);

        const foundationTier = tiers?.find(t => t.id === 'foundation') || tiers?.find(t => t.id === 'base_tier');
        if (tierError || !foundationTier || foundationTier.monthly_price == null) {
          return NextResponse.json({ error: 'Pricing unavailable' }, { status: 503, headers: corsHeaders(req) });
        }

        const foundationUnitAmount = Math.round(Number(foundationTier.monthly_price) * 100);
        const foundationName = `StyleFlo ${foundationTier.name || 'Foundation Plan'}`;

        const priceData: Stripe.Checkout.SessionCreateParams.LineItem.PriceData = {
          currency: 'gbp',
          product_data: {
            name: foundationName,
            description: '24/7 AI Receptionist Automation with Web Chatbot, Knowledge Base & Modular Bolt-ons',
            metadata: {
              plan_tier: 'base_tier',
              tier: 'base_tier',
              type: 'subscription',
            },
          },
          unit_amount: foundationUnitAmount,
          recurring: {
            interval: 'month',
          },
        };
        lineItems.push({
          price_data: priceData,
          quantity: 1,
        });
      }

      if (Array.isArray(addonPriceIds) && addonPriceIds.length > 0) {
        addonPriceIds.forEach(id => {
          lineItems.push({
            price: id,
            quantity: 1,
          });
        });
      }

      // Modular addon IDs (google_calendar_addon, data_pack_500, landline_addon, mobile_addon, etc.)
      const rawAddons = body.addons || body.addonCatalogIds;
      const selectedAddonIds = parseAddonIds(rawAddons);

      if (selectedAddonIds.length > 0) {
        const { data: dbAddons, error: addonError } = await supabase
          .from('addon_catalog')
          .select('id, name, description, monthly_price_pence, category, is_active, is_sliding, stripe_price_id, stripe_product_id')
          .in('id', selectedAddonIds);

        if (addonError || !dbAddons) {
          return NextResponse.json({ error: 'Pricing unavailable' }, { status: 503, headers: corsHeaders(req) });
        }

        const dbAddonMap = new Map(dbAddons.map(a => [a.id, a]));

        for (const addonId of selectedAddonIds) {
          const addon = dbAddonMap.get(addonId);
          if (!addon) {
            return NextResponse.json({ error: `Add-on not found in catalog: ${addonId}` }, { status: 400, headers: corsHeaders(req) });
          }

          if (!isAddonSellable(addon)) {
            return NextResponse.json({ error: 'This add-on is not available' }, { status: 400, headers: corsHeaders(req) });
          }

          if (addon.category === 'voice_pack' || addon.category === 'sms_pack' || addon.id.startsWith('voice_pack') || addon.id.startsWith('sms_pack')) {
            return NextResponse.json({ error: 'This pack can be bought from your dashboard after you sign up' }, { status: 400, headers: corsHeaders(req) });
          }

          const built = buildAddonCheckoutLineItem({
            addon,
            unitAmountPence: addon.monthly_price_pence,
            description: buildCheckoutLineDescription(addon),
            recurring: true,
            metadata: {
              addon_catalog_id: addon.id,
              category: addon.category || '',
              type: 'addon',
            },
          });
          if (!built.ok) {
            return NextResponse.json({ error: built.error }, { status: built.status, headers: corsHeaders(req) });
          }
          lineItems.push(built.lineItem);
        }
      }

      const sessionMetadata: Record<string, string> = {
        tenant_id: tenantId || '',
        plan_tier: 'base_tier',
        plan: 'foundation',
      };
      if (selectedAddonIds.length > 0) {
        sessionMetadata.selected_addons = selectedAddonIds.join(',');
      }

      const defaultConfirmedUrl = publicAppPath('/payment-confirmed');
      const targetSuccessUrl = safePublicReturnUrl(returnUrl, defaultConfirmedUrl);
      const targetCancelUrl = planCheckoutCancelUrl(returnUrl);

      const sessionParams: Stripe.Checkout.SessionCreateParams = {
        mode: 'subscription',
        payment_method_types: ['card'],
        customer_email: customerEmail || undefined,
        line_items: lineItems,
        subscription_data: {
          metadata: sessionMetadata,
        },
        metadata: sessionMetadata,
        success_url: appendQueryParams(targetSuccessUrl, 'checkout_status=success&session_id={CHECKOUT_SESSION_ID}'),
        cancel_url: appendQueryParams(targetCancelUrl, 'checkout_status=cancelled'),
      };
      applyFoundationCheckoutTrial(sessionParams);

      const { data: billingTenant } = await supabase
        .from('tenants')
        .select('stripe_customer_id')
        .eq('id', tenantId)
        .maybeSingle();

      if (plan === 'foundation') {
        const hasActiveFoundationSubscription = await lookupHasActiveFoundationSubscription({
          supabase,
          stripeCustomerId: billingTenant?.stripe_customer_id,
          stripe,
        });
        if (hasActiveFoundationSubscription === true) {
          return NextResponse.json({
            error: 'This workspace already has a Foundation subscription.',
            code: 'foundation_subscription_exists',
          }, { status: 409, headers: corsHeaders(req) });
        }
      }

      withCheckoutInvoicePresentation(sessionParams);
      await prepareSubscriptionCheckoutCustomer(stripe, apiKey, supabase, sessionParams, {
        tenantId,
        customerId: billingTenant?.stripe_customer_id,
        email: customerEmail || undefined,
      });

      if (isPlaywrightStripeMock(apiKey)) {
        const trialDays = foundationCheckoutTrialPeriodDays();
        return NextResponse.json({
          url: 'https://checkout.stripe.com/c/pay/cs_test_mock',
          sessionId: 'cs_test_mock',
          mode: 'subscription',
          amount_total: trialDays ? 0 : undefined,
          payment_method_collection: sessionParams.payment_method_collection,
          payment_method_options: sessionParams.payment_method_options,
          success_url: sessionParams.success_url,
          cancel_url: sessionParams.cancel_url,
          metadata: sessionParams.metadata,
          subscription_data: sessionParams.subscription_data,
          customer_email: sessionParams.customer_email ?? null,
          invoice_creation: sessionParams.invoice_creation,
          customer_invoice_settings: buildStripeCustomerInvoiceSettings(),
        }, { headers: corsHeaders(req) });
      }

      const session = await stripe.checkout.sessions.create(sessionParams);
      return NextResponse.json({ url: session.url, sessionId: session.id }, { headers: corsHeaders(req) });
    }

    return NextResponse.json({ error: 'Invalid request parameters' }, { status: 400, headers: corsHeaders(req) });

  } catch {
    console.error('[billing checkout] post failed');
    return NextResponse.json({ error: 'Failed to process request' }, { status: 500, headers: corsHeaders(req) });
  }
}
