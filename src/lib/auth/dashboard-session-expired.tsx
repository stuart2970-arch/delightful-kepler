'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import {
  LOGIN_REAUTH_QUERY,
  clearRecentSignInMarker,
  hadRecentSignIn,
} from '@/lib/auth/supabase-ssr-cookies';

export const DASHBOARD_SESSION_EXPIRED_EVENT = 'styleflo:dashboard-session-expired';
export const DASHBOARD_SESSION_EXPIRED_MESSAGE =
  'Your session has expired — sign in again';
export const DASHBOARD_STALE_COOKIE_MESSAGE =
  'We found an old sign-in cookie that blocked your new session';
export const DASHBOARD_STALE_COOKIE_HINT =
  'We cleared conflicting sign-in data. Sign in once more — if this keeps happening, try a private window or clear site data for styleflo.ai and app.styleflo.ai.';

type SessionExpiredDetail = { recentSignIn?: boolean };

export function notifyDashboardSessionExpired(): void {
  if (typeof window === 'undefined') return;
  const recentSignIn = hadRecentSignIn();
  window.dispatchEvent(
    new CustomEvent<SessionExpiredDetail>(DASHBOARD_SESSION_EXPIRED_EVENT, {
      detail: { recentSignIn },
    }),
  );
}

export function DashboardSessionExpiredPrompt() {
  const [visible, setVisible] = useState(false);
  const [recentSignIn, setRecentSignIn] = useState(false);
  const pathname = usePathname();

  const goToLogin = useCallback(() => {
    const returnPath =
      typeof window !== 'undefined'
        ? `${pathname || '/dashboard'}${window.location.search || ''}`
        : '/dashboard';
    const params = new URLSearchParams();
    params.set('next', returnPath);
    params.set(LOGIN_REAUTH_QUERY, '1');
    window.location.assign(`/login?${params.toString()}`);
  }, [pathname]);

  useEffect(() => {
    const onExpired = (event: Event) => {
      const detail = (event as CustomEvent<SessionExpiredDetail>).detail;
      setRecentSignIn(Boolean(detail?.recentSignIn));
      setVisible(true);
    };
    window.addEventListener(DASHBOARD_SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(DASHBOARD_SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  if (!visible) return null;

  return (
    <div
      role="alertdialog"
      aria-labelledby="sf-session-expired-title"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4"
    >
      <div className="max-w-md w-full rounded-2xl bg-white border border-[#EBE7F2] shadow-xl p-6 space-y-4">
        <h2 id="sf-session-expired-title" className="text-lg font-bold text-[#260475]">
          {recentSignIn ? DASHBOARD_STALE_COOKIE_MESSAGE : DASHBOARD_SESSION_EXPIRED_MESSAGE}
        </h2>
        <p className="text-sm text-slate-600">
          {recentSignIn
            ? DASHBOARD_STALE_COOKIE_HINT
            : 'For your security, please sign in again to continue managing billing and add-ons.'}
        </p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => {
              clearRecentSignInMarker();
              goToLogin();
            }}
            className="flex-1 bg-[#7E5FBB] hover:bg-[#6B4FA8] text-white font-semibold py-2.5 px-4 rounded-xl transition-colors"
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              clearRecentSignInMarker();
              setVisible(false);
            }}
            className="py-2.5 px-4 rounded-xl border border-slate-200 text-slate-700 font-medium"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}