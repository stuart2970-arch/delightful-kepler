"use client";

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import LegalModal from '@/components/LegalModal';
import { trackSignUp } from '@/lib/analytics';
import {
  getSupabaseBrowserClient,
  hasSupabaseBrowserEnv,
} from '@/lib/supabase-browser';
import {
  getBrowserTurnstileToken,
  getTurnstileSiteKey,
  isDummyTurnstileSiteKey,
  mountTurnstileWidget,
} from '@/lib/turnstile-client';
import { publicAppPath } from '@/lib/env/public-app-url';
import {
  shouldUseGoogleOAuthPopup,
  startGoogleOAuthPopup,
} from '@/lib/auth/google-oauth-popup';
import { initEmbedFromQuery } from '@/lib/env/embed-context';
import { buildEmailSignupRedirectUrl } from '@/lib/auth/email-confirmation-redirect';
import {
  buildSignupCheckoutPath,
  isFoundationBillingCheckoutPath,
} from '@/lib/billing/signup-checkout-gate';
import { isSafeRelativeAppPath } from '@/lib/auth/safe-redirect';
import { loginAuthContinuationPath } from '@/lib/auth/login-continuation';
import { checkSignupNames, hardNameRejection, reviewNameMessage } from '@/lib/moderation/messages';
import BusinessCategoryPicker from '@/components/BusinessCategoryPicker';
import { BUSINESS_CATEGORY_REQUIRED_MESSAGE } from '@/lib/business-category-featured';
import {
  LOGIN_REAUTH_QUERY,
  clearSupabaseAuthCookiesInBrowser,
  markRecentSignIn,
} from '@/lib/auth/supabase-ssr-cookies';
import { useEmbeddedLayout } from '@/lib/embed/use-embedded-layout';
import { requestIframeResize } from '@/lib/embed/iframe-resize';

function LoginPageContent() {
  const searchParams = useSearchParams();
  const framedEmbed = useEmbeddedLayout();
  const embeddedLayout =
    searchParams.get('embed') === 'styleflo' ||
    searchParams.get('embed') === 'true' ||
    framedEmbed;
  const turnstileSiteKey = getTurnstileSiteKey();

  useEffect(() => {
    if (!embeddedLayout) return;
    requestIframeResize();
  }, [embeddedLayout]);
  const turnstileHostRef = useRef<HTMLDivElement>(null);
  const authAttemptInFlightRef = useRef(false);
  const [isLogin, setIsLogin] = useState(true);
  const [selectedPlan, setSelectedPlan] = useState('base_tier');
  const [isPlanLocked, setIsPlanLocked] = useState(false);

  useEffect(() => {
    if (!isLogin || !turnstileHostRef.current) return;
    mountTurnstileWidget(turnstileHostRef.current);
  }, [turnstileSiteKey, isLogin]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('mode') === 'register') {
        setIsLogin(false);
      }
      const plan = params.get('plan');
      if (plan) {
        setSelectedPlan(plan);
        setIsPlanLocked(true);
      }
    }
  }, []);

  const [email, setEmail] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [legalModal, setLegalModal] = useState<{ isOpen: boolean; title: string; url: string }>({
    isOpen: false,
    title: '',
    url: '',
  });

  const openLegalModal = (title: string, url: string) => {
    setLegalModal({ isOpen: true, title, url });
  };
  const closeLegalModal = () => {
    setLegalModal({ ...legalModal, isOpen: false });
  };

  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [businessCategoryId, setBusinessCategoryId] = useState('');
  const [businessCategoryName, setBusinessCategoryName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [registeredEmail, setRegisteredEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [authRedirecting, setAuthRedirecting] = useState(false);
  const [duplicateEmailDetected, setDuplicateEmailDetected] = useState(false);
  const [sendingMagicLink, setSendingMagicLink] = useState(false);
  const [magicLinkSent, setMagicLinkSent] = useState(false);
  const [magicLinkCooldownSeconds, setMagicLinkCooldownSeconds] = useState(0);

  useEffect(() => {
    if (magicLinkCooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setMagicLinkCooldownSeconds((seconds) => Math.max(0, seconds - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [magicLinkCooldownSeconds]);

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
    if (isLogin) return;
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
        if (res.ok) {
          const data = await res.json();
          setSlugStatus({
            checking: false,
            available: data.available,
            slug: data.slug,
            url: data.url,
            suggestions: data.suggestions || [],
            message: typeof data.message === 'string' ? data.message : null,
            code: typeof data.code === 'string' ? data.code : null,
          });
        }
      } catch (e) {
        console.error('Slug check failed', e);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [companyName, customSlug, isLogin]);

  useEffect(() => {
    if (typeof window === 'undefined' || !hasSupabaseBrowserEnv()) return;
    const params = new URLSearchParams(window.location.search);
    const needsCookieReset =
      params.get(LOGIN_REAUTH_QUERY) === '1' || params.get(LOGIN_REAUTH_QUERY) === 'true';
    if (!needsCookieReset) return;
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (!supabaseUrl) return;
    void clearSupabaseAuthCookiesInBrowser(supabaseUrl, window.location.hostname);
  }, []);

  // STYL-203: never create the Supabase client during prerender/useState —
  // missing NEXT_PUBLIC_* must not fail `next build` static generation.
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const urlParams = new URLSearchParams(window.location.search);
    const errorParam = urlParams.get('error_description') || urlParams.get('error');
    const expiredLinkCopy =
      'This confirmation link is invalid or has expired. Please request a new email.';
    const humaniseAuthError = (raw: string) => {
      const decoded = decodeURIComponent(raw);
      const expired =
        /otp_expired/i.test(decoded) ||
        /email link is invalid/i.test(decoded) ||
        (/invalid/i.test(decoded) && /expired/i.test(decoded));
      return expired ? expiredLinkCopy : decoded;
    };

    if (errorParam) {
      setError(humaniseAuthError(errorParam));
      const cleanUrl = window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
    } else {
      const continuation = loginAuthContinuationPath(window.location.search);
      if (continuation) {
        // One navigation. A deferred assign is cancelled if this effect is
        // cleaned up before it runs, so the email code is exchanged once.
        const continuationTimer = window.setTimeout(() => {
          window.location.assign(publicAppPath(continuation));
        }, 0);
        return () => window.clearTimeout(continuationTimer);
      }
    }

    if (!hasSupabaseBrowserEnv()) return;

    const supabase = getSupabaseBrowserClient();

    let leftLogin = false;
    initEmbedFromQuery(urlParams);

    const resolvePostLoginDestination = async (requestedNext: string | null): Promise<string> => {
      const fallback = '/dashboard';
      if (!isSafeRelativeAppPath(requestedNext)) return fallback;
      if (!isFoundationBillingCheckoutPath(requestedNext)) return requestedNext;
      try {
        const res = await fetch(publicAppPath('/api/billing/foundation-activation'), {
          credentials: 'include',
        });
        if (!res.ok) return fallback;
        const data = (await res.json()) as { ready?: boolean };
        if (data.ready === true) return fallback;
        return requestedNext;
      } catch {
        return fallback;
      }
    };

    const goToApp = () => {
      if (leftLogin) return;
      leftLogin = true;
      markRecentSignIn();
      const requestedNext = new URLSearchParams(window.location.search).get('next');
      void resolvePostLoginDestination(requestedNext).then((destination) => {
        window.location.assign(publicAppPath(destination));
      });
    };

    const hashParams = new URLSearchParams(window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '');
    const accessToken = hashParams.get('access_token');
    const refreshToken = hashParams.get('refresh_token');
    const arrivedFromEmail = Boolean(accessToken) || hashParams.get('type') === 'magiclink' || hashParams.get('type') === 'signup';

    if (window.location.hash) {
      const hashError =
        hashParams.get('error_description') ||
        hashParams.get('error_code') ||
        hashParams.get('error');
      if (hashError) {
        setError(humaniseAuthError(hashError));
      } else if (arrivedFromEmail) {
        setSuccessMessage("Email verified! Redirecting to your dashboard...");
      }
    }

    // Server-sent magic links arrive as an implicit session fragment. The
    // browser client uses PKCE for Google, so apply the fragment directly.
    if (accessToken && refreshToken) {
      supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken }).then(({ error }) => {
        window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
        if (error) {
          setError('That sign-in link could not be used. Request a new one.');
          return;
        }
        goToApp();
      });
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event !== 'SIGNED_IN') return;
      goToApp();
    });
    return () => subscription.unsubscribe();
  }, []);

  const handleSendMagicLink = async () => {
    if (!email || !email.trim() || !email.includes('@')) {
      setError('Please enter a valid email address first to receive a magic login link.');
      return;
    }
    setSendingMagicLink(true);
    setError(null);
    setSuccessMessage(null);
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
        setMagicLinkSent(false);
        setError('Please wait about 60 seconds before requesting another sign-in email.');
        setMagicLinkCooldownSeconds(60);
        return;
      }
      if (!res.ok) {
        setError('We could not send a sign-in email. Please try again.');
        return;
      }

      setMagicLinkSent(true);
      setDuplicateEmailDetected(false);
      setMagicLinkCooldownSeconds(60);
    } catch (e: any) {
      console.error('Magic link error:', e);
      setError(e?.message || 'Failed to send magic login link.');
    } finally {
      setSendingMagicLink(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || authAttemptInFlightRef.current) return;
    authAttemptInFlightRef.current = true;
    setLoading(true);
    setError(null);
    setNameNotice(null);
    setSuccessMessage(null);
    setDuplicateEmailDetected(false);
    setMagicLinkSent(false);

    let keepRedirectingState = false;

    try {
      const supabase = getSupabaseBrowserClient();
      const params = new URLSearchParams(window.location.search);
      const needsCookieReset =
        params.get(LOGIN_REAUTH_QUERY) === '1' || params.get(LOGIN_REAUTH_QUERY) === 'true';
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      if (needsCookieReset && supabaseUrl) {
        try {
          await supabase.auth.signOut({ scope: 'local' });
        } catch {
          // Continue — duplicate cookies are cleared below.
        }
        await clearSupabaseAuthCookiesInBrowser(supabaseUrl, window.location.hostname);
      }
      if (isLogin) {
        const { error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (error) {
           throw error;
        }
        markRecentSignIn();
        keepRedirectingState = true;
        setAuthRedirecting(true);
      } else {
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
          authAttemptInFlightRef.current = false;
          setLoading(false);
          return;
        }
        const reviewNotice = reviewNameMessage(nameResults);
        if (reviewNotice) setNameNotice(reviewNotice);

        if (!businessCategoryId) {
          setError(BUSINESS_CATEGORY_REQUIRED_MESSAGE);
          authAttemptInFlightRef.current = false;
          setLoading(false);
          return;
        }

        const checkoutNext = buildSignupCheckoutPath({
          plan: selectedPlan || 'foundation',
          returnUrl: '/payment-confirmed',
        });
        const redirectUrl = buildEmailSignupRedirectUrl(checkoutNext);

        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: redirectUrl,
            data: {
              full_name: fullName,
              company_name: companyName,
              slug: finalSlug,
              selected_plan: selectedPlan,
              business_category_id: businessCategoryId,
            },
          },
        });
        if (error) {
          if (/already registered|already been registered/i.test(error.message || '')) {
            setDuplicateEmailDetected(true);
            authAttemptInFlightRef.current = false;
            setLoading(false);
            return;
          }
          throw error;
        }

        trackSignUp('email', selectedPlan, data?.user?.id);
        
        if (data?.session === null) {
          setRegisteredEmail(email.trim());
          setIsLogin(true);
          setSuccessMessage("Account created successfully! Please check your email to verify your account.");
          setPassword('');
          setFullName('');
          setCompanyName('');
          setCustomSlug('');
          setSlugStatus(null);
          setTermsAccepted(false);
          if (typeof window !== 'undefined') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        }
      }
    } catch (err: any) {
      console.error("Signup error:", err);
      let errorMsg = 'An error occurred during authentication.';
      if (typeof err === 'string') {
        errorMsg = err;
      } else if (err && typeof err === 'object') {
        if (typeof err.message === 'string' && err.message.trim()) {
          errorMsg = err.message;
        } else if (typeof err.error_description === 'string' && err.error_description.trim()) {
          errorMsg = err.error_description;
        } else if (typeof err.error === 'string' && err.error.trim()) {
          errorMsg = err.error;
        } else if (err.error && typeof err.error.message === 'string' && err.error.message.trim()) {
          errorMsg = err.error.message;
        } else {
          try {
            const str = JSON.stringify(err);
            if (str && str !== '{}') errorMsg = str;
          } catch {
            errorMsg = String(err);
          }
        }
      }
      if (errorMsg.toLowerCase().includes('email not confirmed')) {
        errorMsg = 'Please verify your email address by clicking the link sent to your inbox before signing in, or use the "Send Magic Login Link" button below.';
      }
      setError(errorMsg);
      authAttemptInFlightRef.current = false;
    } finally {
      if (!keepRedirectingState) {
        setLoading(false);
      }
    }
  };

  const handleGoogleSignIn = async () => {
    if (!isLogin && !businessCategoryId) {
      setError(BUSINESS_CATEGORY_REQUIRED_MESSAGE);
      return;
    }
    if (loading || authAttemptInFlightRef.current) return;
    authAttemptInFlightRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const supabase = getSupabaseBrowserClient();
      const params = new URLSearchParams(window.location.search);
      const needsCookieReset =
        params.get(LOGIN_REAUTH_QUERY) === '1' || params.get(LOGIN_REAUTH_QUERY) === 'true';
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      if (needsCookieReset && supabaseUrl) {
        try {
          await supabase.auth.signOut({ scope: 'local' });
        } catch {
          // Continue — duplicate cookies are cleared below.
        }
        await clearSupabaseAuthCookiesInBrowser(supabaseUrl, window.location.hostname);
      }
      if (shouldUseGoogleOAuthPopup()) {
        const result = await startGoogleOAuthPopup(
          !isLogin && businessCategoryId
            ? { userMetadata: { business_category_id: businessCategoryId } }
            : undefined,
        );
        if (!result.ok) throw new Error(result.error);
        markRecentSignIn();
        authAttemptInFlightRef.current = false;
        setLoading(false);
        return;
      }
      const redirectUrl = publicAppPath('/dashboard');
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: redirectUrl,
          ...(!isLogin && businessCategoryId
            ? { data: { business_category_id: businessCategoryId } }
            : {}),
        },
      });
      if (error) throw error;
    } catch (err: any) {
      console.error("Google signin error:", err);
      setError(err?.message || 'Failed to initiate Google sign-in.');
      authAttemptInFlightRef.current = false;
      setLoading(false);
    }
  };

  return (
    <main
      data-testid="login-page-root"
      className={`${embeddedLayout ? 'min-h-0' : 'min-h-screen'} flex items-center justify-center bg-[#FAF9FC] p-4 font-sans relative overflow-hidden`}
    >
      {/* StyleFlo Pearl Ambient Glow Decor */}
      <div className="absolute top-[-10%] left-[-10%] w-[500px] h-[500px] bg-[#7E5FBB]/10 rounded-full blur-[120px] pointer-events-none"></div>
      <div className="absolute bottom-[-10%] right-[-10%] w-[500px] h-[500px] bg-[#260475]/10 rounded-full blur-[120px] pointer-events-none"></div>

      <div className="w-full max-w-md bg-white border border-[#EBE7F2] rounded-3xl p-8 md:p-10 shadow-[0_12px_40px_rgba(74,31,82,0.08)] relative z-10 backdrop-blur-xl">


        {error && (
          <div role="alert" className="mb-6 p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-medium leading-relaxed">
            {error}
          </div>
        )}

        {nameNotice && (
          <div role="status" className="mb-6 p-4 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl text-xs font-medium leading-relaxed">
            {nameNotice}
          </div>
        )}

        {duplicateEmailDetected && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 mb-6 text-left space-y-3 shadow-sm animate-in fade-in duration-300">
            <div className="flex items-center gap-2 text-amber-900 font-bold text-sm">
              <span className="text-xl">⚠️</span>
              <span>Email Already Registered</span>
            </div>
            <p className="text-xs text-amber-800 leading-relaxed">
              The email <strong className="text-amber-950 underline">{email}</strong> is already registered to an existing StyleFlo account. Master email addresses cannot be linked to more than one account.
            </p>
            <p className="text-xs text-amber-900 font-semibold">
              Would you like us to send a magic login link to log into your account?
            </p>
            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <button
                type="button"
                onClick={handleSendMagicLink}
                disabled={sendingMagicLink || magicLinkCooldownSeconds > 0}
                className="bg-[#260475] hover:bg-[#1d0359] text-white font-bold text-xs px-4 py-2.5 rounded-xl transition-all flex items-center justify-center gap-2 shadow-md disabled:opacity-50"
              >
                {sendingMagicLink
                  ? 'Sending Link...'
                  : magicLinkCooldownSeconds > 0
                    ? `Wait ${magicLinkCooldownSeconds}s to resend`
                    : '📩 Send Magic Login Link'}
              </button>
              <button
                type="button"
                onClick={() => setIsLogin(true)}
                className="bg-white hover:bg-slate-50 text-[#0F172A] font-semibold text-xs px-4 py-2.5 rounded-xl border border-slate-300 transition-all text-center"
              >
                🔑 Sign In with Password
              </button>
            </div>
          </div>
        )}

        {successMessage && (
          <div className="mb-6 p-4 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-semibold leading-relaxed flex items-center gap-2 animate-in fade-in duration-300">
            <span className="text-base">✓</span>
            <span>{successMessage}</span>
          </div>
        )}

        {magicLinkSent && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 mb-6 text-left space-y-2 shadow-sm animate-in fade-in duration-300">
            <div className="flex items-center gap-2 text-emerald-900 font-bold text-sm">
              <span className="text-xl">✨</span>
              <span>Magic Login Link Sent!</span>
            </div>
            <p className="text-xs text-emerald-800 leading-relaxed">
              We've sent a magic login link to <strong className="text-emerald-950 underline">{email}</strong>. Please check your inbox (and spam folder) to sign in directly.
            </p>
          </div>
        )}

        {registeredEmail && (
          <div
            data-testid="register-success-panel"
            className="text-center py-4 mb-6 space-y-4 animate-in fade-in zoom-in-95 duration-300 border-b border-slate-100"
          >
            <div className="w-16 h-16 bg-emerald-100 border-2 border-emerald-300 text-emerald-600 rounded-full flex items-center justify-center mx-auto text-3xl shadow-sm">
              ✓
            </div>
            <div className="space-y-2">
              <h3 className="text-xl font-extrabold text-[#0F172A]">Account Created Successfully!</h3>
              <p className="text-xs text-slate-600 leading-relaxed max-w-sm mx-auto">
                We&apos;ve sent a verification email to <strong className="text-slate-900 underline font-bold">{registeredEmail}</strong>.
              </p>
              <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 p-3 rounded-xl max-w-sm mx-auto font-medium">
                Please check your inbox (and spam folder) to verify your account first. Once verified, sign in below to access your dashboard.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setRegisteredEmail(null);
                setSuccessMessage(null);
                setIsLogin(false);
              }}
              className="bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs px-4 py-2.5 rounded-xl border border-slate-300 transition-all text-center"
            >
              Create Another Account
            </button>
          </div>
        )}

        {authRedirecting ? (
          <div
            data-testid="login-redirecting"
            className="py-10 text-center space-y-4 animate-in fade-in duration-300"
            aria-live="polite"
            aria-busy="true"
          >
            <svg
              className="animate-spin h-8 w-8 text-[#7E5FBB] mx-auto"
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path
                className="opacity-75"
                fill="currentColor"
                d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
              />
            </svg>
            <p className="text-sm font-semibold text-[#0F172A]">Redirecting to your dashboard…</p>
          </div>
        ) : (
          <>
            {!isLogin && !registeredEmail && (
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
            )}
            {/* PROMINENT FEATURED 1-CLICK GOOGLE SIGN IN */}
            <div className="bg-gradient-to-b from-[#F4EFFC] via-purple-50/50 to-white border-2 border-[#7E5FBB]/30 rounded-2xl p-4.5 mb-5 shadow-[0_6px_20px_rgba(126,95,187,0.12)] text-center transition-all hover:border-[#7E5FBB]/50">
              <div className="flex items-center justify-center gap-1.5 mb-2.5">
                <span className="text-[10px] font-black uppercase tracking-wider bg-[#260475] text-white px-2.5 py-0.5 rounded-full shadow-xs">⚡ RECOMMENDED</span>
                <span className="text-xs font-bold text-[#4A1F52]">Fast 1-Click {isLogin ? 'Sign In' : 'Setup'}</span>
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
                <span>{isLogin ? 'Sign In in 1-Click with Google' : 'Register in 1-Click with Google'}</span>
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
              <span className="bg-white border border-slate-200 px-3 py-1 rounded-full text-[10px] uppercase tracking-wider text-slate-500 font-bold shrink-0 shadow-2xs">Or continue with credentials</span>
              <div className="border-t border-slate-200 w-full"></div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4" data-testid="login-credentials-form">
          <div>
            <label className="block text-xs font-bold text-[#1E293B] mb-1.5 uppercase tracking-wider">Email Address</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full bg-white border border-[#CBD5E1] text-[#0F172A] rounded-xl px-4 py-3 focus:outline-none focus:border-[#7E5FBB] focus:ring-2 focus:ring-[#7E5FBB]/20 transition-all text-sm placeholder-slate-400 font-medium"
              placeholder="you@example.com"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-bold text-[#1E293B] uppercase tracking-wider">Password</label>
              {isLogin && (
                <button
                  type="button"
                  onClick={handleSendMagicLink}
                  disabled={sendingMagicLink}
                  className="text-xs font-semibold text-[#7E5FBB] hover:text-[#4A1F52] underline transition-colors disabled:opacity-50"
                >
                  {sendingMagicLink ? 'Sending link...' : '✨ Magic Login Link'}
                </button>
              )}
            </div>
            <input
              type="password"
              required={isLogin}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full bg-white border border-[#CBD5E1] text-[#0F172A] rounded-xl px-4 py-3 focus:outline-none focus:border-[#7E5FBB] focus:ring-2 focus:ring-[#7E5FBB]/20 transition-all text-sm placeholder-slate-400 font-medium"
              placeholder="••••••••"
            />
          </div>

          {!isLogin && (
            <>
              <div>
                <label className="block text-xs font-bold text-[#1E293B] mb-1.5 uppercase tracking-wider">Full Name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full bg-white border border-[#CBD5E1] text-[#0F172A] rounded-xl px-4 py-3 focus:outline-none focus:border-[#7E5FBB] focus:ring-2 focus:ring-[#7E5FBB]/20 transition-all text-sm placeholder-slate-400 font-medium"
                  placeholder="Sarah Jenkins"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#1E293B] mb-1.5 uppercase tracking-wider">Company / Salon Name</label>
                <input
                  type="text"
                  required
                  value={companyName}
                  onChange={(e) => {
                    setCompanyName(e.target.value);
                    setCustomSlug('');
                  }}
                  className="w-full bg-white border border-[#CBD5E1] text-[#0F172A] rounded-xl px-4 py-3 focus:outline-none focus:border-[#7E5FBB] focus:ring-2 focus:ring-[#7E5FBB]/20 transition-all text-sm placeholder-slate-400 font-medium"
                  placeholder="StyleFlo Lounge"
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
                          {slugStatus.code === 'reserved' || slugStatus.code === 'block' || slugStatus.code === 'emoji' ? '✕ Not available' : '✕ Already Taken'}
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

              {/* Tier selection removed — all users start on base_tier */}
              {/* REQUIRED TERMS CHECKBOX FOR SIGNUP */}
              <div className="flex items-start gap-2.5 pt-2">
                <input
                  type="checkbox"
                  id="loginTermsAccepted"
                  required
                  checked={termsAccepted}
                  onChange={(e) => setTermsAccepted(e.target.checked)}
                  className="w-4 h-4 mt-0.5 rounded border-slate-300 bg-white text-[#7E5FBB] focus:ring-[#7E5FBB]"
                />
                <label htmlFor="loginTermsAccepted" className="text-xs text-slate-600 leading-snug">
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
            </>
          )}

          {isLogin ? (
            <div className="space-y-2.5 pt-2">
              <button
                type="submit"
                disabled={loading}
                className="w-full bg-gradient-to-r from-[#260475] to-[#7E5FBB] hover:from-[#1d0359] hover:to-[#6a4ca2] text-white font-bold rounded-xl px-4 py-3 shadow-md shadow-[#7E5FBB]/25 transition-all focus:ring-2 focus:ring-[#7E5FBB] focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
              >
                {loading ? 'Signing In...' : '🔑 Sign In with Password'}
              </button>

              {turnstileSiteKey ? (
                <div
                  ref={turnstileHostRef}
                  data-testid="turnstile-widget"
                  data-sitekey={turnstileSiteKey}
                  data-turnstile-rendered={isDummyTurnstileSiteKey(turnstileSiteKey) ? 'test' : 'live'}
                  aria-label="Security check"
                  className={
                    isDummyTurnstileSiteKey(turnstileSiteKey)
                      ? 'h-px w-full overflow-hidden'
                      : 'flex min-h-[65px] w-full items-center justify-center'
                  }
                />
              ) : null}

              <button
                type="button"
                onClick={handleSendMagicLink}
                disabled={sendingMagicLink || loading || magicLinkCooldownSeconds > 0}
                className="w-full bg-[#F4EFFC] hover:bg-[#EBE3F8] text-[#260475] font-extrabold text-sm border border-[#7E5FBB]/30 hover:border-[#7E5FBB] rounded-xl px-4 py-3 transition-all flex items-center justify-center gap-2 shadow-xs disabled:opacity-50 cursor-pointer"
              >
                {sendingMagicLink ? (
                  <>
                    <svg className="animate-spin h-4 w-4 text-[#260475]" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                    <span>Sending Magic Login Link...</span>
                  </>
                ) : magicLinkCooldownSeconds > 0 ? (
                  <span>Please wait {magicLinkCooldownSeconds}s before resending</span>
                ) : (
                  <>
                    <span>✨ Send Magic Login Link</span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <button
              type="submit"
              disabled={loading || !termsAccepted}
              className="w-full bg-gradient-to-r from-[#260475] to-[#7E5FBB] hover:from-[#1d0359] hover:to-[#6a4ca2] text-white font-bold rounded-xl px-4 py-3 shadow-md shadow-[#7E5FBB]/25 transition-all focus:ring-2 focus:ring-[#7E5FBB] focus:ring-offset-2 mt-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {loading ? 'Processing...' : 'Create Account'}
            </button>
          )}
        </form>

          <div className="mt-6 text-center">
            <button
              type="button"
              onClick={() => {
                setIsLogin(!isLogin);
                setError(null);
              }}
              className="text-sm font-semibold text-[#7E5FBB] hover:text-[#4A1F52] transition-colors"
            >
              {isLogin ? "Don't have an account? Sign up" : 'Already have an account? Sign in'}
            </button>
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

function LoginPageFallback() {
  return (
    <main
      data-testid="login-page-root"
      className="min-h-screen flex items-center justify-center bg-[#FAF9FC] p-4 font-sans relative overflow-hidden"
      aria-busy="true"
    >
      <div className="absolute top-[-10%] left-[-10%] w-[500px] h-[500px] bg-[#7E5FBB]/10 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-[-10%] right-[-10%] w-[500px] h-[500px] bg-[#260475]/10 rounded-full blur-[120px] pointer-events-none" />
      <div className="w-full max-w-md bg-white border border-[#EBE7F2] rounded-3xl p-8 md:p-10 shadow-[0_12px_40px_rgba(74,31,82,0.08)] relative z-10 flex flex-col items-center justify-center min-h-[280px]">
        <svg
          className="animate-spin h-8 w-8 text-[#7E5FBB]"
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path
            className="opacity-75"
            fill="currentColor"
            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
          />
        </svg>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<LoginPageFallback />}>
      <LoginPageContent />
    </Suspense>
  );
}
