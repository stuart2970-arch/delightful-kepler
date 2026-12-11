import React, { useState, useEffect } from 'react';
import { dashboardReturnUrl, openBillingCheckoutFromApi } from '@/lib/navigation/billing-checkout';
import {
  listSlidingTiers,
  slidingCatalogReady,
  tierAtStep,
} from '@/lib/billing/sliding-addon-tiers';
import SlidingAddonTierPicker from '@/components/SlidingAddonTierPicker';

export type AddOnCategory = 'landline' | 'mobile' | 'whatsapp' | 'voice_pack' | 'sms_pack' | 'data_pack' | 'google_calendar' | 'microsoft_calendar' | 'remove_branding';

interface AddOnUpsellModalProps {
  isOpen: boolean;
  onClose: () => void;
  category: AddOnCategory;
  tenantId: string;
}

interface AddOn {
  id: string;
  name: string;
  description: string;
  monthly_price_pence: number;
  max_price_pence?: number | null;
  included_voice_minutes: number;
  max_voice_minutes?: number | null;
  included_sms: number;
  max_sms?: number | null;
  included_messages: number;
  included_data_chunks: number;
  category: string;
  is_sliding?: boolean;
  price_step_pence?: number | null;
}

export default function AddOnUpsellModal({ isOpen, onClose, category, tenantId }: AddOnUpsellModalProps) {
  const [addOns, setAddOns] = useState<AddOn[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubscribing, setIsSubscribing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkoutFallbackUrl, setCheckoutFallbackUrl] = useState<string | null>(null);

  // Slider States:
  // 1. Landline
  const [landlineStep, setLandlineStep] = useState<number>(0);

  // 2. Mobile
  const [mobileStep, setMobileStep] = useState<number>(0);

  // 3. Voice Pack
  const [voiceStep, setVoiceStep] = useState<number>(0);
  const [voiceAutoTopup, setVoiceAutoTopup] = useState<boolean>(false);
  const [voiceAutoTopupThreshold, setVoiceAutoTopupThreshold] = useState<number>(10);
  const [voiceAutoTopupCapPacks, setVoiceAutoTopupCapPacks] = useState<number>(1);

  // 4. SMS Pack
  const [smsStep, setSmsStep] = useState<number>(0);
  const [smsAutoTopup, setSmsAutoTopup] = useState<boolean>(false);
  const [smsAutoTopupThreshold, setSmsAutoTopupThreshold] = useState<number>(20);
  const [smsAutoTopupCapPacks, setSmsAutoTopupCapPacks] = useState<number>(1);

  useEffect(() => {
    if (!isOpen) return;

    let isMounted = true;
    const fetchAddOns = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const response = await fetch(`/api/billing/addons?category=${category}`);
        if (!response.ok) throw new Error('Failed to fetch add-ons');
        const data = await response.json();
        if (isMounted) {
          setAddOns(Array.isArray(data) ? data : data.addons || []);
        }
      } catch (err: any) {
        console.error('Error fetching add-ons:', err);
        if (isMounted) setError('Unable to load add-ons. Please try again later.');
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    };

    fetchAddOns();

    return () => {
      isMounted = false;
    };
  }, [isOpen, category]);

  useEffect(() => {
    if (!isOpen) return;
    setLandlineStep(0);
    setMobileStep(0);
    setVoiceStep(0);
    setSmsStep(0);
  }, [isOpen, category, addOns.length]);

  const formatGbp = (pence: number) => `£${(pence / 100).toFixed(2)}`;

  const handleSubscribe = async (
    addonCatalogId: string,
    customPricePence?: number,
    customVoiceMinutes?: number,
    customSms?: number,
    autoTopup?: boolean,
    autoTopupThreshold?: number,
    autoTopupMonthlyCapPence?: number,
  ) => {
    setIsSubscribing(addonCatalogId);
    setError(null);
    setCheckoutFallbackUrl(null);
    try {
      let targetTab = 'telephony';
      if (category === 'google_calendar' || addonCatalogId === 'google_calendar_addon' || category === 'microsoft_calendar' || addonCatalogId === 'microsoft_calendar_addon') {
        targetTab = 'scheduling';
      } else if (category === 'data_pack' || addonCatalogId === 'data_pack_500') {
        targetTab = 'crawler';
      } else if (category === 'remove_branding' || addonCatalogId === 'remove_styleflo_branding') {
        targetTab = 'billing';
      }

      const returnUrl = dashboardReturnUrl(`/dashboard?tab=${targetTab}&addon=${addonCatalogId}`);

      const result = await openBillingCheckoutFromApi({
        addonCatalogId,
        customPricePence,
        customVoiceMinutes,
        customSms,
        autoTopup,
        autoTopupThreshold,
        autoTopupMonthlyCapPence,
        returnUrl,
      });

      if (!result.ok) {
        if (result.checkoutUrl) setCheckoutFallbackUrl(result.checkoutUrl);
        throw new Error(result.error);
      }
      setIsSubscribing(null);
    } catch (err: any) {
      console.error('Error initiating checkout:', err);
      setError(err.message || 'Checkout failed. Please try again.');
      setIsSubscribing(null);
    }
  };

  // Extract catalog items
  const activeAddOns = addOns.filter((a: any) => a.is_active !== false);
  const landlineItem = activeAddOns.find((a) => a.id === 'landline_addon') || activeAddOns.find((a) => a.category === 'landline');
  const mobileItem = activeAddOns.find((a) => a.id === 'mobile_addon') || activeAddOns.find((a) => a.category === 'mobile');
  const voiceItem = activeAddOns.find((a) => a.id === 'voice_pack_20') || activeAddOns.find((a) => a.category === 'voice_pack');
  const smsItem = activeAddOns.find((a) => a.id === 'sms_pack_100') || activeAddOns.find((a) => a.category === 'sms_pack');

  const isLandlineAvailable = Boolean(landlineItem?.is_sliding && slidingCatalogReady(landlineItem));
  const landlineTiers = isLandlineAvailable && landlineItem ? listSlidingTiers(landlineItem) : [];
  const landlineMaxSteps = Math.max(0, landlineTiers.length - 1);
  const safeLandlineStep = Math.min(landlineStep, landlineMaxSteps);
  const landlineSelection = landlineItem ? tierAtStep(landlineItem, safeLandlineStep) : null;

  const isMobileAvailable = Boolean(mobileItem?.is_sliding && slidingCatalogReady(mobileItem));
  const mobileTiers = isMobileAvailable && mobileItem ? listSlidingTiers(mobileItem) : [];
  const mobileMaxSteps = Math.max(0, mobileTiers.length - 1);
  const safeMobileStep = Math.min(mobileStep, mobileMaxSteps);
  const mobileSelection = mobileItem ? tierAtStep(mobileItem, safeMobileStep) : null;

  const isVoiceAvailable = Boolean(voiceItem?.is_sliding && slidingCatalogReady(voiceItem));
  const voiceTiers = isVoiceAvailable && voiceItem ? listSlidingTiers(voiceItem) : [];
  const voiceMaxSteps = Math.max(0, voiceTiers.length - 1);
  const safeVoiceStep = Math.min(voiceStep, voiceMaxSteps);
  const voiceSelection = voiceItem ? tierAtStep(voiceItem, safeVoiceStep) : null;

  const isSmsAvailable = Boolean(smsItem?.is_sliding && slidingCatalogReady(smsItem));
  const smsTiers = isSmsAvailable && smsItem ? listSlidingTiers(smsItem) : [];
  const smsMaxSteps = Math.max(0, smsTiers.length - 1);
  const safeSmsStep = Math.min(smsStep, smsMaxSteps);
  const smsSelection = smsItem ? tierAtStep(smsItem, safeSmsStep) : null;

  const getCategoryTitle = () => {
    switch (category) {
      case 'landline': return 'Add a Landline Number';
      case 'mobile': return 'Add a Mobile Number';
      case 'whatsapp': return 'WhatsApp Integration (Unavailable)';
      case 'voice_pack': return voiceItem?.name || 'Voice Minutes Pack';
      case 'sms_pack': return smsItem?.name || 'SMS Pack';
      case 'data_pack': return 'Knowledge Base Capacity';
      case 'google_calendar': return 'Google Calendar Integration Bolt-on';
      case 'microsoft_calendar': return 'Microsoft Outlook Calendar Integration Bolt-on';
      case 'remove_branding': return 'Remove StyleFlo branding';
      default: return 'Upgrade Feature';
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
      <div
        className="bg-[var(--awb-color1)] border border-[var(--awb-color3)] rounded-2xl p-6 max-w-2xl w-full shadow-2xl relative flex flex-col max-h-[90vh]"
        data-testid="addon-upsell-modal"
        data-category={category}
        role="dialog"
        aria-modal="true"
        aria-label={getCategoryTitle()}
      >
        
        {/* Header */}
        <div className="flex justify-between items-center mb-5 shrink-0 border-b border-[var(--awb-color3)] pb-4">
          <div>
            <h3 className="text-xl font-extrabold text-[#260475]">{getCategoryTitle()}</h3>
            <p className="text-xs text-[#434549] mt-0.5">Customise your plan with flexible modular bolt-ons.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-[#434549] hover:text-[#212326] p-1.5 rounded-lg hover:bg-[var(--awb-color3)] transition-colors"
            disabled={isSubscribing !== null}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path>
            </svg>
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto custom-scrollbar pr-1">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center py-12">
              <div className="w-8 h-8 border-4 border-[#198fd9] border-t-transparent rounded-full animate-spin mb-4"></div>
              <p className="text-[#434549] text-sm font-medium">Loading available options...</p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center py-8 text-center bg-rose-50 border border-rose-200 rounded-xl p-4 my-2">
              <p className="text-rose-700 text-sm font-semibold mb-1">⚠️ {error}</p>
              {checkoutFallbackUrl ? (
                <a
                  href={checkoutFallbackUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm font-semibold text-[#198fd9] hover:underline mb-3"
                >
                  Continue to secure checkout
                </a>
              ) : (
                <p className="text-rose-600 text-xs mb-3">Please try again or contact support if the issue persists.</p>
              )}
              <button onClick={() => { setError(null); setCheckoutFallbackUrl(null); }} className="text-xs text-[#198fd9] hover:underline font-semibold">Dismiss</button>
            </div>
          ) : null}

          {!isLoading && (
            <div className="space-y-4">

              {/* ========================================================= */}
              {/* 1. LANDLINE SLIDING SCALE                                */}
              {/* ========================================================= */}
              {category === 'landline' && (
                <div className="bg-[var(--awb-color1)] border border-[var(--awb-color3)] rounded-xl p-5 hover:border-[#198fd9] transition-all shadow-sm">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-[#260475] font-extrabold text-lg">Local Landline Number</h4>
                        <span className="bg-indigo-50 text-[#260475] border border-indigo-200 text-[11px] font-bold px-2 py-0.5 rounded-full">
                          Modular Bolt-on
                        </span>
                      </div>
                      <p className="text-[#434549] text-xs mt-1">
                        Includes dedicated local UK phone number + shared voice minute pool.
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-2xl font-black text-[#212326]">
                        {landlineSelection ? (
                          <>
                            {formatGbp(landlineSelection.pricePence)}
                            <span className="text-sm font-normal text-[#434549]"> /m</span>
                          </>
                        ) : (
                          <span className="text-sm font-bold text-slate-500">Price unavailable</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <SlidingAddonTierPicker
                    groupName="landline-tier"
                    label="Choose shared minutes allowance (catalogue tiers)"
                    tiers={landlineTiers}
                    selectedStep={safeLandlineStep}
                    onSelectStep={setLandlineStep}
                    disabled={!isLandlineAvailable}
                    formatPrice={(pence) => `${formatGbp(pence)}/mo`}
                    formatAllowance={(tier) => `${tier.voiceMinutes} voice mins per month`}
                  />

                  {/* Feature Badges & Subscribe */}
                  <div className="mt-4 pt-3 border-t border-[var(--awb-color3)] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                    <div className="flex flex-wrap gap-1.5">
                      <span className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-semibold px-2 py-1 rounded">
                        ✓ Dedicated UK Area Code
                      </span>
                      <span className="bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold px-2 py-1 rounded">
                        🎙️ {landlineSelection?.voiceMinutes ?? 0} shared mins
                      </span>
                    </div>

                    <button
                      onClick={() => handleSubscribe(
                        landlineItem?.id || 'landline_addon',
                        landlineSelection?.pricePence,
                        landlineSelection?.voiceMinutes,
                      )}
                      disabled={!isLandlineAvailable || isSubscribing !== null}
                      className="w-full sm:w-auto bg-[#198fd9] hover:bg-[#157ab9] disabled:bg-gray-400 text-white text-xs font-bold py-2.5 px-6 rounded-lg shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {isSubscribing === (landlineItem?.id || 'landline_addon') ? (
                        <>
                          <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                          Connecting to Stripe...
                        </>
                      ) : !isLandlineAvailable ? (
                        'Price unavailable'
                      ) : (
                        `Subscribe at ${formatGbp(landlineSelection?.pricePence ?? 0)}/mo`
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* ========================================================= */}
              {/* 2. MOBILE SLIDING SCALE                                  */}
              {/* ========================================================= */}
              {category === 'mobile' && (
                <div className="bg-[var(--awb-color1)] border border-[var(--awb-color3)] rounded-xl p-5 hover:border-[#198fd9] transition-all shadow-sm">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-[#260475] font-extrabold text-lg">Mobile Phone Number</h4>
                        <span className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold px-2 py-0.5 rounded-full">
                          WhatsApp + SMS
                        </span>
                      </div>
                      <p className="text-[#434549] text-xs mt-1">
                        Includes dedicated UK mobile number (07) for WhatsApp and SMS messages.
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-2xl font-black text-[#212326]">
                        {mobileSelection ? (
                          <>
                            {formatGbp(mobileSelection.pricePence)}
                            <span className="text-sm font-normal text-[#434549]"> /m</span>
                          </>
                        ) : (
                          <span className="text-sm font-bold text-slate-500">Price unavailable</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <SlidingAddonTierPicker
                    groupName="mobile-tier"
                    label="Choose monthly SMS allowance (catalogue tiers)"
                    tiers={mobileTiers}
                    selectedStep={safeMobileStep}
                    onSelectStep={setMobileStep}
                    disabled={!isMobileAvailable}
                    formatPrice={(pence) => `${formatGbp(pence)}/mo`}
                    formatAllowance={(tier) => `${tier.sms} texts per month`}
                  />

                  {/* Feature Badges & Subscribe */}
                  <div className="mt-4 pt-3 border-t border-[var(--awb-color3)] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                    <div className="flex flex-wrap gap-1.5">
                      <span className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-semibold px-2 py-1 rounded">
                        📱 Dedicated 07 Mobile Number
                      </span>
                      <span className="bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold px-2 py-1 rounded">
                        ✉️ {mobileSelection?.sms ?? 0} SMS
                      </span>
                    </div>

                    <button
                      onClick={() => handleSubscribe(
                        mobileItem?.id || 'mobile_addon',
                        mobileSelection?.pricePence,
                        0,
                        mobileSelection?.sms,
                      )}
                      disabled={!isMobileAvailable || isSubscribing !== null}
                      className="w-full sm:w-auto bg-[#198fd9] hover:bg-[#157ab9] disabled:bg-gray-400 text-white text-xs font-bold py-2.5 px-6 rounded-lg shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {isSubscribing === (mobileItem?.id || 'mobile_addon') ? (
                        <>
                          <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                          Connecting to Stripe...
                        </>
                      ) : !isMobileAvailable ? (
                        'Price unavailable'
                      ) : (
                        `Subscribe at ${formatGbp(mobileSelection?.pricePence ?? 0)}/mo`
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* ========================================================= */}
              {/* 3. VOICE PACKS SLIDING SCALE                             */}
              {/* ========================================================= */}
              {category === 'voice_pack' && (
                <div className="bg-[var(--awb-color1)] border border-[var(--awb-color3)] rounded-xl p-5 hover:border-[#198fd9] transition-all shadow-sm">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-[#260475] font-extrabold text-lg">Voice Minutes Pack</h4>
                        <span className="bg-purple-50 text-purple-700 border border-purple-200 text-[11px] font-bold px-2 py-0.5 rounded-full">
                          ⏱️ 3-Month Validity
                        </span>
                      </div>
                      <p className="text-[#434549] text-xs mt-1">
                        One-off payment. Purchased voice minutes remain active for 3 months from the date of purchase.
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-2xl font-black text-[#212326]">
                        {voiceSelection ? formatGbp(voiceSelection.pricePence) : <span className="text-sm font-bold text-slate-500">Price unavailable</span>}
                      </div>
                    </div>
                  </div>

                  <SlidingAddonTierPicker
                    groupName="voice-pack-tier"
                    label="Select voice minutes pack (catalogue tiers)"
                    tiers={voiceTiers}
                    selectedStep={safeVoiceStep}
                    onSelectStep={setVoiceStep}
                    disabled={!isVoiceAvailable}
                    formatPrice={(pence) => formatGbp(pence)}
                    formatAllowance={(tier) => `${tier.voiceMinutes} voice minutes (3-month validity)`}
                  />

                  {/* Auto Top-up Option */}
                  <div data-testid="voice-auto-topup" className="mt-4 bg-indigo-50/70 border border-indigo-100 rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <span className="text-lg">⚡</span>
                        <div>
                          <span className="text-xs font-bold text-[#260475]">Auto Top-up when balance is low</span>
                          <p className="text-[11px] text-[#434549]">Never run out of voice minutes during live customer calls.</p>
                        </div>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer shrink-0">
                        <input
                          type="checkbox"
                          checked={voiceAutoTopup}
                          onChange={(e) => setVoiceAutoTopup(e.target.checked)}
                          className="sr-only peer"
                        />
                        <div className="w-9 h-5 bg-gray-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#198fd9]"></div>
                      </label>
                    </div>

                    {voiceAutoTopup && (
                      <div className="pt-2.5 border-t border-indigo-100 flex flex-col gap-3 text-xs">
                        <label className="flex items-center justify-between gap-3 text-[#434549]">
                          Top up when minutes left fall below
                          <select
                            aria-label="Top up when minutes remaining fall below"
                            value={voiceAutoTopupThreshold}
                            onChange={(e) => setVoiceAutoTopupThreshold(Number(e.target.value))}
                            className="bg-white border border-indigo-200 rounded-lg px-2.5 py-1 text-xs font-bold text-[#260475] focus:outline-none focus:border-[#198fd9]"
                          >
                            <option value={5}>5 minutes</option>
                            <option value={10}>10 minutes</option>
                            <option value={15}>15 minutes</option>
                            <option value={20}>20 minutes</option>
                            <option value={30}>30 minutes</option>
                          </select>
                        </label>
                        <label className="flex items-center justify-between gap-3 text-[#434549]">
                          Monthly spending cap
                          <select
                            aria-label="Monthly spending cap"
                            value={voiceAutoTopupCapPacks}
                            onChange={(event) => setVoiceAutoTopupCapPacks(Number(event.target.value))}
                            className="bg-white border border-indigo-200 rounded-lg px-2.5 py-1 text-xs font-bold text-[#260475]"
                          >
                            {[1, 2, 3].map((packs) => (
                              <option key={packs} value={packs}>
                                {packs} {packs === 1 ? 'pack' : 'packs'} ({formatGbp((voiceSelection?.pricePence ?? 0) * packs)})
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Feature Badges & Subscribe */}
                  <div className="mt-4 pt-3 border-t border-[var(--awb-color3)] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                    <div className="flex flex-wrap gap-1.5">
                      <span className="bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold px-2 py-1 rounded">
                        🎙️ {voiceSelection?.voiceMinutes ?? 0} voice mins
                      </span>
                      <span className="bg-purple-50 text-purple-700 border border-purple-200 text-xs font-semibold px-2 py-1 rounded">
                        ⏱️ Valid for 3 Months
                      </span>
                    </div>

                    <button
                      onClick={() => handleSubscribe(
                        voiceItem?.id || 'voice_pack_20',
                        voiceSelection?.pricePence,
                        voiceSelection?.voiceMinutes,
                        0,
                        voiceAutoTopup,
                        voiceAutoTopupThreshold,
                        voiceAutoTopup ? (voiceSelection?.pricePence ?? 0) * voiceAutoTopupCapPacks : undefined,
                      )}
                      disabled={!isVoiceAvailable || isSubscribing !== null}
                      className="w-full sm:w-auto bg-[#198fd9] hover:bg-[#157ab9] disabled:bg-gray-400 text-white text-xs font-bold py-2.5 px-6 rounded-lg shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {isSubscribing === (voiceItem?.id || 'voice_pack_20') ? (
                        <>
                          <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                          Connecting to Stripe...
                        </>
                      ) : !isVoiceAvailable ? (
                        'Price unavailable'
                      ) : (
                        `Purchase ${voiceSelection?.voiceMinutes ?? 0} Voice Minutes for ${formatGbp(voiceSelection?.pricePence ?? 0)}`
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* ========================================================= */}
              {/* 4. SMS PACKS SLIDING SCALE                               */}
              {/* ========================================================= */}
              {category === 'sms_pack' && (
                <div data-testid="sms-pack-purchase" className="bg-[var(--awb-color1)] border border-[var(--awb-color3)] rounded-xl p-5 hover:border-[#198fd9] transition-all shadow-sm">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-[#260475] font-extrabold text-lg">SMS Credit Pack</h4>
                        <span className="bg-purple-50 text-purple-700 border border-purple-200 text-[11px] font-bold px-2 py-0.5 rounded-full">
                          ⏱️ 3-Month Validity
                        </span>
                      </div>
                      <p className="text-[#434549] text-xs mt-1">
                        One-off payment. Purchased SMS credits remain active for 3 months from the date of purchase.
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-2xl font-black text-[#212326]">
                        {smsSelection ? formatGbp(smsSelection.pricePence) : <span className="text-sm font-bold text-slate-500">Price unavailable</span>}
                      </div>
                    </div>
                  </div>

                  <SlidingAddonTierPicker
                    groupName="sms-pack-tier"
                    label="Select SMS pack (catalogue tiers)"
                    tiers={smsTiers}
                    selectedStep={safeSmsStep}
                    onSelectStep={setSmsStep}
                    disabled={!isSmsAvailable}
                    formatPrice={(pence) => formatGbp(pence)}
                    formatAllowance={(tier) => `${tier.sms} texts (3-month validity)`}
                  />

                  <div data-testid="sms-auto-topup" className="mt-4 bg-indigo-50/70 border border-indigo-100 rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <span className="text-xs font-bold text-[#260475]">Auto top-up when texts are low</span>
                        <p className="text-[11px] text-[#434549]">Buy this one-off text pack again when texts run low. Each buy is a single payment and lasts 3 months.</p>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer shrink-0">
                        <input
                          type="checkbox"
                          checked={smsAutoTopup}
                          onChange={(event) => setSmsAutoTopup(event.target.checked)}
                          aria-label="Turn on SMS auto top-up"
                          className="sr-only peer"
                        />
                        <div className="w-9 h-5 bg-gray-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#198fd9]"></div>
                      </label>
                    </div>
                    {smsAutoTopup && (
                      <div className="pt-2.5 border-t border-indigo-100 flex flex-col gap-3 text-xs">
                        <label className="flex items-center justify-between gap-3 text-[#434549]">
                          Buy when texts left fall below
                          <select
                            aria-label="Top up when texts remaining fall below"
                            value={smsAutoTopupThreshold}
                            onChange={(event) => setSmsAutoTopupThreshold(Number(event.target.value))}
                            className="bg-white border border-indigo-200 rounded-lg px-2.5 py-1 text-xs font-bold text-[#260475]"
                          >
                            <option value={10}>10 texts</option>
                            <option value={20}>20 texts</option>
                            <option value={50}>50 texts</option>
                            <option value={100}>100 texts</option>
                          </select>
                        </label>
                        <label className="flex items-center justify-between gap-3 text-[#434549]">
                          Monthly spending cap
                          <select
                            aria-label="Monthly spending cap"
                            value={smsAutoTopupCapPacks}
                            onChange={(event) => setSmsAutoTopupCapPacks(Number(event.target.value))}
                            className="bg-white border border-indigo-200 rounded-lg px-2.5 py-1 text-xs font-bold text-[#260475]"
                          >
                            {[1, 2, 3].map((packs) => (
                              <option key={packs} value={packs}>
                                {packs} {packs === 1 ? 'pack' : 'packs'} ({formatGbp((smsSelection?.pricePence ?? 0) * packs)})
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Feature Badges & Purchase Button */}
                  <div className="mt-4 pt-3 border-t border-[var(--awb-color3)] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                    <div className="flex flex-wrap gap-1.5">
                      <span className="bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold px-2 py-1 rounded">
                        ✉️ {smsSelection?.sms ?? 0} SMS
                      </span>
                      <span className="bg-purple-50 text-purple-700 border border-purple-200 text-xs font-semibold px-2 py-1 rounded">
                        ⏱️ Valid for 3 Months
                      </span>
                    </div>

                    <button
                      onClick={() => handleSubscribe(
                        smsItem?.id || 'sms_pack_100',
                        smsSelection?.pricePence,
                        0,
                        smsSelection?.sms,
                        smsAutoTopup,
                        smsAutoTopupThreshold,
                        smsAutoTopup ? (smsSelection?.pricePence ?? 0) * smsAutoTopupCapPacks : undefined,
                      )}
                      disabled={!isSmsAvailable || isSubscribing !== null}
                      className="w-full sm:w-auto bg-[#198fd9] hover:bg-[#157ab9] disabled:bg-gray-400 text-white text-xs font-bold py-2.5 px-6 rounded-lg shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {isSubscribing === (smsItem?.id || 'sms_pack_100') ? (
                        <>
                          <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                          Connecting to Stripe...
                        </>
                      ) : !isSmsAvailable ? (
                        'Price unavailable'
                      ) : (
                        `Purchase ${smsSelection?.sms ?? 0} messages for ${formatGbp(smsSelection?.pricePence ?? 0)}`
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* ========================================================= */}
              {/* 5. OTHER CATEGORIES (WHATSAPP, DATA PACK, ETC.)           */}
              {/* ========================================================= */}
              {category !== 'landline' && category !== 'mobile' && category !== 'voice_pack' && category !== 'sms_pack' && (
                <div className="grid grid-cols-1 gap-4">
                  {category === 'whatsapp' && (
                    <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl text-xs font-semibold flex items-center gap-2">
                      <span>⚠️</span>
                      <span>WhatsApp, Instagram, and Messenger integrations are currently unavailable.</span>
                    </div>
                  )}
                  {addOns
                    .filter((addon) => addon.id !== 'whatsapp_primary')
                    .map((addon) => {
                      const isWhatsapp = addon.category === 'whatsapp' || addon.id.includes('whatsapp');
                      return (
                        <div 
                          key={addon.id} 
                          className={`bg-[var(--awb-color1)] border border-[var(--awb-color3)] rounded-xl p-5 transition-colors flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 shadow-sm ${
                            isWhatsapp 
                              ? 'opacity-40 filter grayscale pointer-events-none cursor-not-allowed select-none' 
                              : 'hover:border-[#198fd9]'
                          }`}
                        >
                          <div className="flex-1">
                            <div className="flex items-center gap-2">
                              <h4 className="text-[#260475] font-bold text-lg">{addon.name}</h4>
                              {isWhatsapp && (
                                <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-gray-200 text-gray-700">
                                  Unavailable
                                </span>
                              )}
                            </div>
                            <p className="text-[#434549] text-sm mt-1">{addon.description}</p>
                            {(addon.included_voice_minutes > 0 || addon.included_sms > 0 || addon.included_messages > 0 || addon.included_data_chunks > 0) && (
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {addon.included_voice_minutes > 0 && (
                                  <span className="inline-block bg-[var(--awb-color3)] text-[#212326] text-xs font-semibold px-2 py-1 rounded">🎙️ {addon.included_voice_minutes} voice mins</span>
                                )}
                                {addon.included_sms > 0 && (
                                  <span className="inline-block bg-[var(--awb-color3)] text-[#212326] text-xs font-semibold px-2 py-1 rounded">✉️ {addon.included_sms} SMS</span>
                                )}
                                {addon.included_messages > 0 && (
                                  <span className="inline-block bg-[var(--awb-color3)] text-[#212326] text-xs font-semibold px-2 py-1 rounded">💬 {addon.included_messages} messages</span>
                                )}
                                {addon.included_data_chunks > 0 && (
                                  <span className="inline-block bg-[var(--awb-color3)] text-[#212326] text-xs font-semibold px-2 py-1 rounded">📦 {addon.included_data_chunks} knowledge items</span>
                                )}
                              </div>
                            )}
                          </div>
                          <div className="flex flex-col items-end gap-3 w-full sm:w-auto">
                            <div className="text-xl font-extrabold text-[#212326]">
                              £{(addon.monthly_price_pence / 100).toFixed(2)}
                              <span className="text-sm font-normal text-[#434549]"> /m</span>
                            </div>
                            <button
                              onClick={() => {
                                if (isWhatsapp) return;
                                // Fixed-price bolt-ons must not send customPricePence — the checkout
                                // API rejects it unless the add-on is on a sliding scale.
                                if (!addon.is_sliding) {
                                  handleSubscribe(addon.id);
                                  return;
                                }
                                handleSubscribe(addon.id, addon.monthly_price_pence, addon.included_voice_minutes, addon.included_sms);
                              }}
                              disabled={isSubscribing !== null || isWhatsapp}
                              className={`w-full sm:w-auto text-white text-xs font-bold py-2.5 px-6 rounded-[4px] shadow-sm transition-colors flex items-center justify-center gap-2 ${
                                isWhatsapp 
                                  ? 'bg-gray-400 cursor-not-allowed' 
                                  : 'bg-[#198fd9] hover:bg-[#157ab9] disabled:bg-gray-400 cursor-pointer'
                              }`}
                            >
                              {isWhatsapp ? (
                                'Unavailable'
                              ) : isSubscribing === addon.id ? (
                                <>
                                  <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                                  Processing...
                                </>
                              ) : (
                                'Subscribe'
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}

            </div>
          )}
        </div>
      </div>
    </div>
  );
}
