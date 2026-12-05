"use client";

import { useEffect, useState, useRef, Suspense, useCallback } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  trackPurchaseMeta,
  trackStartTrialMeta,
  hasAdvertisingConsent,
} from '@/lib/analytics';

type SessionDetails = {
  amount_paid: number;
  order_id: string;
  is_trial_checkout?: boolean;
  trial_end_unix?: number | null;
  recurring_amount?: number | null;
};

const formatBritishDate = (unixSeconds: number) =>
  new Date(unixSeconds * 1000).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

function PaymentConfirmedContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const sessionId = searchParams.get('session_id') || searchParams.get('sessionId') || '';
  const paramAmount = searchParams.get('amount');
  const paramOrderId = searchParams.get('order_id') || searchParams.get('orderId');

  const [loading, setLoading] = useState(true);
  const [amountPaid, setAmountPaid] = useState<number | null>(() =>
    paramAmount != null && paramAmount !== '' ? Number(paramAmount) : null,
  );
  const [recurringAmount, setRecurringAmount] = useState<number>(9.99);
  const [orderId, setOrderId] = useState<string>(() => paramOrderId || sessionId || 'sub_initial');
  const [isTrialCheckout, setIsTrialCheckout] = useState(false);
  const [trialEndLabel, setTrialEndLabel] = useState<string | null>(null);

  const hasFiredRef = useRef(false);

  const fireMetaConversionEvents = useCallback(
    (details: { amount: number; id: string; isTrial: boolean }) => {
      if (!details.id) return;
      const storageKey = details.isTrial
        ? `sf_trial_fired_${details.id}`
        : `sf_pur_fired_${details.id}`;
      if (sessionStorage.getItem(storageKey) || hasFiredRef.current) {
        return;
      }

      const isFrame = typeof window !== 'undefined' && window.self !== window.top;

      const fire = () => {
        if (details.isTrial) {
          trackStartTrialMeta(details.id);
        } else if (details.amount > 0) {
          trackPurchaseMeta(details.amount, details.id);
        } else {
          return;
        }
        hasFiredRef.current = true;
        sessionStorage.setItem(storageKey, 'true');
      };

      if (isFrame) {
        fire();
        return;
      }

      if (hasAdvertisingConsent()) {
        fire();
      } else {
        console.log('[Analytics] Conversion Meta event waiting for CookieYes advertising consent (ad_storage)');
      }
    },
    [],
  );

  useEffect(() => {
    let isMounted = true;

    async function loadSessionDetails() {
      if (!sessionId) {
        if (isMounted) {
          setLoading(false);
          const fallbackAmount = amountPaid ?? 0;
          const isTrial = fallbackAmount === 0;
          setIsTrialCheckout(isTrial);
          fireMetaConversionEvents({
            amount: fallbackAmount,
            id: orderId,
            isTrial,
          });
        }
        return;
      }

      try {
        const res = await fetch(`/api/billing/session-details?session_id=${encodeURIComponent(sessionId)}`);
        if (res.ok) {
          const data = (await res.json()) as SessionDetails;
          if (isMounted) {
            const paid =
              typeof data.amount_paid === 'number'
                ? data.amount_paid
                : amountPaid ?? 0;
            const finalOrderId = data.order_id || orderId;
            const trial =
              Boolean(data.is_trial_checkout) ||
              (paid === 0 && data.trial_end_unix != null);
            const recurring =
              typeof data.recurring_amount === 'number' && data.recurring_amount > 0
                ? data.recurring_amount
                : 9.99;

            setAmountPaid(paid);
            setRecurringAmount(recurring);
            setOrderId(finalOrderId);
            setIsTrialCheckout(trial);
            if (data.trial_end_unix) {
              setTrialEndLabel(formatBritishDate(data.trial_end_unix));
            }
            setLoading(false);

            fireMetaConversionEvents({
              amount: paid,
              id: finalOrderId,
              isTrial: trial,
            });
          }
        } else if (isMounted) {
          setLoading(false);
          const fallbackAmount = amountPaid ?? 9.99;
          fireMetaConversionEvents({
            amount: fallbackAmount,
            id: orderId,
            isTrial: false,
          });
        }
      } catch (err) {
        console.error('Failed to load session details', err);
        if (isMounted) {
          setLoading(false);
          const fallbackAmount = amountPaid ?? 9.99;
          fireMetaConversionEvents({
            amount: fallbackAmount,
            id: orderId,
            isTrial: false,
          });
        }
      }
    }

    loadSessionDetails();

    const handleConsentUpdate = () => {
      fireMetaConversionEvents({
        amount: amountPaid ?? 0,
        id: orderId,
        isTrial: isTrialCheckout,
      });
    };

    document.addEventListener('cookieyes_consent_update', handleConsentUpdate);

    return () => {
      isMounted = false;
      document.removeEventListener('cookieyes_consent_update', handleConsentUpdate);
    };
  }, [sessionId, amountPaid, orderId, isTrialCheckout, fireMetaConversionEvents]);

  const displayAmount = amountPaid ?? 0;

  return (
    <main className="min-h-screen flex flex-col items-center justify-center py-12 px-4 bg-[#FAF9FC] font-sans relative overflow-hidden">
      <div className="absolute top-[-10%] left-[-10%] w-[500px] h-[500px] bg-[#7E5FBB]/10 rounded-full blur-[120px] pointer-events-none"></div>
      <div className="absolute bottom-[-10%] right-[-10%] w-[500px] h-[500px] bg-[#260475]/10 rounded-full blur-[120px] pointer-events-none"></div>

      <div className="w-full max-w-lg bg-white border border-[#EBE7F2] rounded-3xl p-8 md:p-10 shadow-[0_12px_40px_rgba(74,31,82,0.08)] relative z-10 backdrop-blur-xl text-center">
        {loading ? (
          <div className="py-12 space-y-4">
            <div className="animate-spin w-10 h-10 border-4 border-[#7E5FBB] border-t-transparent rounded-full mx-auto"></div>
            <p className="text-sm font-semibold text-slate-600">
              {isTrialCheckout ? 'Starting your free trial…' : 'Confirming your subscription payment…'}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="w-20 h-20 bg-emerald-50 border-2 border-emerald-200 rounded-full flex items-center justify-center mx-auto text-emerald-600 text-3xl shadow-sm animate-in zoom-in duration-300">
              ✓
            </div>

            <div className="space-y-2">
              <span className="text-[11px] uppercase tracking-wider font-extrabold text-emerald-800 bg-emerald-100/70 px-3 py-1 rounded-full border border-emerald-200">
                {isTrialCheckout ? 'Free trial started' : 'Payment confirmed'}
              </span>
              <h1 className="text-2xl font-black text-[#0F172A] tracking-tight pt-2">
                Welcome to StyleFlo AI!
              </h1>
              <p className="text-sm text-slate-600 max-w-sm mx-auto leading-relaxed">
                {isTrialCheckout ? (
                  <>
                    Your free trial is now active. You have not been charged today
                    {trialEndLabel ? (
                      <>
                        ; your first payment of £{recurringAmount.toFixed(2)} will be taken on{' '}
                        <span className="font-semibold text-slate-700">{trialEndLabel}</span>.
                      </>
                    ) : (
                      <>
                        ; your first payment of £{recurringAmount.toFixed(2)} will be taken when
                        the trial ends.
                      </>
                    )}
                  </>
                ) : (
                  'Your payment was successful and your 24/7 AI Receptionist subscription is now active.'
                )}
              </p>
            </div>

            <div className="bg-gradient-to-r from-[#F4EFFC] via-purple-50 to-[#FAF9FC] border border-[#7E5FBB]/30 rounded-2xl p-5 text-left space-y-3 shadow-2xs">
              <div className="flex justify-between items-center text-xs">
                <span className="text-slate-500 font-medium">Status</span>
                <span className="inline-flex items-center gap-1 font-bold text-emerald-700 bg-emerald-100/60 px-2.5 py-0.5 rounded-full">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                  {isTrialCheckout ? 'Trial active' : 'Confirmed & active'}
                </span>
              </div>
              <div className="flex justify-between items-center text-xs">
                <span className="text-slate-500 font-medium">
                  {isTrialCheckout ? 'Amount due today' : 'Amount paid'}
                </span>
                <span className="font-extrabold text-[#0F172A] text-sm">
                  £{displayAmount.toFixed(2)} GBP
                </span>
              </div>
              {isTrialCheckout ? (
                <div className="flex justify-between items-center text-xs">
                  <span className="text-slate-500 font-medium">First payment</span>
                  <span className="font-semibold text-[#0F172A] text-sm">
                    £{recurringAmount.toFixed(2)} GBP
                    {trialEndLabel ? ` on ${trialEndLabel}` : ' when trial ends'}
                  </span>
                </div>
              ) : null}
              <div className="flex justify-between items-center text-xs pt-1 border-t border-purple-100">
                <span className="text-slate-500 font-medium">Payment reference</span>
                <span
                  className="font-mono text-[11px] text-[#7E5FBB] truncate max-w-[200px]"
                  title={orderId}
                >
                  {orderId}
                </span>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={() => router.push('/dashboard')}
                className="w-full bg-gradient-to-r from-[#260475] to-[#7E5FBB] hover:from-[#1d0359] hover:to-[#6a4ca2] text-white font-extrabold text-sm sm:text-base rounded-xl py-3.5 px-6 shadow-md shadow-[#7E5FBB]/25 transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0 cursor-pointer"
              >
                Go to workspace dashboard →
              </button>
            </div>

            {!isTrialCheckout && displayAmount > 0 ? (
              <p className="text-[11px] text-slate-400">
                A receipt has also been sent to your billing email address.
              </p>
            ) : null}
          </div>
        )}
      </div>
    </main>
  );
}

export default function PaymentConfirmedPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#FAF9FC] text-slate-800 flex items-center justify-center">
          <div className="animate-spin w-8 h-8 border-4 border-[#7E5FBB] border-t-transparent rounded-full"></div>
        </div>
      }
    >
      <PaymentConfirmedContent />
    </Suspense>
  );
}