import { verifyChatSessionToken } from '@/lib/chat-session';
import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { resolveSsoCookieDomain } from '@/lib/env/cookie-domain';
import {
  clearSupabaseAuthCookiesOnProxyResponse,
  isLoginForceReauth,
  isRefreshTokenNotFoundError,
  resolveSupabaseAuthCookieOptions,
} from '@/lib/auth/supabase-ssr-cookies';
import { publicAppPath } from '@/lib/env/public-app-url';
import { resolveSafeSfPathRedirect } from '@/lib/env/sf-path';
import {
  resolvePostSignupCheckoutNext,
  tenantRequiresFoundationCheckout,
} from '@/lib/billing/signup-checkout-gate';

// Unauthenticated public routes requiring Cloudflare Turnstile bot verification
const PUBLIC_TURNSTILE_ROUTES = ['/api/chat/public-init'];

// Authenticated chat stream routes requiring session JWT authorization
const CHAT_STREAM_ROUTES = ['/api/chat/stream'];

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-session-token, x-turnstile-token, authorization',
};

export async function proxy(request: NextRequest) {
  // Widget config (GET /api/chatbots/:id) is public and loaded on other sites.
  // Those reads must not wait on Auth or receive a Set-Cookie. POST, PATCH,
  // PUT, and DELETE are dashboard saves. They stay in this proxy so getUser()
  // below rotates an expired access-token cookie before the route reads it.
  // The matcher used to skip every /api/chatbots path, so a welcome-message
  // PATCH kept the stale cookie and then rejected the expired Bearer as well.
  if (
    request.nextUrl.pathname.startsWith('/api/chatbots') &&
    (request.method === 'GET' || request.method === 'HEAD')
  ) {
    return NextResponse.next();
  }

  // Visitor terms and privacy are public. They must not wait on Auth or be
  // sent to the dashboard. The page itself returns 404 until
  // VISITOR_LEGAL_PAGES_ENABLED is the exact string true.
  if (request.nextUrl.pathname === '/v' || request.nextUrl.pathname.startsWith('/v/')) {
    return NextResponse.next();
  }

  // 0. CORS preflight. Auth routes stay same-origin: no wildcard header.
  if (request.method === 'OPTIONS') {
    const preflightPath = request.nextUrl.pathname;
    if (preflightPath.startsWith('/api/billing/')) {
      // Route-level CORS: never attach the public wildcard on billing.
      return NextResponse.next();
    }
    if (
      preflightPath.startsWith('/api/auth/magic-link') ||
      preflightPath.startsWith('/api/auth/check-email')
    ) {
      return new NextResponse(null, { status: 204 });
    }
    return new NextResponse(null, {
      status: 200,
      headers: corsHeaders,
    });
  }

  const pathname = request.nextUrl.pathname;

  // 1. FRONT-DOOR BOT PROTECTION: Turnstile verification for unauthenticated signup & widget init
  if (PUBLIC_TURNSTILE_ROUTES.some((route) => pathname.startsWith(route))) {
    const turnstileToken = request.headers.get('x-turnstile-token');
    const clientIp = request.headers.get('x-forwarded-for') || (request as any).ip || '127.0.0.1';
    const isProd = process.env.NODE_ENV === 'production' || process.env.NEXT_PUBLIC_ENV === 'production';
    const secretKey = process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY;

    if (isProd && !secretKey) {
      console.error('[Security Critical] CLOUDFLARE_TURNSTILE_SECRET_KEY is missing in production environment!');
      return new NextResponse(
        JSON.stringify({
          success: false,
          error: 'Security gate misconfiguration in production.',
        }),
        {
          status: 500,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        }
      );
    }

    let effectiveSecret = secretKey || '1x0000000000000000000000000000000AA';
    if (!isProd) {
      if (turnstileToken?.startsWith('2x')) {
        effectiveSecret = '2x0000000000000000000000000000000AA';
      } else if (turnstileToken?.startsWith('1x')) {
        effectiveSecret = '1x0000000000000000000000000000000AA';
      }
    }
    const isDevSecret = effectiveSecret === '1x0000000000000000000000000000000AA';

    if (!turnstileToken) {
      return new NextResponse(
        JSON.stringify({
          success: false,
          error: 'Bot protection token is missing. Access denied.',
        }),
        {
          status: 401,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        }
      );
    }

    try {
      const formData = new URLSearchParams();
      formData.append('secret', effectiveSecret);
      formData.append('response', turnstileToken);
      formData.append('remoteip', clientIp);

      const verificationResponse = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: formData.toString(),
        }
      );

      const verificationResult = (await verificationResponse.json()) as { success: boolean; 'error-codes'?: string[] };

      if (!verificationResult.success) {
        console.warn(`[Bot Warning] Turnstile verification failed for IP: ${clientIp}. Errors:`, verificationResult['error-codes']);
        
        return new NextResponse(
          JSON.stringify({
            success: false,
            error: 'Bot challenge verification failed. Access denied.',
            details: isDevSecret ? 'Development sandbox bypass active' : undefined,
          }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          }
        );
      }

      console.log(`[Security] Turnstile verification passed for IP: ${clientIp}`);
    } catch (error) {
      console.error('[Security Error] Failed to contact Cloudflare Turnstile verify API:', error);
      
      return new NextResponse(
        JSON.stringify({
          success: false,
          error: 'Security gate temporary malfunction. Please try again.',
        }),
        {
          status: 502,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        }
      );
    }
  }

  // 2. CHAT STREAM PROTECTION: Validate Authorization JWT header or cryptographically signed session token
  if (CHAT_STREAM_ROUTES.some((route) => pathname.startsWith(route))) {
    const authHeader = request.headers.get('authorization');
    const sessionToken = request.headers.get('x-session-token');

    if (!authHeader && !sessionToken) {
      return new NextResponse(
        JSON.stringify({
          success: false,
          error: 'Unauthorized. Valid signed session token or JWT required to access chat stream.',
        }),
        {
          status: 401,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        }
      );
    }

    // Cryptographic token verification for session tokens
    if (!authHeader && sessionToken) {
      const verification = verifyChatSessionToken(sessionToken);
      if (!verification.valid) {
        return new NextResponse(
          JSON.stringify({
            success: false,
            error: `Unauthorized. ${verification.error || 'Invalid session token signature.'}`,
          }),
          {
            status: 401,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
          }
        );
      }
    }
  }

  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    console.error("Middleware Error: Supabase environment variables are missing at runtime.");
    return NextResponse.next({ request });
  }

  const isLocal = process.env.NODE_ENV === 'development' || process.env.NEXT_PUBLIC_ENV === 'development';
  const hostname = request.nextUrl.hostname;
  const sharedDomain = resolveSsoCookieDomain({
    appEnv: process.env.APP_ENV || process.env.NEXT_PUBLIC_ENV,
    nodeEnv: process.env.NODE_ENV,
    hostname,
  });
  const forceReauth = isLoginForceReauth(request);
  const supabaseCookieOptions = resolveSupabaseAuthCookieOptions(hostname);

  const supabase = createServerClient(
    supabaseUrl,
    supabaseAnonKey,
    {
      cookieOptions: supabaseCookieOptions,
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value);
          });
          
          supabaseResponse = NextResponse.next({
            request,
          });
          
          cookiesToSet.forEach(({ name, value, options }) => {
            supabaseResponse.cookies.set(name, value, options);
          });
        },
      },
    }
  );

  if (forceReauth) {
    await clearSupabaseAuthCookiesOnProxyResponse(request, supabaseResponse, supabaseUrl);
  }

  const {
    data: { user },
    error: authUserError,
  } = await supabase.auth.getUser();

  let effectiveUser = user;
  if (authUserError && isRefreshTokenNotFoundError(authUserError)) {
    await clearSupabaseAuthCookiesOnProxyResponse(request, supabaseResponse, supabaseUrl);
    effectiveUser = null;
  }

  // 3. SUPERADMIN DEFENCE-IN-DEPTH: Deny unauthenticated access to all /api/superadmin/* endpoints
  if (pathname.startsWith('/api/superadmin')) {
    let superadminUser = effectiveUser;
    if (!superadminUser) {
      const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
      if (authHeader?.startsWith('Bearer ')) {
        const token = authHeader.substring(7).trim();
        if (token) {
          const { data: jwtData } = await supabase.auth.getUser(token);
          if (jwtData?.user) {
            superadminUser = jwtData.user;
          }
        }
      }
    }

    if (!superadminUser) {
      return new NextResponse(
        JSON.stringify({ error: 'Authentication required' }),
        {
          status: 401,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        }
      );
    }
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();

  // Sync SSO token for WordPress
  if (session?.access_token && effectiveUser) {
    supabaseResponse.cookies.set('styleflo_sso_token', session.access_token, {
      ...(sharedDomain ? { domain: sharedDomain } : {}),
      path: '/',
      sameSite: 'lax',
      secure: !isLocal,
      maxAge: 60 * 60 * 24 * 7 // 1 week
    });
  } else {
    supabaseResponse.cookies.delete({
      name: 'styleflo_sso_token',
      ...(sharedDomain ? { domain: sharedDomain } : {}),
      path: '/'
    });
  }

  const isProtectedRoute = request.nextUrl.pathname.startsWith('/dashboard');

  const foundationCheckoutBypass =
    pathname.startsWith('/api/billing') ||
    pathname.startsWith('/billing/') ||
    pathname.startsWith('/auth/') ||
    pathname === '/payment-confirmed' ||
    pathname === '/register';

  // Helper to transfer cookies to a redirect response
  const redirectWithCookies = (url: URL) => {
    const redirectResponse = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach(cookie => {
      redirectResponse.cookies.set(cookie.name, cookie.value, cookie);
    });
    return redirectResponse;
  };

  const redirectToFoundationCheckoutIfNeeded = async () => {
    if (!effectiveUser || foundationCheckoutBypass) return null;

    const { data: profile } = await supabase
      .from('profiles')
      .select('tenant_id, role, is_super_admin')
      .eq('id', effectiveUser.id)
      .maybeSingle();

    if (!profile?.tenant_id) return null;

    const { data: tenant } = await supabase
      .from('tenants')
      .select('is_active, subscription_status')
      .eq('id', profile.tenant_id)
      .maybeSingle();

    if (
      !tenantRequiresFoundationCheckout({
        role: profile.role,
        is_super_admin: profile.is_super_admin,
        is_active: tenant?.is_active,
        subscription_status: tenant?.subscription_status,
      })
    ) {
      return null;
    }

    const checkoutPath = resolvePostSignupCheckoutNext(
      effectiveUser.user_metadata as Record<string, unknown> | undefined,
    );
    const checkoutUrl = new URL(publicAppPath(checkoutPath));
    return redirectWithCookies(checkoutUrl);
  };

  if (request.nextUrl.pathname === '/') {
    const sfTarget = resolveSafeSfPathRedirect(request.nextUrl.searchParams);
    if (sfTarget) {
      const destination = request.nextUrl.clone();
      const target = new URL(sfTarget, request.nextUrl.origin);
      destination.pathname = target.pathname;
      destination.search = target.search;
      return redirectWithCookies(destination);
    }
    if (request.nextUrl.searchParams.get('mode') === 'register') {
      const registerUrl = request.nextUrl.clone();
      registerUrl.pathname = '/register';
      return redirectWithCookies(registerUrl);
    }
    const dashboardUrl = request.nextUrl.clone();
    dashboardUrl.pathname = '/dashboard';
    return redirectWithCookies(dashboardUrl);
  }

  if (isProtectedRoute && !effectiveUser) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = '/login';
    return redirectWithCookies(loginUrl);
  }

  if (isProtectedRoute && effectiveUser) {
    const checkoutRedirect = await redirectToFoundationCheckoutIfNeeded();
    if (checkoutRedirect) return checkoutRedirect;
  }

  if (request.nextUrl.pathname === '/login' && effectiveUser && !forceReauth) {
    const checkoutRedirect = await redirectToFoundationCheckoutIfNeeded();
    if (checkoutRedirect) return checkoutRedirect;
    const dashboardUrl = request.nextUrl.clone();
    dashboardUrl.pathname = '/dashboard';
    dashboardUrl.search = '';
    return redirectWithCookies(dashboardUrl);
  }

  // Ensure public cross-origin endpoints under /api/chat/* carry full CORS headers
  if (pathname.startsWith('/api/chat/')) {
    Object.entries(corsHeaders).forEach(([k, v]) => {
      supabaseResponse.headers.set(k, v);
    });
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|api/track|widget.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
