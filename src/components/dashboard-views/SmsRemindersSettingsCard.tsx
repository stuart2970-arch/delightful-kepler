'use client';

import React, { startTransition, useCallback, useEffect, useState } from 'react';
import { browserAuthHeaders } from '@/lib/auth/client-auth-headers';
import type { SmsReminderTiming } from '@/lib/sms-reminders/types';

type Props = {
  tenantId: string | null;
  hasStyleFloMobile: boolean;
};

export default function SmsRemindersSettingsCard({ tenantId, hasStyleFloMobile }: Props) {
  const [enabled, setEnabled] = useState(true);
  const [timing, setTiming] = useState<SmsReminderTiming>('24h');
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    if (!tenantId) return;
    setIsLoading(true);
    setError(null);
    try {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
      const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
      if (!url || !key) return;
      const { createBrowserClient } = await import('@supabase/ssr');
      const client = createBrowserClient(url, key);
      const { data, error: readError } = await client
        .from('tenants')
        .select('sms_reminders_enabled, sms_reminder_timing')
        .eq('id', tenantId)
        .maybeSingle();
      if (readError) {
        setError('Could not load reminder settings.');
        return;
      }
      if (data?.sms_reminders_enabled !== undefined && data.sms_reminders_enabled !== null) {
        setEnabled(Boolean(data.sms_reminders_enabled));
      }
      if (data?.sms_reminder_timing === 'morning_of' || data?.sms_reminder_timing === '24h') {
        setTiming(data.sms_reminder_timing);
      }
    } catch {
      setError('Could not load reminder settings.');
    } finally {
      setIsLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    startTransition(() => {
      void loadSettings();
    });
  }, [loadSettings]);

  const handleSave = async () => {
    if (!tenantId) return;
    setIsSaving(true);
    setError(null);
    setSavedMessage(null);
    try {
      const res = await fetch('/api/tenants/settings', {
        method: 'PATCH',
        headers: await browserAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          tenantId,
          sms_reminders_enabled: hasStyleFloMobile ? enabled : false,
          sms_reminder_timing: timing,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === 'string' ? data.error : 'Could not save reminder settings.');
        return;
      }
      setSavedMessage('Reminder settings saved.');
    } catch {
      setError('Could not save reminder settings.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div id="sms-reminder-settings" data-testid="sms-reminder-settings-card" className="bg-white border border-[var(--awb-color3)] rounded-xl p-5 space-y-4">
      <div>
        <h4 className="text-sm font-bold text-[var(--awb-color8)]">SMS appointment reminders</h4>
        <p className="text-xs text-[var(--awb-color6)] mt-1 leading-relaxed">
          Text reminders go from your StyleFlo mobile number with your business name. Quiet hours are
          fixed at 21:00 to 08:00 UK time.
        </p>
      </div>

      {!hasStyleFloMobile ? (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          Provision your StyleFlo mobile number above to enable appointment reminders.
        </p>
      ) : null}

      <label className="flex items-start gap-3 text-sm text-[var(--awb-color7)] cursor-pointer">
        <input
          type="checkbox"
          className="mt-1 rounded border-[var(--awb-color3)]"
          checked={enabled && hasStyleFloMobile}
          disabled={!hasStyleFloMobile || isLoading || isSaving}
          onChange={(e) => setEnabled(e.target.checked)}
          aria-label="Send SMS appointment reminders"
        />
        <span>
          <span className="font-semibold text-[var(--awb-color8)]">Send SMS appointment reminders</span>
          <span className="block text-xs text-[var(--awb-color6)] mt-0.5">
            On by default when you have a StyleFlo mobile number. You can turn reminders off at any time.
          </span>
        </span>
      </label>

      <div className="space-y-1.5">
        <span className="text-[10px] uppercase font-bold tracking-wider text-[var(--awb-color6)]">
          Reminder timing
        </span>
        <div className="flex flex-col sm:flex-row gap-2">
          <label className="flex items-center gap-2 text-xs border border-[var(--awb-color3)] rounded-lg px-3 py-2 bg-[var(--awb-color2)] cursor-pointer">
            <input
              type="radio"
              name="sms_reminder_timing"
              value="24h"
              checked={timing === '24h'}
              disabled={isLoading || isSaving}
              onChange={() => setTiming('24h')}
              aria-label="Twenty-four hours before appointment"
            />
            <span>24 hours before the appointment (default)</span>
          </label>
          <label className="flex items-center gap-2 text-xs border border-[var(--awb-color3)] rounded-lg px-3 py-2 bg-[var(--awb-color2)] cursor-pointer">
            <input
              type="radio"
              name="sms_reminder_timing"
              value="morning_of"
              checked={timing === 'morning_of'}
              disabled={isLoading || isSaving}
              onChange={() => setTiming('morning_of')}
              aria-label="Morning of appointment"
            />
            <span>Morning of (08:00 UK, or 20:00 the evening before if before 09:30)</span>
          </label>
        </div>
      </div>

      {error ? (
        <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert">
          {error}
        </p>
      ) : null}
      {savedMessage ? (
        <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
          {savedMessage}
        </p>
      ) : null}

      <button
        type="button"
        onClick={handleSave}
        disabled={isSaving || isLoading || !tenantId}
        className="bg-[#198fd9] hover:bg-[#157ab9] disabled:opacity-50 text-white text-xs font-bold py-2.5 px-5 rounded-xl shadow-sm transition-all"
      >
        {isSaving ? 'Saving…' : 'Save reminder settings'}
      </button>
    </div>
  );
}