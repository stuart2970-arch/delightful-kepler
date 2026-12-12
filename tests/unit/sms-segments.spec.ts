import { test, expect } from '@playwright/test';
import { countSmsSegments } from '../../src/lib/sms/sms-segments';

test.describe('SMS segment counting', () => {
  test('empty body uses zero segments', () => {
    expect(countSmsSegments('')).toBe(0);
  });

  test('short GSM-7 message is one segment', () => {
    expect(countSmsSegments('Reminder from StyleFlo: Tue 16 Dec at 14:30.')).toBe(1);
  });

  test('long GSM-7 message spans multiple segments at 153 chars', () => {
    const body = 'a'.repeat(161);
    expect(countSmsSegments(body)).toBe(2);
  });

  test('unicode switches to UCS-2 segment sizing', () => {
    const emoji = '🙂'.repeat(71);
    expect(countSmsSegments(emoji)).toBe(2);
  });
});