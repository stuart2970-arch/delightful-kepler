import { test, expect } from '@playwright/test';
import {
  NON_BILLABLE_VAPI_ENDED_REASON_PATTERNS,
  isNonBillableVapiEndedReason,
  voiceCallBillableMinutes,
} from '../../src/lib/voice/voice-call-billable-minutes';

const TS0 = '2026-11-01T12:00:00.000Z';

function atOffsetSeconds(seconds: number): string {
  return new Date(Date.parse(TS0) + seconds * 1000).toISOString();
}

test.describe('STYL-311 voice call billable minutes', () => {
  test('exports non-billable endedReason patterns', () => {
    expect(NON_BILLABLE_VAPI_ENDED_REASON_PATTERNS).toContain('pipeline-error*');
    expect(NON_BILLABLE_VAPI_ENDED_REASON_PATTERNS).toContain('customer-did-not-answer');
  });

  test('pipeline-error 401 after 10.65s bills 0 minutes', () => {
    const call = {
      endedReason: 'pipeline-error-custom-llm-401-unauthorized',
      startedAt: TS0,
      endedAt: atOffsetSeconds(10.65),
    };
    expect(voiceCallBillableMinutes({}, call)).toBe(0);
  });

  test('call.start.error with no times bills 0', () => {
    expect(
      voiceCallBillableMinutes({}, { endedReason: 'call.start.error-provider-rejected' }),
    ).toBe(0);
  });

  test('equal start and end bills 0', () => {
    const call = {
      endedReason: 'customer-ended-call',
      startedAt: TS0,
      endedAt: TS0,
      durationSeconds: 30,
    };
    expect(voiceCallBillableMinutes({}, call)).toBe(0);
  });

  test('customer-did-not-answer and customer-busy bill 0', () => {
    expect(voiceCallBillableMinutes({}, { endedReason: 'customer-did-not-answer', durationSeconds: 120 })).toBe(0);
    expect(voiceCallBillableMinutes({}, { endedReason: 'customer-busy', durationSeconds: 45 })).toBe(0);
  });

  test('57s customer-ended-call bills 1 minute', () => {
    const call = {
      endedReason: 'customer-ended-call',
      startedAt: TS0,
      endedAt: atOffsetSeconds(57),
    };
    expect(voiceCallBillableMinutes({}, call)).toBe(1);
  });

  test('40s silence-timed-out bills 1 minute', () => {
    const call = {
      endedReason: 'silence-timed-out',
      startedAt: TS0,
      endedAt: atOffsetSeconds(40),
    };
    expect(voiceCallBillableMinutes({}, call)).toBe(1);
  });

  test('duration boundary rounding uses ceil per call', () => {
    const billable = { endedReason: 'customer-ended-call' };
    expect(voiceCallBillableMinutes({}, { ...billable, durationSeconds: 1 })).toBe(1);
    expect(voiceCallBillableMinutes({}, { ...billable, durationSeconds: 59 })).toBe(1);
    expect(voiceCallBillableMinutes({}, { ...billable, durationSeconds: 60 })).toBe(1);
    expect(voiceCallBillableMinutes({}, { ...billable, durationSeconds: 61 })).toBe(2);
    expect(voiceCallBillableMinutes({}, { ...billable, durationSeconds: 0 })).toBe(0);
  });

  test('same minutes from timestamps, durationSeconds, or durationMs', () => {
    const base = {
      endedReason: 'customer-ended-call',
      startedAt: TS0,
      endedAt: atOffsetSeconds(57),
    };
    const fromTs = voiceCallBillableMinutes({}, base);
    const fromSec = voiceCallBillableMinutes({}, { endedReason: base.endedReason, durationSeconds: 57 });
    const fromMs = voiceCallBillableMinutes({}, { endedReason: base.endedReason, durationMs: 57_000 });
    expect(fromTs).toBe(1);
    expect(fromSec).toBe(fromTs);
    expect(fromMs).toBe(fromTs);
  });

  test('isNonBillableVapiEndedReason matches prefixes and exact reasons', () => {
    expect(isNonBillableVapiEndedReason('pipeline-error-custom-llm-401-unauthorized')).toBe(true);
    expect(isNonBillableVapiEndedReason('assistant-request-failed')).toBe(true);
    expect(isNonBillableVapiEndedReason('twilio-failed-to-connect-call')).toBe(true);
    expect(isNonBillableVapiEndedReason('customer-ended-call')).toBe(false);
    expect(isNonBillableVapiEndedReason('exceeded-max-duration')).toBe(false);
  });
});