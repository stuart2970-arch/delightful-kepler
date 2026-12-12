'use client';

import React, { useEffect, useState } from 'react';
import AddOnUpsellModal from '@/components/AddOnUpsellModal';
import { browserAuthHeaders } from '@/lib/auth/client-auth-headers';
import { useDashboardStore } from '@/lib/store';
import type { SmsReminderDashboardSummary } from '@/lib/sms-reminders/load-dashboard-summary';
import type { ReminderWindowStats } from '@/lib/sms-reminders/dashboard-summary';

type Props = {
  tenantId: string | null;
};

const londonDateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

const formatWhen = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return londonDateTime.format(date);
};

const textsLeftCopy = (remaining: number) => (
  remaining === 1 ? '1 text left this period' : `${remaining} texts left this period`
);

const WindowStats = ({ title, stats, testId }: { title: string; stats: ReminderWindowStats; testId: string }) => (
  <div className="bg-[var(--awb-color2)] border border-[var(--awb-color3)] rounded-xl p-4" data-testid={testId}>
    <h4 className="text-[10px] uppercase font-bold tracking-wider text-[var(--awb-color6)]">{title}</h4>
    <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
      <div>
        <dt className="text-[10px] text-[var(--awb-color6)]">Sent</dt>
        <dd className="text-lg font-bold text-[var(--awb-color8)]" data-testid={`${testId}-sent`}>{stats.sent}</dd>
      </div>
      <div>
        <dt className="text-[10px] text-[var(--awb-color6)]">Skipped</dt>
        <dd className="text-lg font-bold text-[var(--awb-color8)]" data-testid={`${testId}-skipped`}>{stats.skipped}</dd>
      </div>
      <div>
        <dt className="text-[10px] text-[var(--awb-color6)]">Failed</dt>
        <dd className="text-lg font-bold text-[var(--awb-color8)]" data-testid={`${testId}-failed`}>{stats.failed}</dd>
      </div>
    </dl>
    {stats.skipReasons.length > 0 ? (
      <ul className="mt-3 space-y-1" data-testid={`${testId}-reasons`}>
        {stats.skipReasons.map((entry) => (
          <li key={entry.reason} className="flex justify-between gap-3 text-xs text-[var(--awb-color7)]">
            <span>{entry.reason}</span>
            <span className="font-semibold">{entry.count}</span>
          </li>
        ))}
      </ul>
    ) : (
      <p className="mt-3 text-xs text-[var(--awb-color6)]">No skipped reminders in this period.</p>
    )}
  </div>
);

export default function SmsRemindersDashboardCard({ tenantId }: Props) {
  const setActiveTab = useDashboardStore((state) => state.setActiveTab);
  const [summary, setSummary] = useState<SmsReminderDashboardSummary | null>(null);
  const [hidden, setHidden] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [packOpen, setPackOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await fetch('/api/sms-reminders/dashboard', {
          headers: await browserAuthHeaders(),
        });
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setError('Could not load SMS reminders.');
          return;
        }
        if (body?.visible === false) {
          setHidden(true);
          return;
        }
        setSummary(body as SmsReminderDashboardSummary);
      } catch {
        if (!cancelled) setError('Could not load SMS reminders.');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [tenantId]);

  const handleOpenSettings = () => {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'telephony');
    url.searchParams.set('channel', 'mobile');
    window.history.replaceState({}, '', `${url.pathname}${url.search}`);
    setActiveTab('telephony');
    window.setTimeout(() => {
      document.getElementById('sms-reminder-settings')?.scrollIntoView({ block: 'start' });
    }, 150);
  };

  if (hidden) return null;

  if (isLoading) {
    return (
      <div className="bg-white border border-[var(--awb-color3)] rounded-2xl p-5" data-testid="sms-reminders-dashboard-loading">
        <p className="text-sm text-[var(--awb-color6)]">Loading SMS reminders…</p>
      </div>
    );
  }

  if (error || !summary) {
    return (
      <div className="bg-white border border-[var(--awb-color3)] rounded-2xl p-5" role="alert">
        <p className="text-sm text-red-700">{error || 'Could not load SMS reminders.'}</p>
      </div>
    );
  }

  const textsRunOut = summary.texts?.textsRunOut === true;

  return (
    <>
      <section
        className="bg-white border border-[var(--awb-color3)] rounded-2xl p-5 md:p-6 shadow-sm space-y-5"
        data-testid="sms-reminders-dashboard-card"
        aria-label="SMS appointment reminders"
      >
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-[var(--awb-color8)]">SMS reminders</h3>
            <p className="text-sm text-[var(--awb-color7)] mt-1" data-testid="sms-reminders-status">
              {summary.remindersEnabled ? 'Reminders are on.' : 'Reminders are off.'}
              {' '}
              <span data-testid="sms-reminders-timing">{summary.timingLabel}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={handleOpenSettings}
            data-testid="sms-reminders-open-settings"
            className="shrink-0 bg-[var(--awb-color2)] hover:bg-[var(--awb-color3)] text-[var(--awb-color8)] border border-[var(--awb-color3)] text-xs font-bold py-2.5 px-4 rounded-xl"
          >
            Reminder settings
          </button>
        </div>

        {textsRunOut ? (
          <div
            className="bg-red-50 border border-red-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
            data-testid="sms-reminders-paused"
            role="status"
          >
            <p className="text-sm font-semibold text-red-800">
              Texts have run out. Reminders are paused.
            </p>
            <button
              type="button"
              onClick={() => setPackOpen(true)}
              data-testid="sms-reminders-buy-pack"
              aria-label="Buy a text pack"
              className="shrink-0 bg-[#198fd9] hover:bg-[#157ab9] text-white text-xs font-bold py-2.5 px-4 rounded-xl"
            >
              Buy a text pack
            </button>
          </div>
        ) : null}

        <div data-testid="sms-reminders-texts-left">
          {summary.texts ? (
            <>
              <p className="text-sm font-semibold text-[var(--awb-color8)]">
                {textsLeftCopy(summary.texts.remaining)}
              </p>
              <p className="text-xs text-[var(--awb-color6)] mt-1">
                Allowance and packs: {summary.texts.allocated} texts this period
                {summary.texts.consumed > 0 ? `, ${summary.texts.consumed} used` : ''}.
              </p>
            </>
          ) : (
            <p className="text-sm text-[var(--awb-color6)]">Texts left could not be loaded.</p>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <WindowStats title="Last 7 days" stats={summary.last7Days} testId="sms-reminders-7d" />
          <WindowStats title="Last 30 days" stats={summary.last30Days} testId="sms-reminders-30d" />
        </div>

        <div>
          <h4 className="text-sm font-bold text-[var(--awb-color8)]">Upcoming reminders</h4>
          {summary.upcoming.length === 0 ? (
            <p className="text-xs text-[var(--awb-color6)] mt-2">No upcoming reminders.</p>
          ) : (
            <ul className="mt-2 divide-y divide-[var(--awb-color3)]" data-testid="sms-reminders-upcoming">
              {summary.upcoming.map((item) => (
                <li key={item.id} className="py-2 flex flex-col sm:flex-row sm:justify-between gap-1 text-xs">
                  <span className="font-semibold text-[var(--awb-color8)]">{item.customerName}</span>
                  <span className="text-[var(--awb-color6)]">
                    Appointment {formatWhen(item.appointmentStart)}. Reminder {formatWhen(item.scheduledFor)}.
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {tenantId ? (
        <AddOnUpsellModal
          isOpen={packOpen}
          onClose={() => setPackOpen(false)}
          category="sms_pack"
          tenantId={tenantId}
        />
      ) : null}
    </>
  );
}
