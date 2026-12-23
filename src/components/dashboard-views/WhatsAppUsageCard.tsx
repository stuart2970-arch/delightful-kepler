'use client';

import React, { useEffect, useState } from 'react';
import { browserAuthHeaders } from '@/lib/auth/client-auth-headers';

type WhatsAppUsageSummary = {
  used: number;
  remaining: number;
  allocated: number;
  packs: number;
  monthlyAllowance: number;
  alertLevel: 'none' | 'warning' | 'limit';
  percentUsed: number;
  runOut: boolean;
  addonActive: boolean;
  accountStatus: string | null;
};

export default function WhatsAppUsageCard() {
  const [summary, setSummary] = useState<WhatsAppUsageSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await fetch('/api/whatsapp/usage', {
          headers: await browserAuthHeaders(),
          cache: 'no-store',
        });
        if (!res.ok) {
          throw new Error('Could not load WhatsApp usage.');
        }
        const body = (await res.json()) as WhatsAppUsageSummary;
        if (!cancelled) setSummary(body);
      } catch (err: unknown) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load WhatsApp usage.');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section
      className="bg-[var(--awb-color2)] border border-[var(--awb-color3)] rounded-2xl p-5 space-y-3"
      data-testid="whatsapp-usage-card"
      aria-labelledby="whatsapp-usage-heading"
    >
      <h3 id="whatsapp-usage-heading" className="text-sm font-bold text-[var(--awb-color8)]">
        WhatsApp messages
      </h3>
      {isLoading ? <p className="text-xs text-[var(--awb-color6)]">Loading usage…</p> : null}
      {error ? <p className="text-xs text-rose-700">{error}</p> : null}
      {summary ? (
        <>
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
            <div>
              <dt className="text-[10px] uppercase tracking-wider text-[var(--awb-color6)]">Used</dt>
              <dd className="text-lg font-bold text-[var(--awb-color8)]" data-testid="whatsapp-usage-used">
                {summary.used}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wider text-[var(--awb-color6)]">Remaining</dt>
              <dd className="text-lg font-bold text-[var(--awb-color8)]" data-testid="whatsapp-usage-remaining">
                {summary.remaining}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wider text-[var(--awb-color6)]">Allowance</dt>
              <dd className="text-lg font-bold text-[var(--awb-color8)]" data-testid="whatsapp-usage-allowance">
                {summary.monthlyAllowance}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wider text-[var(--awb-color6)]">Packs</dt>
              <dd className="text-lg font-bold text-[var(--awb-color8)]" data-testid="whatsapp-usage-packs">
                {summary.packs}
              </dd>
            </div>
          </dl>
          {summary.alertLevel === 'warning' ? (
            <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2" data-testid="whatsapp-usage-alert">
              You have used {summary.percentUsed}% of your WhatsApp messages.
            </p>
          ) : null}
          {summary.alertLevel === 'limit' || summary.runOut ? (
            <p className="text-xs font-semibold text-rose-800 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2" data-testid="whatsapp-usage-runout">
              WhatsApp messages have run out. The AI will take a message and email you.
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
