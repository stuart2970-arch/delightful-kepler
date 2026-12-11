import { test, expect } from '@playwright/test';
import {
  parseSignupAddonPriceParamsFromSearchParams,
  parseSignupAddonPricesFromRequestBody,
  resolveSignupAddonTierForCheckout,
  signupAddonPriceQueryKey,
} from '../../src/lib/billing/signup-addon-tier-params';

const MOBILE_CATALOG = {
  monthly_price_pence: 1099,
  max_price_pence: 1499,
  price_step_pence: 100,
  included_sms: 100,
  max_sms: 500,
};

test.describe('STYL-458 signup addon tier params', () => {
  test('signupAddonPriceQueryKey uses addon_price_<catalogId> contract', () => {
    expect(signupAddonPriceQueryKey('mobile_addon')).toBe('addon_price_mobile_addon');
    expect(signupAddonPriceQueryKey('landline_addon')).toBe('addon_price_landline_addon');
  });

  test('parseSignupAddonPriceParamsFromSearchParams reads only addon_price_* keys', () => {
    const params = new URLSearchParams(
      'plan=foundation&addons=mobile_addon&addon_price_mobile_addon=1199&addon=ignored',
    );
    expect(parseSignupAddonPriceParamsFromSearchParams(params)).toEqual({
      mobile_addon: '1199',
    });
  });

  test('parseSignupAddonPricesFromRequestBody accepts addonPrices object', () => {
    expect(
      parseSignupAddonPricesFromRequestBody({
        addonPrices: { landline_addon: 999, mobile_addon: '1199' },
      }),
    ).toEqual({ landline_addon: 999, mobile_addon: 1199 });
  });

  test('resolveSignupAddonTierForCheckout never trusts invalid client prices', () => {
    const entry = resolveSignupAddonTierForCheckout(MOBILE_CATALOG, undefined);
    expect(entry.pricePence).toBe(1099);
    expect(entry.matchedRequestedPrice).toBe(false);

    const tampered = resolveSignupAddonTierForCheckout(MOBILE_CATALOG, 1150);
    expect(tampered.pricePence).toBe(1099);
    expect(tampered.matchedRequestedPrice).toBe(false);

    const valid = resolveSignupAddonTierForCheckout(MOBILE_CATALOG, 1299);
    expect(valid.pricePence).toBe(1299);
    expect(valid.matchedRequestedPrice).toBe(true);
  });
});