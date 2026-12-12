import { test, expect } from '@playwright/test';
import { resolveSmsAllowance } from '../../src/lib/entitlements';

test.describe('SMS allowance resolution (STYL-463)', () => {
  test('mobile monthly invoice_addon grant counts without packs', () => {
    const balance = resolveSmsAllowance({
      packAllocated: 0,
      packConsumed: 0,
      monthlyAllowanceInLedger: 100,
      addonCatalogLimit: 100,
      currentPeriodConsumed: 40,
    });
    expect(balance.allocated).toBe(100);
    expect(balance.consumed).toBe(40);
    expect(balance.remaining).toBe(60);
  });

  test('pack plus monthly bolt-on allowance are combined', () => {
    const balance = resolveSmsAllowance({
      packAllocated: 50,
      packConsumed: 10,
      monthlyAllowanceInLedger: 100,
      addonCatalogLimit: 100,
      currentPeriodConsumed: 99,
    });
    expect(balance.allocated).toBe(150);
    expect(balance.consumed).toBe(10);
    expect(balance.remaining).toBe(140);
  });

  test('catalog-only fallback before ledger grants land', () => {
    const balance = resolveSmsAllowance({
      packAllocated: 0,
      packConsumed: 0,
      monthlyAllowanceInLedger: 0,
      addonCatalogLimit: 100,
      currentPeriodConsumed: 100,
    });
    expect(balance.allocated).toBe(100);
    expect(balance.remaining).toBe(0);
  });
});