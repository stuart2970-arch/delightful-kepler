export type SlidingCatalogShape = {
  monthly_price_pence?: number | null;
  max_price_pence?: number | null;
  price_step_pence?: number | null;
  included_voice_minutes?: number | null;
  max_voice_minutes?: number | null;
  included_sms?: number | null;
  max_sms?: number | null;
};

export type SlidingTierOption = {
  stepIndex: number;
  pricePence: number;
  voiceMinutes: number;
  sms: number;
};

export function slidingCatalogReady(item?: SlidingCatalogShape | null): boolean {
  if (!item || item.monthly_price_pence == null) return false;
  const max = item.max_price_pence ?? item.monthly_price_pence;
  return max >= item.monthly_price_pence;
}

export function maxSlidingSteps(item: SlidingCatalogShape): number {
  const minPrice = item.monthly_price_pence ?? 0;
  const maxPrice = item.max_price_pence ?? minPrice;
  const stepPence = item.price_step_pence || 100;
  return Math.max(1, Math.round((maxPrice - minPrice) / stepPence));
}

export function tierAtStep(item: SlidingCatalogShape, stepIndex: number): SlidingTierOption {
  const minPrice = item.monthly_price_pence ?? 0;
  const maxPrice = item.max_price_pence ?? minPrice;
  const stepPence = item.price_step_pence || 100;
  const maxSteps = maxSlidingSteps(item);
  const safeStep = Math.min(Math.max(0, stepIndex), maxSteps);
  const pricePence = minPrice + safeStep * stepPence;

  const minVoice = item.included_voice_minutes ?? 0;
  const maxVoice = item.max_voice_minutes ?? minVoice;
  const minSms = item.included_sms ?? 0;
  const maxSms = item.max_sms ?? minSms;

  const voiceMinutes =
    maxSteps > 0 && maxVoice > minVoice
      ? Math.round(minVoice + safeStep * ((maxVoice - minVoice) / maxSteps))
      : minVoice;
  const sms =
    maxSteps > 0 && maxSms > minSms
      ? Math.round(minSms + safeStep * ((maxSms - minSms) / maxSteps))
      : minSms;

  return { stepIndex: safeStep, pricePence, voiceMinutes, sms };
}

export function listSlidingTiers(item: SlidingCatalogShape): SlidingTierOption[] {
  const maxSteps = maxSlidingSteps(item);
  const tiers: SlidingTierOption[] = [];
  for (let step = 0; step <= maxSteps; step += 1) {
    tiers.push(tierAtStep(item, step));
  }
  return tiers;
}

export type ResolvedSlidingCheckout =
  | {
      ok: true;
      pricePence: number;
      voiceMinutes: number;
      sms: number;
      stepIndex: number;
    }
  | { ok: false; error: string };

export function resolveSlidingCheckoutFromCatalog(
  addon: SlidingCatalogShape,
  customPricePence: unknown,
): ResolvedSlidingCheckout {
  if (!slidingCatalogReady(addon)) {
    return { ok: false, error: 'Add-on pricing is not available' };
  }
  const priceNum = Number(customPricePence);
  const minPrice = addon.monthly_price_pence ?? 0;
  const maxPrice = addon.max_price_pence ?? minPrice;
  const stepPence = addon.price_step_pence || 100;

  if (!Number.isFinite(priceNum) || priceNum < minPrice || priceNum > maxPrice) {
    return { ok: false, error: 'Invalid custom price: out of allowed range' };
  }
  if ((priceNum - minPrice) % stepPence !== 0) {
    return { ok: false, error: 'Invalid custom price: must be a multiple of step increments' };
  }

  const stepIndex = Math.round((Math.round(priceNum) - minPrice) / stepPence);
  const tier = tierAtStep(addon, stepIndex);
  if (tier.pricePence !== Math.round(priceNum)) {
    return { ok: false, error: 'Invalid custom price: does not match a catalogue tier' };
  }

  return {
    ok: true,
    pricePence: tier.pricePence,
    voiceMinutes: tier.voiceMinutes,
    sms: tier.sms,
    stepIndex: tier.stepIndex,
  };
}