"use client";

import { useEffect, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import LegalModal from '@/components/LegalModal';
import { trackSignUp, trackVisitorNotSignedUp, trackLeadIntent } from '@/lib/analytics';
import { getSupabaseBrowserClient } from '@/lib/supabase-browser';
import { getBrowserTurnstileToken } from '@/lib/turnstile-client';
import { embeddedReturnUrl } from '@/lib/env/embed-context';
import { publicAppPath } from '@/lib/env/public-app-url';
import {
  shouldUseGoogleOAuthPopup,
  startGoogleOAuthPopup,
} from '@/lib/auth/google-oauth-popup';
import { openExternalSecureUrl } from '@/lib/navigation/external-url';
import { buildEmailSignupRedirectUrl } from '@/lib/auth/email-confirmation-redirect';
import {
  buildGoogleSignupCheckoutCallbackPath,
  buildSignupCheckoutPath,
} from '@/lib/billing/signup-checkout-gate';
import { checkSignupNames, hardNameRejection, reviewNameMessage } from '@/lib/moderation/messages';
import BusinessCategoryPicker from '@/components/BusinessCategoryPicker';
import { BUSINESS_CATEGORY_REQUIRED_MESSAGE } from '@/lib/business-category-featured';
import {
  parseSignupAddonPriceParamsFromSearchParams,
  resolveSignupAddonTierForCheckout,
  type ResolvedSignupAddonTier,
} from '@/lib/billing/signup-addon-tier-params';
import { formatAddonAllowanceSummary } from '@/lib/addon-text';

const CHECKOUT_ERROR_COPY =
  'We could not start checkout. Please try again to complete your Foundation subscription.';

function RegisterContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const planParam = searchParams.get('plan') || 'foundation';
  const promoParam = searchParams.get('promo') || '';
  const addonsParam = searchParams.get('addons') || searchParams.get('addon') || searchParams.get('addonCatalogIds') || '';
  const addonsList = addonsParam ? addonsParam.split(',').filter(Boolean) : [];
  const hasAddons = addonsList.length > 0;

  const [pricing, setPricing] = useState<{
    planPrice: number;
    planName: string;
    addons: Record<string, { name: string; price: number; catalog?: Record<string, unknown> }>;
  } | null>(null);
  const signupAddonPriceParams = parseSignupAddonPriceParamsFromSearchParams(searchParams);
  const [pricingLoading, setPricingLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;
    async function fetchPrices() {
      try {
        const res = await fetch('/api/billing/prices');
        if (res.ok) {
          const data = await res.json();
          if (isMounted && data.plan) {
            const addonMap: Record<string, { name: string; price: number; catalog?: Record<string, unknown> }> = {};
            if (Array.isArray(data.addons)) {
              data.addons.forEach((a: any) => {
                addonMap[a.id] = {
                  name: a.name,
                  price: Number(a.monthly_price_pence) / 100,
                  catalog: a,
                };
              });
            }
            setPricing({
              planPrice: Number(data.plan.monthly_price),
              planName: data.plan.name || 'Foundation Plan',
              addons: addonMap,
            });
          }
        }
      } catch (e) {
        console.error('Failed to load prices', e);
      } finally {
        if (isMounted) setPricingLoading(false);
      }
    }
    fetchPrices();
    return () => {
      isMounted = false;
    };
  }, []);

  const resolvedSignupAddonTiers: Record<string, ResolvedSignupAddonTier> = {};
  const signupAddonPricesPence: Record<string, number> = {};
  for (const addonId of addonsList) {
    const catalog = pricing?.addons[addonId]?.catalog as Record<string, unknown> | undefined;
    if (!catalog) continue;
    const tier = resolveSignupAddonTierForCheckout(
      catalog as Parameters<typeof resolveSignupAddonTierForCheckout>[0],
      signupAddonPriceParams[addonId],
    );
    resolvedSignupAddonTiers[addonId] = tier;
    signupAddonPricesPence[addonId] = tier.pricePence;
  }

  const basePrice = pricing ? pricing.planPrice : 0;
  const addonsTotal = addonsList.reduce((sum, addonId) => {
    const tier = resolvedSignupAddonTiers[addonId];
    if (tier) return sum + tier.pricePence / 100;
    return sum + (pricing?.addons[addonId]?.price || 0);
  }, 0);
  const totalPrice = basePrice + addonsTotal;
  const formattedTotalPrice = pricingLoading ? '...' : `£${totalPrice.toFixed(2)}/mo`;

  const selectedAddonSummaries = addonsList
    .map((id) => {
      const name = pricing?.addons[id]?.name;
      if (!name) return null;
      const tier = resolvedSignupAddonTiers[id];
      const catalog = pricing?.addons[id]?.catalog as { category?: string; id?: string } | undefined;
      if (!tier || !catalog) return name;
      const allowance = formatAddonAllowanceSummary(catalog, {
        voiceMinutes: tier.voiceMinutes,
        sms: tier.sms,
      });
      const priceLabel = `£${(tier.pricePence / 100).toFixed(2)}/mo`;
      return allowance ? `${name} (${priceLabel}, ${allowance})` : `${name} (${priceLabel})`;
    })
    .filter(Boolean) as string[];

  const selectedAddonNames = addonsList
    .map(id => pricing?.addons[id]?.name)
    .filter(Boolean);

  useEffect(() => {
    trackVisitorNotSignedUp('register_page', { plan: planParam });
  }, [planParam]);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [businessCategoryId, setBusinessCategoryId] = useState('');
  const [businessCategoryName, setBusinessCategoryName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checkoutRetryReady, setCheckoutRetryReady] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [registeredEmail, setRegisteredEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [duplicateEmailDetected, setDuplicateEmailDetected] = useState(false);
  const [sendingMagicLink, setSendingMagicLink] = useState(false);
  const [magicLinkSent, setMagicLinkSent] = useState(false);

  useEffect(() => {
    if (searchParams.get('checkout_error')) {
      setError(CHECKOUT_ERROR_COPY);
      setCheckoutRetryReady(true);
    }
  }, [searchParams]);

  const [customSlug, setCustomSlug] = useState('');
  const [nameNotice, setNameNotice] = useState<string | null>(null);
  const [slugStatus, setSlugStatus] = useState<{
    checking: boolean;
    available: boolean;
    slug: string;
    url: string;
    suggestions: string[];
    message: string | null;
    code: string | null;
  } | null>(null);

  useEffect(() => {
    const nameToCheck = customSlug || companyName;
    if (!nameToCheck.trim()) {
      setSlugStatus(null);
      return;
    }

    setSlugStatus(prev => ({
      checking: true,
      available: prev?.available ?? true,
      slug: prev?.slug ?? '',
      url: prev?.url ?? '',
      suggestions: prev?.suggestions ?? [],
      message: prev?.message ?? null,
      code: prev?.code ?? null,
    }));

    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/tenants/check-slug?name=${encodeURIComponent(nameToCheck)}`);
        const data = await res.json().catch(() => ({}));
        if (res.ok || typeof data?.message === 'string') {
          setSlugStatus({
            checking: false,
            available: data.available === true,
            slug: data.slug || '',
            url: data.url || '',
            suggestions: data.suggestions || [],
            message: typeof data.message === 'string' ? data.message : null,
            code: typeof data.code === 'string' ? data.code : null,
          });
        } else {
          setSlugStatus((prev) => (prev ? { ...prev, checking: false } : null));
        }
      } catch (e) {
        console.error('Slug check failed', e);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [companyName, customSlug]);

  const getPlanBadge = () => {
    if (pricingLoading || !pricing) {
      return {
        name: 'Foundation Plan',
        price: '...',
        tag: 'Loading plan...',
        addonsDetail: null,
      };
    }
    const planPriceFormatted = `£${pricing.planPrice.toFixed(2)}`;
    return {
      name: hasAddons 
        ? `Foundation Plan + ${addonsList.length} Bolt-on${addonsList.length > 1 ? 's' : ''}`
        : 'Foundation Plan',
      price: formattedTotalPrice,
      tag: hasAddons
        ? `Foundation ${planPriceFormatted} a month + ${addonsList.length} Bolt-on${addonsList.length > 1 ? 's' : ''}`
        : `Foundation ${planPriceFormatted} a month`,
      addonsDetail: selectedAddonSummaries.length > 0
        ? selectedAddonSummaries.join('; ')
        : selectedAddonNames.length > 0
          ? selectedAddonNames.join(', ')
          : null,
    };
  };

  const planInfo = getPlanBadge();

  const [termsAccepted, setTermsAccepted] = useState(false);
  const [legalModal, setLegalModal] = useState<{ isOpen: boolean; title: string; url: string }>({
    isOpen: false,
    title: '',
    url: '',
  });

  const openLegalModal = (title: string, url: string) => {
    setLegalModal({ isOpen: true, title, url });
  };

  const startFoundationCheckout = async (customerEmail?: string) => {
    const returnTargetUrl = embeddedReturnUrl('/payment-confirmed');
    const checkoutRes = await fetch('/api/billing/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plan: planParam || 'foundation',
        planTier: 'base_tier',
        customerEmail,
        addons: addonsList,
        addonPrices: signupAddonPricesPence,
        returnUrl: returnTargetUrl,
      }),
    });
    const checkoutData = await checkoutRes.json().catch(() => ({} as { clientSecret?: string; sessionId?: string; url?: string; error?: string }));
    if (checkoutData?.clientSecret && checkoutData?.sessionId && typeof window !== 'undefined') {
      const { navigateToEmbeddedCheckoutPage } = await import('@/lib/navigation/embedded-checkout-nav');
      navigateToEmbeddedCheckoutPage({
        clientSecret: checkoutData.clientSecret,
        sessionId: checkoutData.sessionId,
        returnUrl: typeof checkoutData.returnUrl === 'string' ? checkoutData.returnUrl : undefined,
      });
      return true;
    }
    if (checkoutData?.url) {
      const opened = openExternalSecureUrl(checkoutData.url);
      if (!opened.ok && typeof window !== 'undefined') {
        window.location.href = checkoutData.url;
      }
      return true;
    }
    if (checkoutRes.status === 401 && typeof window !== 'undefined') {
      window.location.assign(buildSignupCheckoutPath({
        plan: planParam || 'foundation',
        addons: addonsList,
        addonPrices: signupAddonPricesPence,
        returnUrl: '/payment-confirmed',
      }));
      return true;
    }
    const serverError = typeof checkoutData?.error === 'string' ? checkoutData.error.trim() : '';
    setError(serverError || CHECKOUT_ERROR_COPY);
    setCheckoutRetryReady(true);
    return false;
  };

  const handleCheckoutRetry = async () => {
    setLoading(true);
    setError(null);
    try {
      await startFoundationCheckout(email.trim() || undefined);
    } catch (err: any) {
      setError(err?.message || CHECKOUT_ERROR_COPY);
      setCheckoutRetryReady(true);
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (!businessCategoryId) {
      setError(BUSINESS_CATEGORY_REQUIRED_MESSAGE);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const signupMeta = {
        terms_accepted: true,
        terms_accepted_at: new Date().toISOString(),
        terms_version: 'v1.0',
        business_category_id: businessCategoryId,
      };
      trackSignUp('google', planParam);
      if (shouldUseGoogleOAuthPopup()) {
        const result = await startGoogleOAuthPopup({ data: signupMeta });
        if (!result.ok) throw new Error(result.error);
        setLoading(false);
        return;
      }
      const redirectUrl = publicAppPath(buildGoogleSignupCheckoutCallbackPath({
        plan: planParam || 'foundation',
        addons: addonsList,
        addonPrices: signupAddonPricesPence,
      }));

      const supabase = getSupabaseBrowserClient();
      const { error } = await (supabase.auth.signInWithOAuth as any)({
        provider: 'google',
        options: {
          redirectTo: redirectUrl,
          data: signupMeta,
        },
      });
      if (error) throw error;
    } catch (err: any) {
      console.error("Google signin error:", err);
      setError(err?.message || 'Failed to initiate Google sign-in.');
      setLoading(false);
    }
  };

  const handleSendMagicLink = async () => {
    if (!email || !email.trim() || !email.includes('@')) {
      setError('Please enter a valid email address first to receive a magic login link.');
      return;
    }
    setSendingMagicLink(true);
    setError(null);
    try {
      const turnstileToken = await getBrowserTurnstileToken();
      const res = await fetch('/api/auth/magic-link', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-turnstile-token': turnstileToken,
        },
        body: JSON.stringify({ email: email.trim() }),
      });

      if (res.status === 429) {
        setError('Too many sign-in emails were requested. Please wait and try again.');
        return;
      }
      if (!res.ok) {
        setError('We could not send a sign-in email. Please try again.');
        return;
      }

      setMagicLinkSent(true);
      setDuplicateEmailDetected(false);
    } catch (e: any) {
      console.error('Magic link error:', e);
      setError(e?.message || 'Failed to send magic login link.');
    } finally {
      setSendingMagicLink(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!termsAccepted) {
      setError("You must agree to StyleFlo's Terms of Service and Privacy Policy to continue.");
      return;
    }
    if (!businessCategoryId) {
      setError(BUSINESS_CATEGORY_REQUIRED_MESSAGE);
      return;
    }
    setLoading(true);
    setError(null);
    setCheckoutRetryReady(false);
    setNameNotice(null);
    setSuccessMessage(null);
    setDuplicateEmailDetected(false);
    setMagicLinkSent(false);

    try {
      if (slugStatus && !slugStatus.available) {
        throw new Error(slugStatus.message || `The URL slug "${slugStatus.slug}" is already registered by another business. Please pick one of the available suggestions below.`);
      }

      const finalSlug = slugStatus?.slug || companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

      const nameResults = await checkSignupNames({
        ownerName: fullName,
        salonName: companyName,
        slug: finalSlug,
      });
      const rejectedName = hardNameRejection(nameResults);
      if (rejectedName) {
        setError(rejectedName);
        setLoading(false);
        return;
      }
      const reviewNotice = reviewNameMessage(nameResults);
      if (reviewNotice) setNameNotice(reviewNotice);

      const checkoutNext = buildSignupCheckoutPath({
        plan: planParam || 'foundation',
        addons: addonsList,
        addonPrices: signupAddonPricesPence,
        returnUrl: '/payment-confirmed',
      });
      const redirectUrl = buildEmailSignupRedirectUrl(checkoutNext);

      const supabase = getSupabaseBrowserClient();
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: redirectUrl,
          data: {
            full_name: fullName,
            company_name: companyName,
            slug: finalSlug,
            selected_plan: planParam,
            promo_applied: promoParam,
            ...(hasAddons ? { selected_addons: addonsList.join(',') } : {}),
            ...(hasAddons && Object.keys(signupAddonPricesPence).length > 0
              ? { selected_addon_prices: signupAddonPricesPence }
              : {}),
            terms_accepted: true,
            terms_accepted_at: new Date().toISOString(),
            terms_version: 'v1.0',
            business_category_id: businessCategoryId,
          },
        },
      });
      if (error) {
        if (/already registered|already been registered/i.test(error.message || '')) {
          setDuplicateEmailDetected(true);
          setLoading(false);
          return;
        }
        throw error;
      }
      
      trackSignUp('email', planParam, data?.user?.id);

      if (data?.session === null) {
        setRegisteredEmail(email.trim());
        setSuccessMessage("Account created successfully! Please check your email to verify your account, then sign in to complete your subscription.");
        setEmail('');
        setPassword('');
        setFullName('');
        setCompanyName('');
        setBusinessCategoryId('');
        setBusinessCategoryName('');
        setCustomSlug('');
        setSlugStatus(null);
        setTermsAccepted(false);
        if (typeof window !== 'undefined') {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      } else {
        const started = await startFoundationCheckout(email);
        if (started) return;
      }
    } catch (err: any) {
      console.error("Signup error:", err);
      let errorMsg = 'An error occurred during registration.';
      if (typeof err === 'string') {
        errorMsg = err;
      } else if (err?.message) {
        errorMsg = err.message;
      }
      setError(errorMsg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen flex flex-col items-center justify-start sm:justify-center py-4 sm:py-8 md:py-12 px-4 bg-[#FAF9FC] font-sans relative overflow-hidden">
      {/* StyleFlo Pearl Ambient Glow Decor */}
      <div className="absolute top-[-10%] left-[-10%] w-[500px] h-[500px] bg-[#7E5FBB]/10 rounded-full blur-[120px] pointer-events-none"></div>
      <div className="absolute bottom-[-10%] right-[-10%] w-[500px] h-[500px] bg-[#260475]/10 rounded-full blur-[120px] pointer-events-none"></div>

      <div className="w-full max-w-md bg-white border border-[#EBE7F2] rounded-3xl p-8 md:p-10 shadow-[0_12px_40px_rgba(74,31,82,0.08)] relative z-10 backdrop-blur-xl">

        {/* Selected Plan Banner */}
        <div className="bg-gradient-to-r from-[#F4EFFC] via-purple-50 to-[#FAF9FC] border border-[#7E5FBB]/30 rounded-2xl p-4 mb-6 text-center space-y-1 shadow-xs">
          <span className="text-[10px] uppercase tracking-wider font-extrabold text-[#260475] bg-[#7E5FBB]/15 px-2.5 py-0.5 rounded-full border border-[#7E5FBB]/30">
            ⚡ {planInfo.tag}
          </span>
          <h2 className="text-base font-bold text-[#0F172A] mt-1">{planInfo.name} ({planInfo.price})</h2>
          {planInfo.addonsDetail ? (
            <p className="text-xs text-[#7E5FBB] font-semibold">
              Includes Foundation Plan {pricing ? `(£${pricing.planPrice.toFixed(2)} a month)` : ''} + {planInfo.addonsDetail}
            </p>
          ) : (
            <p className="text-xs text-slate-600 font-medium">24/7 AI Receptionist & Web Chatbot • Cancel anytime</p>
          )}
        </div>

        <div className="mb-5">
          <p className="block text-xs font-bold text-[#1E293B] mb-2 uppercase tracking-wider">Business category</p>
          <BusinessCategoryPicker
            categoryId={businessCategoryId}
            categoryName={businessCategoryName}
            onChange={(category) => {
              setBusinessCategoryId(category?.id || '');
              setBusinessCategoryName(category?.name || '');
            }}
          />
        </div>

        {error && (
          <div role="alert" className="mb-6 p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-medium leading-relaxed space-y-3">
            <p>{error}</p>
            {checkoutRetryReady && (
              <button
                type="button"
                onClick={handleCheckoutRetry}
                disabled={loading}
                data-testid="checkout-retry"
                aria-label="Try checkout again"
                className="bg-[#260475] hover:bg-[#1d0359] text-white font-bold text-xs px-4 py-2.5 rounded-xl transition-all disabled:opacity-50"
              >
                {loading ? 'Opening checkout...' : 'Try checkout again'}
              </button>
            )}
          </div>
        )}

        {nameNotice && (
          <div role="status" className="mb-6 p-4 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl text-xs font-medium leading-relaxed">
            {nameNotice}
          </div>
        )}

        {duplicateEmailDetected && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 mb-6 text-left space-y-3 shadow-xs animate-in fade-in duration-300">
            <div className="flex items-center gap-2 text-amber-900 font-bold text-sm">
              <span className="text-xl">⚠️</span>
              <span>Email Already Registered</span>
            </div>
            <p className="text-xs text-amber-800 leading-relaxed">
              The email <strong className="text-amber-950 underline">{email}</strong> is already registered to an existing StyleFlo account. Master emails cannot be linked to more than one account.
            </p>
            <p className="text-xs text-amber-900 font-semibold">
              Would you like us to send a magic login link to log into your account?
            </p>
            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <button
                type="button"
                onClick={handleSendMagicLink}
                disabled={sendingMagicLink}
                className="bg-[#260475] hover:bg-[#1d0359] text-white font-bold text-xs px-4 py-2.5 rounded-xl transition-all flex items-center justify-center gap-2 shadow-md disabled:opacity-50"
              >
                {sendingMagicLink ? 'Sending Link...' : '📩 Send Magic Login Link'}
              </button>
              <button
                type="button"
                onClick={() => router.push(`/login?email=${encodeURIComponent(email)}`)}
                className="bg-white hover:bg-slate-50 text-[#0F172A] font-semibold text-xs px-4 py-2.5 rounded-xl border border-slate-300 transition-all text-center"
              >
                🔑 Sign In with Password
              </button>
            </div>
          </div>
        )}

        {magicLinkSent && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 mb-6 text-left space-y-2 shadow-xs animate-in fade-in duration-300">
            <div className="flex items-center gap-2 text-emerald-900 font-bold text-sm">
              <span className="text-xl">✨</span>
              <span>Magic Login Link Sent!</span>
            </div>
            <p className="text-xs text-emerald-800 leading-relaxed">
              We've sent a magic login link to <strong className="text-emerald-950 underline">{email}</strong>. Please check your inbox (and spam folder) to sign in directly.
            </p>
          </div>
        )}

        {registeredEmail ? (
          <div className="text-center py-4 space-y-5 animate-in fade-in zoom-in-95 duration-300">
            <div className="w-16 h-16 bg-emerald-100 border-2 border-emerald-300 text-emerald-600 rounded-full flex items-center justify-center mx-auto text-3xl shadow-sm">
              ✓
            </div>
            <div className="space-y-2">
              <h3 className="text-xl font-extrabold text-[#0F172A]">Account Created Successfully!</h3>
              <p className="text-xs text-slate-600 leading-relaxed max-w-sm mx-auto">
                We've sent a verification email to <strong className="text-slate-900 underline font-bold">{registeredEmail}</strong>.
              </p>
              <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 p-3 rounded-xl max-w-sm mx-auto font-medium">
                Please check your inbox (and spam folder) to verify your account, then sign in to access your dashboard.
              </p>
            </div>
            <div className="pt-2 flex flex-col sm:flex-row gap-2.5 justify-center">
              <a
                href={`/login?email=${encodeURIComponent(registeredEmail)}`}
                className="inline-flex items-center justify-center gap-2 bg-gradient-to-r from-[#260475] to-[#7E5FBB] hover:from-[#1d0359] hover:to-[#6a4ca2] text-white font-bold rounded-xl px-6 py-3 shadow-md shadow-[#7E5FBB]/25 text-sm transition-all"
              >
                Go to Sign In →
              </a>
              <button
                type="button"
                onClick={() => {
                  setRegisteredEmail(null);
                  setSuccessMessage(null);
                }}
                className="bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs px-4 py-3 rounded-xl border border-slate-300 transition-all text-center"
              >
                Create Another Account
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* PROMINENT FEATURED 1-CLICK GOOGLE SIGN IN */}
            <div className="bg-gradient-to-b from-[#F4EFFC] via-purple-50/50 to-white border-2 border-[#7E5FBB]/30 rounded-2xl p-4.5 mb-5 shadow-[0_6px_20px_rgba(126,95,187,0.12)] text-center transition-all hover:border-[#7E5FBB]/50">
              <div className="flex items-center justify-center gap-1.5 mb-2.5">
                <span className="text-[10px] font-black uppercase tracking-wider bg-[#260475] text-white px-2.5 py-0.5 rounded-full shadow-xs">⚡ RECOMMENDED</span>
                <span className="text-xs font-bold text-[#4A1F52]">Fast 1-Click Setup</span>
              </div>

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={loading}
                className="w-full h-13 bg-white hover:bg-slate-50 text-[#0F172A] font-extrabold text-sm sm:text-base rounded-xl shadow-md border-2 border-[#EBE7F2] hover:border-[#7E5FBB]/40 flex items-center justify-center gap-3 transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-50 cursor-pointer"
              >
                <svg className="w-5 h-5 flex-shrink-0" viewBox="0 0 24 24">
                  <path
                    fill="#4285F4"
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                  />
                </svg>
                <span>Register in 1-Click with Google</span>
              </button>

              <p className="text-[11px] text-[#64748B] text-center mt-2.5 leading-snug">
                By continuing with Google, you agree to StyleFlo's{' '}
                <button
                  type="button"
                  onClick={() => openLegalModal('Terms & Conditions', 'https://styleflo.ai/terms-conditions/')}
                  className="text-[#7E5FBB] underline hover:text-[#4A1F52] font-semibold"
                >
                  Terms of Service
                </button>{' '}
                and{' '}
                <button
                  type="button"
                  onClick={() => openLegalModal('Privacy Policy', 'https://styleflo.ai/privacy/')}
                  className="text-[#7E5FBB] underline hover:text-[#4A1F52] font-semibold"
                >
                  Privacy Policy
                </button>.
              </p>
            </div>

            <div className="relative flex items-center justify-center my-6">
              <div className="border-t border-slate-200 w-full"></div>
              <span className="bg-white border border-slate-200 px-3 py-1 rounded-full text-[10px] uppercase tracking-wider text-slate-500 font-bold shrink-0 shadow-2xs">Or register manually with email</span>
              <div className="border-t border-slate-200 w-full"></div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-[#1E293B] mb-1.5 uppercase tracking-wider">Business / Salon Name</label>
            <input
              type="text"
              required
              value={companyName}
              onChange={(e) => {
                setCompanyName(e.target.value);
                setCustomSlug('');
              }}
              placeholder="e.g. StyleFlo Beauty Lounge"
              className="w-full bg-white border border-[#CBD5E1] text-[#0F172A] rounded-xl px-4 py-3 focus:outline-none focus:border-[#7E5FBB] focus:ring-2 focus:ring-[#7E5FBB]/20 transition-all text-sm placeholder-slate-400 font-medium"
            />

            {/* Real-time URL preview & Availability indicator */}
            {slugStatus && slugStatus.slug && (
              <div className={`mt-2.5 p-3 rounded-xl border text-xs transition-all ${
                slugStatus.checking
                  ? 'bg-slate-50 border-slate-200 text-slate-500'
                  : slugStatus.available
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}>
                <div className="flex items-center justify-between font-mono font-medium">
                  <span className="truncate max-w-[260px]">{slugStatus.url}</span>
                  {slugStatus.checking ? (
                    <span className="text-[10px] text-slate-400 animate-pulse">Checking availability...</span>
                  ) : slugStatus.available ? (
                    <span className="inline-flex items-center gap-1 text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-sans font-bold">
                      ✓ Available
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[10px] bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full font-sans font-bold">
                      {slugStatus.code === 'reserved' || slugStatus.code === 'block' || slugStatus.code === 'emoji' || slugStatus.code === 'tooShort' ? '✕ Not available' : '✕ Already Taken'}
                    </span>
                  )}
                </div>
                {!slugStatus.checking && slugStatus.message && (
                  <p role="alert" className="mt-2 font-sans">{slugStatus.message}</p>
                )}

                {/* Suggestions list when URL is taken */}
                {!slugStatus.checking && !slugStatus.available && slugStatus.suggestions.length > 0 && (
                  <div className="mt-2.5 pt-2 border-t border-rose-200 font-sans">
                    <p className="text-[11px] text-slate-700 font-semibold mb-1.5">Suggested available URLs:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {slugStatus.suggestions.map((suggestion) => (
                        <button
                          key={suggestion}
                          type="button"
                          onClick={() => setCustomSlug(suggestion)}
                          className="px-2.5 py-1 bg-purple-50 hover:bg-purple-100 text-[#7E5FBB] border border-purple-200 rounded-lg text-xs font-mono font-semibold transition-all hover:scale-105 active:scale-95"
                        >
                          {suggestion}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1E293B] mb-1.5 uppercase tracking-wider">Your Full Name</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Sarah Jenkins"
              className="w-full bg-white border border-[#CBD5E1] text-[#0F172A] rounded-xl px-4 py-3 focus:outline-none focus:border-[#7E5FBB] focus:ring-2 focus:ring-[#7E5FBB]/20 transition-all text-sm placeholder-slate-400 font-medium"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1E293B] mb-1.5 uppercase tracking-wider">Work Email Address</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="sarah@salon.com"
              className="w-full bg-white border border-[#CBD5E1] text-[#0F172A] rounded-xl px-4 py-3 focus:outline-none focus:border-[#7E5FBB] focus:ring-2 focus:ring-[#7E5FBB]/20 transition-all text-sm placeholder-slate-400 font-medium"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1E293B] mb-1.5 uppercase tracking-wider">Password</label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              className="w-full bg-white border border-[#CBD5E1] text-[#0F172A] rounded-xl px-4 py-3 focus:outline-none focus:border-[#7E5FBB] focus:ring-2 focus:ring-[#7E5FBB]/20 transition-all text-sm placeholder-slate-400 font-medium"
            />
          </div>

          {/* REQUIRED TERMS CHECKBOX */}
          <div className="flex items-start gap-2.5 pt-2">
            <input
              type="checkbox"
              id="termsAccepted"
              required
              checked={termsAccepted}
              onChange={(e) => setTermsAccepted(e.target.checked)}
              className="w-4 h-4 mt-0.5 rounded border-slate-300 bg-white text-[#7E5FBB] focus:ring-[#7E5FBB]"
            />
            <label htmlFor="termsAccepted" className="text-xs text-slate-600 leading-snug">
              I agree to StyleFlo's{' '}
              <button
                type="button"
                onClick={() => openLegalModal('Terms & Conditions', 'https://styleflo.ai/terms-conditions/')}
                className="text-[#7E5FBB] underline hover:text-[#4A1F52] font-bold"
              >
                Terms of Service
              </button>{' '}
              and{' '}
              <button
                type="button"
                onClick={() => openLegalModal('Privacy Policy', 'https://styleflo.ai/privacy/')}
                className="text-[#7E5FBB] underline hover:text-[#4A1F52] font-bold"
              >
                Privacy Policy
              </button>.
            </label>
          </div>

          <button
            type="submit"
            disabled={loading || !termsAccepted}
            className="w-full bg-gradient-to-r from-[#260475] to-[#7E5FBB] hover:from-[#1d0359] hover:to-[#6a4ca2] text-white font-bold rounded-xl px-4 py-3 shadow-md shadow-[#7E5FBB]/25 transition-all focus:ring-2 focus:ring-[#7E5FBB] focus:ring-offset-2 mt-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? 'Creating Account & Opening Checkout...' : `Continue to Checkout (${planInfo.price})`}
          </button>
        </form>

            <div className="mt-6 text-center text-xs text-slate-600 border-t border-slate-200 pt-4">
              Already have an account?{' '}
              <a href="/login" className="text-[#7E5FBB] font-bold hover:underline">
                Sign In
              </a>
            </div>
          </>
        )}
      </div>

      {/* LEGAL MODAL */}
      <LegalModal
        isOpen={legalModal.isOpen}
        onClose={() => setLegalModal({ isOpen: false, title: '', url: '' })}
        title={legalModal.title}
        url={legalModal.url}
      />
    </main>
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-[#FAF9FC] text-slate-800 flex items-center justify-center">
        <div className="animate-spin w-8 h-8 border-4 border-[#7E5FBB] border-t-transparent rounded-full"></div>
      </div>
    }>
      <RegisterContent />
    </Suspense>
  );
}
