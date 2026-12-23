'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { createBrowserClient } from '@supabase/ssr';
import ServiceEditor from './ServiceEditor';
import ChatbotManagerView from './dashboard-views/ChatbotManagerView';
import KnowledgeBaseView from './dashboard-views/KnowledgeBaseView';
import InboxView from './dashboard-views/InboxView';
import SchedulingView from './dashboard-views/SchedulingView';
import IntegrationsView from './dashboard-views/IntegrationsView';
import TelephonyView from './dashboard-views/TelephonyView';
import SuperAdminVoiceManagerView from './dashboard-views/SuperAdminVoiceManagerView';
import PlatformSettingsView from './dashboard-views/PlatformSettingsView';
import MyProfileView from './dashboard-views/MyProfileView';
import OpenClawMonitorView from './dashboard-views/OpenClawMonitorView';
import WhatsAppMetaView from './dashboard-views/WhatsAppMetaView';
import RetentionPeriodCard from './dashboard-views/RetentionPeriodCard';
import SetPasswordBanner from './SetPasswordBanner';
import CapacityThresholdBanner from './CapacityThresholdBanner';
import SmsRemindersDashboardCard from './dashboard-views/SmsRemindersDashboardCard';
import AddOnUpsellModal, { AddOnCategory } from './AddOnUpsellModal';
import { useDashboardStore, type ActiveTab } from '../lib/store';
import { formatAllowanceRange } from '@/lib/addon-text';
import { knowledgeItemsTotal, resolveCalendarAddonFlags, resolveCheckoutSuccessBanner } from '@/lib/billing/bolt-on';
import { META_MESSAGING_COMING_SOON_LABEL } from '@/lib/channels/meta-messaging-status';
import { formatBoltOnCancelLabel } from '@/lib/billing/account-ownership';
import { publicAppPath } from '@/lib/env/public-app-url';
import { dashboardFetch } from '@/lib/auth/dashboard-auth-headers';
import {
  dashboardReturnUrl,
  openBillingCheckoutFromApi,
} from '@/lib/navigation/billing-checkout';
import { isEmbeddedInStyleflo, isFramed } from '@/lib/env/embed-context';
import { useEmbeddedLayout } from '@/lib/embed/use-embedded-layout';
import {
  dispatchEmbedMobileDrawerState,
  getEmbedVisibleHeightCap,
} from '@/lib/embed/embed-visible-viewport';
import { postIframeResizeToParent, requestIframeResize } from '@/lib/embed/iframe-resize';
import EmailDeliveryToggles from './dashboard/EmailDeliveryToggles';
import BusinessCategoryPicker from './BusinessCategoryPicker';
import {
  dashboardMobileDrawerDomId,
  useMobileDrawerScrollLock,
} from '@/lib/ui/use-mobile-drawer-scroll-lock';
import { useEmbedVisualViewportBox } from '@/lib/ui/use-embed-visual-viewport-box';

const BILLING_CATEGORIES: AddOnCategory[] = [
  'landline', 'mobile', 'whatsapp', 'voice_pack', 'sms_pack', 'data_pack', 'google_calendar', 'microsoft_calendar', 'remove_branding',
];

function asBillingCategory(category: string): AddOnCategory | null {
  return BILLING_CATEGORIES.includes(category as AddOnCategory) ? (category as AddOnCategory) : null;
}

function resolveDashboardTab(tab?: string | null): ActiveTab | null {
  if (!tab) return null;
  if (tab === 'knowledge') return 'crawler';
  return tab as ActiveTab;
}

function billingProductEmoji(category: string): string {
  switch (category) {
    case 'landline': return '📞';
    case 'mobile': return '📱';
    case 'whatsapp': return '💬';
    case 'google_calendar': return '📅';
    case 'microsoft_calendar': return '📆';
    case 'voice_pack': return '🎙️';
    case 'sms_pack': return '✉️';
    case 'data_pack': return '📦';
    case 'remove_branding': return '✨';
    default: return '📦';
  }
}

function billingProductAction(category: string): string {
  switch (category) {
    case 'landline': return 'Get Landline Bolt-on';
    case 'mobile': return 'Get Mobile Bolt-on';
    case 'google_calendar': return 'Get Google Calendar Bolt-on';
    case 'microsoft_calendar': return 'Get Microsoft Calendar Bolt-on';
    case 'voice_pack': return 'Purchase Voice Minutes';
    case 'sms_pack': return 'Purchase SMS Credits';
    case 'data_pack': return 'Add Knowledge Capacity';
    case 'remove_branding': return 'Remove StyleFlo branding';
    default: return 'Add bolt-on';
  }
}

interface Chatbot {
  id: string;
  name: string;
  primary_color: string;
  configuration_json: {
    welcome_message?: string;
    suggested_prompts?: string[];
    agent_name?: string;
    agent_role?: string;
    agent_avatar_url?: string;
    branding_html?: string;
    branding_url?: string;
    ordered_service_ids?: string[];
  };
  created_at: string;
}


export interface DailySchedule {
  unavailable: boolean;
  am: { start: string, end: string } | null;
  pm: { start: string, end: string } | null;
}

export type WeeklySchedule = {
  weekCommencingDate: string; // YYYY-MM-DD format (Monday's date)
  monday: DailySchedule;
  tuesday: DailySchedule;
  wednesday: DailySchedule;
  thursday: DailySchedule;
  friday: DailySchedule;
  saturday: DailySchedule;
  sunday: DailySchedule;
};


interface Metrics {
  chatbotsCount: number;
  chunksCount: number;
  sessionsCount: number;
  messagesCount: number;
}

interface DashboardClientProps {
  isDevMode: boolean;
  tenantId: string;
  tenantName: string;
  userEmail: string;
  userName: string;
  role?: 'owner' | 'admin' | 'member';
  initialChatbots: Chatbot[];
  initialConversations: import('../lib/store').Conversation[];
  initialMetrics: Metrics;
  isSuperAdmin: boolean;
  initialDomain?: string;
  initialServices?: Record<string, unknown>[];
  initialStaff?: Record<string, unknown>[];
  initialRwgConfig?: Record<string, unknown>;
  /** STYL-416. Server-read flag. Default off hides Reserve with Google. */
  rwgUiEnabled?: boolean;
  initialBookingMode?: string;
  initialBookingUrl?: string;
  initialGeneralOperatingHours?: Record<string, unknown>;
  initialOperatingHoursOverrides?: Record<string, unknown>[];
  initialHolidaySettings?: Record<string, unknown>;
  initialGlobalVoiceDisclaimer?: string;
  billingData?: any;
  superadminData?: any;
  initialFlexibleBreaks?: boolean;
  initialIs247?: boolean;
  initialOpenPublicHolidays?: boolean;
  initialMaxAdvanceWeeks?: number;
  
  isImpersonating?: boolean;
  initialGoogleConnected?: boolean;
  initialHasGoogleCalendarAddon?: boolean;
  initialHasMicrosoftCalendarAddon?: boolean;
  initialBusinessAddress?: string;
  initialPostcode?: string;
  initialGoogleConnectedEmail?: string | null;
  initialTwilioShadowNumber?: string | null;
  initialTwilioMobileNumber?: string | null;

  initialTradingAddressStreet?: string;
  initialTradingAddressCity?: string;
  initialTradingAddressPostcode?: string;
  initialTradingAddressPhone?: string;
  initialCompanyRegistrationNumber?: string;
  initialRegisteredAddressStreet?: string;
  initialRegisteredAddressCity?: string;
  initialRegisteredAddressPostcode?: string;
  initialIsRegisteredCompany?: boolean;
  initialRegisteredAddressSameAsTrading?: boolean;
  initialRwgAddressSameAsTrading?: boolean;
  initialBusinessCategoryId?: string;
  initialBusinessCategoryName?: string;
  initialAppointments?: Record<string, unknown>[];
  initialTab?: string;
}

export default function DashboardClient({
  isDevMode: serverDevMode,
  tenantId,
  tenantName,
  userEmail,
  userName,
  role = 'owner',
  initialChatbots,
  initialConversations,
  initialMetrics,
  isSuperAdmin,
  initialDomain,
  initialRwgConfig,
  rwgUiEnabled = false,
  initialBookingMode,
  initialBookingUrl,
  initialGeneralOperatingHours = {},
  initialFlexibleBreaks = true,
  initialIs247 = false,
  initialOpenPublicHolidays = false,
  initialMaxAdvanceWeeks = 12,
  initialOperatingHoursOverrides = [],
  initialHolidaySettings = {},
  initialGoogleConnected = false,
  initialGoogleConnectedEmail = null,
  initialHasGoogleCalendarAddon = false,
  initialHasMicrosoftCalendarAddon = false,
  initialGlobalVoiceDisclaimer,
  initialServices = [],
  initialStaff = [],
  initialAppointments = [],
  billingData,
  superadminData,
  isImpersonating,
  initialBusinessAddress,
  initialPostcode,
  initialTwilioShadowNumber,
  initialTwilioMobileNumber,

  initialTradingAddressStreet,
  initialTradingAddressCity,
  initialTradingAddressPostcode,
  initialTradingAddressPhone,
  initialCompanyRegistrationNumber,
  initialRegisteredAddressStreet,
  initialRegisteredAddressCity,
  initialRegisteredAddressPostcode,
  initialIsRegisteredCompany,
  initialRegisteredAddressSameAsTrading,
  initialRwgAddressSameAsTrading,
  initialBusinessCategoryId = '',
  initialBusinessCategoryName = '',
  initialTab,
}: DashboardClientProps) {
  const [businessCategoryId, setBusinessCategoryId] = useState(initialBusinessCategoryId);
  const [businessCategoryName, setBusinessCategoryName] = useState(initialBusinessCategoryName);
  const [categoryPromptDismissed, setCategoryPromptDismissed] = useState(true);
  const dashboardRootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dashboardRootRef.current?.setAttribute('data-hydrated', 'true');
  }, []);

  // Synchronize state with store whenever props or tenantId change
  useEffect(() => {
    useDashboardStore.setState({
      tenantId,
      tenantName,
      userEmail,
      userName,
      isSuperAdmin,
      role,
      ...(resolveDashboardTab(initialTab) ? { activeTab: resolveDashboardTab(initialTab)! } : {}),
      chatbots: initialChatbots || [],
      conversations: initialConversations || [],
      services: initialServices || [],
      staff: initialStaff || [],
      appointments: initialAppointments || [],
      metrics: initialMetrics,
      billingData,
      superadminData,
      domain: initialDomain || '',
      rwgUiEnabled: rwgUiEnabled === true,
      rwgConfig: initialRwgConfig || {},
      bookingMode: initialBookingMode || 'single_calendar',
      bookingUrl: initialBookingUrl || '',
      generalOperatingHours: initialGeneralOperatingHours || {},
      flexibleBreaks: initialFlexibleBreaks !== false,
      is247: initialIs247 || false,
      openPublicHolidays: initialOpenPublicHolidays || false,
      maxAdvanceWeeks: initialMaxAdvanceWeeks || 12,
      operatingHoursOverrides: initialOperatingHoursOverrides || [],
      holidaySettings: initialHolidaySettings || {},
      isGoogleConnected: initialGoogleConnected || false,
      googleConnectedEmail: initialGoogleConnectedEmail || null,
      ...resolveCalendarAddonFlags({
        initialHasGoogleCalendarAddon,
        initialHasMicrosoftCalendarAddon,
        channelFlags: (billingData as any)?.channelFlags,
        addons: (billingData as any)?.addons,
      }),
      businessAddress: initialBusinessAddress || '',
      postcode: initialPostcode || '',
      twilioShadowNumber: initialTwilioShadowNumber || null,
      twilioMobileNumber: initialTwilioMobileNumber || null,

      tradingAddressStreet: initialTradingAddressStreet || '',
      tradingAddressCity: initialTradingAddressCity || '',
      tradingAddressPostcode: initialTradingAddressPostcode || '',
      tradingAddressPhone: initialTradingAddressPhone || '',
      companyRegistrationNumber: initialCompanyRegistrationNumber || '',
      registeredAddressStreet: initialRegisteredAddressStreet || '',
      registeredAddressCity: initialRegisteredAddressCity || '',
      registeredAddressPostcode: initialRegisteredAddressPostcode || '',
      isRegisteredCompany: initialIsRegisteredCompany || false,
      registeredAddressSameAsTrading: initialRegisteredAddressSameAsTrading !== false,
      rwgAddressSameAsTrading: initialRwgAddressSameAsTrading !== false,
    });
    setBusinessCategoryId(initialBusinessCategoryId || '');
    setBusinessCategoryName(initialBusinessCategoryName || '');
  }, [
    tenantId,
    tenantName,
    userEmail,
    userName,
    isSuperAdmin,
    initialChatbots,
    initialConversations,
    initialServices,
    initialStaff,
    initialAppointments,
    initialMetrics,
    billingData,
    superadminData,
    initialDomain,
    rwgUiEnabled,
    initialRwgConfig,
    initialBookingMode,
    initialBookingUrl,
    initialGeneralOperatingHours,
    initialOperatingHoursOverrides,
    initialHolidaySettings,
    initialGoogleConnected,
    initialGoogleConnectedEmail,
    initialHasGoogleCalendarAddon,
    initialHasMicrosoftCalendarAddon,
    initialBusinessAddress,
    initialPostcode,
    initialTwilioShadowNumber,

    initialTradingAddressStreet,
    initialTradingAddressCity,
    initialTradingAddressPostcode,
    initialTradingAddressPhone,
    initialCompanyRegistrationNumber,
    initialRegisteredAddressStreet,
    initialRegisteredAddressCity,
    initialRegisteredAddressPostcode,
    initialIsRegisteredCompany,
    initialRegisteredAddressSameAsTrading,
    initialRwgAddressSameAsTrading,
    initialBusinessCategoryId,
    initialBusinessCategoryName,
  ]);

  useEffect(() => {
    if (!tenantId || businessCategoryId || (role === 'member' && !isSuperAdmin)) {
      setCategoryPromptDismissed(true);
      return;
    }
    const key = `styleflo.business-category-prompt.${tenantId}`;
    setCategoryPromptDismissed(window.localStorage.getItem(key) === 'dismissed');
  }, [tenantId, businessCategoryId, role, isSuperAdmin]);

  const handleDismissCategoryPrompt = () => {
    if (tenantId) {
      window.localStorage.setItem(`styleflo.business-category-prompt.${tenantId}`, 'dismissed');
    }
    setCategoryPromptDismissed(true);
  };

  const { 
    chatbots, setChatbots,
    conversations, setConversations,
    metrics, setMetrics,
    activeTab, setActiveTab,
    isMobileMenuOpen, setIsMobileMenuOpen,
    domain, setDomain,
    rwgConfig, setRwgConfig,
    twilioShadowNumber, setTwilioShadowNumber,
    twilioMobileNumber,
    services, setServices,
    staff, setStaff,

    tradingAddressStreet, setTradingAddressStreet,
    tradingAddressCity, setTradingAddressCity,
    tradingAddressPostcode, setTradingAddressPostcode,
    tradingAddressPhone, setTradingAddressPhone,
    companyRegistrationNumber, setCompanyRegistrationNumber,
    registeredAddressStreet, setRegisteredAddressStreet,
    registeredAddressCity, setRegisteredAddressCity,
    registeredAddressPostcode, setRegisteredAddressPostcode,
    isRegisteredCompany, setIsRegisteredCompany,
    registeredAddressSameAsTrading, setRegisteredAddressSameAsTrading,
    rwgAddressSameAsTrading, setRwgAddressSameAsTrading,
  } = useDashboardStore();

  useMobileDrawerScrollLock(isMobileMenuOpen);

  const embeddedChrome = useEmbeddedLayout();
  const embedViewportBox = useEmbedVisualViewportBox(isMobileMenuOpen);

  useEffect(() => {
    if (!embeddedChrome) return;
    dispatchEmbedMobileDrawerState(isMobileMenuOpen);
    if (typeof window === 'undefined') return;
    const mobile =
      (window.visualViewport?.width ?? window.innerWidth) <= 767 ||
      window.matchMedia('(max-width: 767px)').matches;
    if (isMobileMenuOpen && mobile) {
      postIframeResizeToParent(getEmbedVisibleHeightCap());
      return;
    }
    if (!isMobileMenuOpen) {
      requestIframeResize();
    }
  }, [embeddedChrome, isMobileMenuOpen]);

  const closeMobileMenu = () => {
    setIsMobileMenuOpen(false);
    requestIframeResize();
  };

  const [isSavingAccountSettings, setIsSavingAccountSettings] = useState(false);
  const [isSavingGlobal, setIsSavingGlobal] = useState(false);
  const [globalBrandingHtml, setGlobalBrandingHtml] = useState('');
  const [globalTrackingUrl, setGlobalTrackingUrl] = useState('');
  const [globalVoiceDisclaimer, setGlobalVoiceDisclaimer] = useState(initialGlobalVoiceDisclaimer || '');
  const [checkoutNotification, setCheckoutNotification] = useState<{ type: 'success' | 'cancelled'; message: string } | null>(null);
  const [isOpeningPortal, setIsOpeningPortal] = useState(false);
  const [billingMessage, setBillingMessage] = useState<string | null>(null);
  const [hasActiveFoundationSubscription, setHasActiveFoundationSubscription] = useState<boolean | null | undefined>(undefined);
  const [isStartingFoundationCheckout, setIsStartingFoundationCheckout] = useState(false);
  const [billingUpsellCategory, setBillingUpsellCategory] = useState<AddOnCategory | null>(null);
  const [billingPortalFallbackUrl, setBillingPortalFallbackUrl] = useState<string | null>(null);

  const openBillingPortal = async () => {
    setIsOpeningPortal(true);
    setBillingMessage(null);
    setBillingPortalFallbackUrl(null);
    const timeoutId = setTimeout(() => {
      setIsOpeningPortal(false);
    }, 10000);

    try {
      const returnUrl = dashboardReturnUrl('/dashboard?tab=billing');
      const result = await openBillingCheckoutFromApi({ action: 'portal', returnUrl });
      clearTimeout(timeoutId);
      if (!result.ok) {
        if (result.checkoutUrl) setBillingPortalFallbackUrl(result.checkoutUrl);
        setBillingMessage(result.error);
        setIsOpeningPortal(false);
        return;
      }
      setIsOpeningPortal(false);
    } catch (err: any) {
      clearTimeout(timeoutId);
      console.error('Stripe portal error:', err);
      setBillingMessage(err.message || 'Failed to open billing portal');
      setIsOpeningPortal(false);
    }
  };

  // Sync tab from URL params (?tab=...) or initialTab prop
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const tabParam = resolveDashboardTab(params.get('tab') || initialTab);
      if (tabParam) {
        setActiveTab(tabParam);
      }
    } else {
      const fromProp = resolveDashboardTab(initialTab);
      if (fromProp) setActiveTab(fromProp);
    }
  }, [initialTab, setActiveTab]);

  // Auto-detect return from Stripe checkout
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const checkoutStatus = params.get('checkout_status');
      const addon = params.get('addon') || params.get('addonCatalogId') || params.get('addon_id');
      const tabParam = params.get('tab');

      if (checkoutStatus === 'success') {
        const sessionId = params.get('session_id');
        if (sessionId && !addon) {
          window.location.href = `/payment-confirmed?session_id=${encodeURIComponent(sessionId)}&checkout_status=success`;
          return;
        }

        let targetTab: any = 'telephony';
        const notificationMessage = resolveCheckoutSuccessBanner({ addonId: addon, tab: tabParam });

        if (addon === 'microsoft_calendar_addon') {
          targetTab = 'scheduling';
        } else if (addon === 'google_calendar_addon' || tabParam === 'scheduling') {
          targetTab = 'scheduling';
        } else if (addon === 'data_pack_500' || tabParam === 'knowledge' || tabParam === 'crawler') {
          targetTab = 'crawler';
        } else if (addon === 'landline_addon' || addon === 'mobile_addon' || addon === 'sms_pack_100' || addon === 'voice_pack_20' || tabParam === 'telephony') {
          targetTab = 'telephony';
        } else if (tabParam) {
          targetTab = tabParam;
        }

        setActiveTab(targetTab);
        setCheckoutNotification({
          type: 'success',
          message: notificationMessage,
        });
        const cleanedParams = new URLSearchParams(window.location.search);
        cleanedParams.delete('checkout_status');
        cleanedParams.delete('session_id');
        cleanedParams.delete('addon');
        cleanedParams.delete('addon_id');
        cleanedParams.delete('addonCatalogId');
        const cleanedQuery = cleanedParams.toString();
        window.history.replaceState(
          {},
          document.title,
          cleanedQuery ? `${window.location.pathname}?${cleanedQuery}` : window.location.pathname,
        );
      } else if (checkoutStatus === 'cancelled') {
        setCheckoutNotification({
          type: 'cancelled',
          message: 'Checkout was cancelled. No charges were made.',
        });
        const cleanedParams = new URLSearchParams(window.location.search);
        cleanedParams.delete('checkout_status');
        cleanedParams.delete('session_id');
        const cleanedQuery = cleanedParams.toString();
        window.history.replaceState(
          {},
          document.title,
          cleanedQuery ? `${window.location.pathname}?${cleanedQuery}` : window.location.pathname,
        );
      }
    }
  }, [setActiveTab]);

  const handleSaveAccountSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingAccountSettings(true);
    try {
      // Build final configurations based on auto-sync checkboxes
      let finalRwgConfig = { ...(rwgConfig || {}) };
      if (rwgAddressSameAsTrading) {
        finalRwgConfig.rwg_street_address = tradingAddressStreet;
        finalRwgConfig.rwg_city = tradingAddressCity;
        finalRwgConfig.rwg_postcode = tradingAddressPostcode;
        finalRwgConfig.rwg_phone = tradingAddressPhone;
      }
      
      let finalRegisteredAddressStreet = registeredAddressStreet;
      let finalRegisteredAddressCity = registeredAddressCity;
      let finalRegisteredAddressPostcode = registeredAddressPostcode;
      if (registeredAddressSameAsTrading) {
        finalRegisteredAddressStreet = tradingAddressStreet;
        finalRegisteredAddressCity = tradingAddressCity;
        finalRegisteredAddressPostcode = tradingAddressPostcode;
      }

      const response = await fetch('/api/tenants/settings', {
        method: 'PATCH',
        headers: await getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          tenantId,
          domain: domain,
          ...(rwgUiEnabled ? {
            rwgConfig: {
              ...finalRwgConfig,
              is_registered_business_address: registeredAddressSameAsTrading // Sync legacy field for compatibility
            },
            rwgAddressSameAsTrading,
          } : {}),
          tradingAddressStreet,
          tradingAddressCity,
          tradingAddressPostcode,
          tradingAddressPhone,
          companyRegistrationNumber,
          registeredAddressStreet: finalRegisteredAddressStreet,
          registeredAddressCity: finalRegisteredAddressCity,
          registeredAddressPostcode: finalRegisteredAddressPostcode,
          isRegisteredCompany,
          registeredAddressSameAsTrading,
          businessCategoryId,
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to save account settings');
      }

      // Sync updated settings to the store
      setRwgConfig({
        ...finalRwgConfig,
        is_registered_business_address: registeredAddressSameAsTrading
      });
      if (registeredAddressSameAsTrading) {
        setRegisteredAddressStreet(tradingAddressStreet);
        setRegisteredAddressCity(tradingAddressCity);
        setRegisteredAddressPostcode(tradingAddressPostcode);
      }

      alert('Account settings saved successfully!');
    } catch (err: unknown) {
      alert('Error: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setIsSavingAccountSettings(false);
    }
  };

  const [accountOldPassword, setAccountOldPassword] = useState('');
  const [accountNewPassword, setAccountNewPassword] = useState('');
  const [accountConfirmPassword, setAccountConfirmPassword] = useState('');
  const [isUpdatingAccountPassword, setIsUpdatingAccountPassword] = useState(false);
  const [accountPasswordMsg, setAccountPasswordMsg] = useState<{ text: string; isError: boolean } | null>(null);

  const handleAccountPasswordUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountPasswordMsg(null);

    if (!accountOldPassword) {
      setAccountPasswordMsg({ text: 'Please enter your current password to confirm changes.', isError: true });
      return;
    }

    if (accountNewPassword.length < 6) {
      setAccountPasswordMsg({ text: 'Password must be at least 6 characters long.', isError: true });
      return;
    }

    if (accountNewPassword !== accountConfirmPassword) {
      setAccountPasswordMsg({ text: 'Passwords do not match.', isError: true });
      return;
    }

    setIsUpdatingAccountPassword(true);
    try {
      if (supabase) {
        // First verify the old password by attempting a sign-in
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: userEmail,
          password: accountOldPassword,
        });

        if (signInError) {
          throw new Error('Incorrect current password. Please try again.');
        }

        const { error } = await supabase.auth.updateUser({
          password: accountNewPassword,
          data: { has_set_password: true }
        });
        if (error) throw error;
        
        if (typeof window !== 'undefined') {
          localStorage.setItem('styleflo_password_set', 'true');
        }

        setAccountPasswordMsg({ text: '🔐 Password updated successfully! You can now log in anytime using your password.', isError: false });
        setAccountOldPassword('');
        setAccountNewPassword('');
        setAccountConfirmPassword('');
      } else {
        throw new Error("Supabase client not initialized.");
      }
    } catch (err: any) {
      console.error('Error setting password in Account Settings:', err);
      setAccountPasswordMsg({ text: err.message || 'Failed to update password. Please try again.', isError: true });
    } finally {
      setIsUpdatingAccountPassword(false);
    }
  };

const globalBotId = '00000000-0000-0000-0000-000000000000';
// Form states
  const [newBotName, setNewBotName] = useState('');
  const [newBotColor, setNewBotColor] = useState('#4F46E5');
  const [newBotWelcome, setNewBotWelcome] = useState('');
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentRole, setNewAgentRole] = useState('AI Assistant');
  const [newAgentAvatar, setNewAgentAvatar] = useState('/avatars/avatar1.png');
  const [isCreatingBot, setIsCreatingBot] = useState(false);
  const [editingBotId, setEditingBotId] = useState<string | null>(null);


  const [testWidgetBotId, setTestWidgetBotId] = useState<string | null>(null);

  // Reserve with Google State
  
  
  

  // Scheduling State
  const [isFetchingScheduling, setIsFetchingScheduling] = useState(false);

  const [bookingMode, setBookingMode] = useState(initialBookingMode || 'single_calendar');
  const [bookingUrl, setBookingUrl] = useState(initialBookingUrl || '');

  const [showAddService, setShowAddService] = useState(false);
  const [newServiceDuration, setNewServiceDuration] = useState(30);
  const [newServiceBuffer, setNewServiceBuffer] = useState(0);



  const [activeWeekIndex, setActiveWeekIndex] = useState(0);

  // Initialize Supabase browser client
  const supabaseUrl = process.env['NEXT_PUBLIC_' + 'SUPABASE_URL'];
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const supabase = supabaseUrl && supabaseAnonKey
    ? createBrowserClient(supabaseUrl, supabaseAnonKey)
    : null;

  const isDev = serverDevMode || !supabase;

  const handleSignOut = async () => {
    if (supabase) {
      await supabase.auth.signOut();
      requestIframeResize();
      window.location.href = isEmbeddedInStyleflo() || isFramed() ? '/login?embed=styleflo' : '/login';
    }
  };

  const getAuthHeaders = async (baseHeaders: Record<string, string> = {}) => {
    const headers: Record<string, string> = { ...baseHeaders };
    if (supabase) {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers['Authorization'] = `Bearer ${session.access_token}`;
        }
      } catch (e) {
        console.warn('Could not retrieve session for auth header:', e);
      }
    }
    return headers;
  };

  const handleSubscribeFoundation = async () => {
    setIsStartingFoundationCheckout(true);
    setBillingMessage(null);
    setBillingPortalFallbackUrl(null);
    try {
      const checkoutBody: Record<string, unknown> = { plan: 'foundation' };
      if (isEmbeddedInStyleflo()) {
        checkoutBody.returnUrl = dashboardReturnUrl('/dashboard?tab=billing');
      }
      const result = await openBillingCheckoutFromApi(checkoutBody);
      if (!result.ok) {
        if (result.checkoutUrl) setBillingPortalFallbackUrl(result.checkoutUrl);
        setBillingMessage(result.error);
        setIsStartingFoundationCheckout(false);
        return;
      }
      setIsStartingFoundationCheckout(false);
    } catch (err: any) {
      console.error('Foundation checkout error:', err);
      setBillingMessage('We could not open checkout. Please try again.');
      setIsStartingFoundationCheckout(false);
    }
  };

  useEffect(() => {
    if (activeTab !== 'billing') return;
    let cancelled = false;
    setHasActiveFoundationSubscription(undefined);
    const loadFoundationSubscription = async () => {
      try {
        const res = await dashboardFetch('/api/billing/account', { cache: 'no-store' });
        if (!res.ok) {
          if (!cancelled) setHasActiveFoundationSubscription(null);
          return;
        }
        const data = await res.json();
        const flag = data?.hasActiveFoundationSubscription;
        if (cancelled) return;
        if (flag === true) setHasActiveFoundationSubscription(true);
        else if (flag === false) setHasActiveFoundationSubscription(false);
        else setHasActiveFoundationSubscription(null);
      } catch (err) {
        console.error('Foundation subscription lookup failed:', err);
        if (!cancelled) setHasActiveFoundationSubscription(null);
      }
    };
    void loadFoundationSubscription();
    return () => {
      cancelled = true;
    };
  }, [activeTab]);

  // Auto-select first real chatbot for crawler if available
  useEffect(() => {
    const realBots = chatbots.filter(b => b.id !== globalBotId);
  }, [chatbots]);



  // Create Chatbot handler
  const handleCreateChatbot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBotName.trim()) return;

    setIsCreatingBot(true);
    let successfullySaved = false;
    const newId = crypto.randomUUID();
    const newChatbot: Chatbot = {
      id: newId,
      name: newBotName,
      primary_color: newBotColor,
      configuration_json: {
        welcome_message: newBotWelcome,
        agent_name: newAgentName.trim() || newBotName,
        agent_role: newAgentRole.trim(),
        agent_avatar_url: newAgentAvatar,
      },
      created_at: new Date().toISOString(),
    };

    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      // Always route through API endpoints to bypass RLS issues and function even if client-side Supabase client is uninitialized
      const response = await fetch('/api/chatbots', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          id: newId,
          tenant_id: tenantId,
          name: newBotName,
          primary_color: newBotColor,
          configuration_json: {
            welcome_message: newBotWelcome,
            agent_name: newAgentName.trim() || newBotName,
            agent_role: newAgentRole.trim(),
            agent_avatar_url: newAgentAvatar,
          },
        }),
      });
      if (!response.ok) {
        const errData = await response.json();
        throw new Error(errData.error || response.statusText);
      }
      successfullySaved = true;
    } catch (err: unknown) {
      console.error('Failed to save chatbot to database:', err);
      if (!supabase) {
        console.warn('Operating in visual-only mode, mockup saving locally.');
        successfullySaved = true;
      } else {
        alert(`Failed to save to database: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (successfullySaved) {
      setChatbots([newChatbot, ...chatbots]);
      setMetrics({ ...metrics, chatbotsCount: metrics.chatbotsCount + 1 });
      setNewBotName('');
      setNewBotWelcome('');
      setNewAgentName('');
      setNewAgentRole('AI Assistant');
      setNewAgentAvatar('/avatars/avatar1.png');
    }
    setIsCreatingBot(false);
  };

  const handleUpdateChatbot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBotId || !newBotName.trim()) return;

    setIsCreatingBot(true);
    let successfullySaved = false;

    const updatedConfig = {
      welcome_message: newBotWelcome,
      agent_name: newAgentName.trim() || newBotName,
      agent_role: newAgentRole.trim(),
      agent_avatar_url: newAgentAvatar,
    };

    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      // Always route through API endpoints to bypass RLS issues and function even if client-side Supabase client is uninitialized
      const response = await fetch(`/api/chatbots/${encodeURIComponent(editingBotId)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          name: newBotName,
          primary_color: newBotColor,
          configuration_json: updatedConfig,
        }),
      });
      if (!response.ok) {
        const errData = await response.json();
        throw new Error(errData.error || response.statusText);
      }
      successfullySaved = true;
    } catch (err: unknown) {
      console.error('Failed to update chatbot in database:', err);
      if (!supabase) {
        console.warn('Operating in visual-only mode, mockup saving locally.');
        successfullySaved = true;
      } else {
        alert(`Failed to save to database: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (successfullySaved) {
      setChatbots(chatbots.map(bot => bot.id === editingBotId ? {
        ...bot,
        name: newBotName,
        primary_color: newBotColor,
        configuration_json: updatedConfig
      } : bot));
      
      setEditingBotId(null);
      setNewBotName('');
      setNewBotWelcome('');
      setNewAgentName('');
      setNewAgentRole('AI Assistant');
      setNewAgentAvatar('/avatars/avatar1.png');
    }
    setIsCreatingBot(false);
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingGlobal(true);
    try {
      const globalBot = chatbots.find(b => b.id === globalBotId);
      const currentConfig = globalBot?.configuration_json || {};
      const newConfig = {
        ...currentConfig,
        branding_html: globalBrandingHtml,
        branding_url: globalTrackingUrl,
      };

      const response = await fetch(`/api/chatbots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: globalBotId,
          tenant_id: tenantId,
          name: 'GLOBAL_PLATFORM_SETTINGS',
          primary_color: '#000000',
          configuration_json: newConfig,
        }),
      });
      if (!response.ok) {
        const errData = await response.json();
        throw new Error(errData.error || response.statusText);
      }
      
      if (!supabase) return;
      const { error } = await supabase
        .from('chatbots')
        .upsert({
          id: globalBotId,
          tenant_id: tenantId,
          name: 'Global Branding Bot',
          primary_color: '#000000',
          configuration_json: newConfig
        }, { onConflict: 'id' });
        
      if (error) throw error;
      setChatbots([...chatbots.filter((b: any) => b.id !== globalBotId), {
          id: globalBotId,
          name: 'Global Branding Bot',
          primary_color: '#000000',
          configuration_json: newConfig,
          created_at: globalBot?.created_at || new Date().toISOString()
        }]);
      alert('Global branding saved successfully!');
    } catch (err: unknown) {
      alert('Failed to save global branding: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setIsSavingGlobal(false);
    }
  };

  const handleSaveDisclaimer = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingGlobal(true);
    try {
      const globalBot = chatbots.find(b => b.id === globalBotId);
      const currentConfig = globalBot?.configuration_json || {};
      const newConfig = {
        ...currentConfig,
        global_voice_disclaimer: globalVoiceDisclaimer,
      };

      const response = await fetch(`/api/chatbots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: globalBotId,
          tenant_id: tenantId,
          name: 'GLOBAL_PLATFORM_SETTINGS',
          primary_color: '#000000',
          configuration_json: newConfig,
        }),
      });
      if (!response.ok) {
        const errData = await response.json();
        throw new Error(errData.error || response.statusText);
      }
      
      if (!supabase) return;
      const { error } = await supabase
        .from('chatbots')
        .upsert({
          id: globalBotId,
          tenant_id: tenantId,
          name: 'Global Branding Bot',
          primary_color: '#000000',
          configuration_json: newConfig
        }, { onConflict: 'id' });
        
      if (error) throw error;
      setChatbots([...chatbots.filter((b: any) => b.id !== globalBotId), {
          id: globalBotId,
          name: 'Global Branding Bot',
          primary_color: '#000000',
          configuration_json: newConfig,
          created_at: globalBot?.created_at || new Date().toISOString()
        }]);
      alert('Global disclaimer saved successfully!');
    } catch (err: unknown) {
      alert('Failed to save global disclaimer: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setIsSavingGlobal(false);
    }
  };


  // Scheduling Handlers

  return (
    <div
      ref={dashboardRootRef}
      data-testid="dashboard-root"
      data-hydrated="false"
      className="flex flex-col min-h-0 bg-[var(--awb-color1)] text-[var(--awb-color7)] font-sans rounded-2xl border border-[var(--awb-color3)] shadow-sm overflow-hidden"
    >
      {!categoryPromptDismissed && !businessCategoryId && (
        <div role="status" data-testid="business-category-prompt" className="bg-[#F4EFFC] text-[#260475] px-6 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-[#EBE7F2]">
          <p className="text-sm font-medium">Add your business category so your receptionist knows what you do. You can dismiss this reminder.</p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              className="bg-[#260475] text-white text-xs font-bold rounded-lg px-3 py-2"
              onClick={() => {
                setActiveTab('account');
                setIsMobileMenuOpen(false);
              }}
            >
              Choose category
            </button>
            <button
              type="button"
              className="text-xs font-bold underline px-2 py-2"
              onClick={handleDismissCategoryPrompt}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {isImpersonating && (
        <div className="bg-amber-600 text-white font-bold py-3 px-6 text-center w-full shadow-lg border-b border-amber-700 flex justify-between items-center z-[200]">
          <span>⚠️ SUPER ADMIN IMPERSONATION MODE: You are viewing data as {tenantName}</span>
          <a href="/dashboard" className="bg-black/20 hover:bg-black/40 px-4 py-1.5 rounded-lg text-sm transition-colors border border-white/10 shrink-0">Exit Impersonation</a>
        </div>
      )}
      <div className="flex flex-1">
        {/* Mobile Menu Backdrop */}
        {isMobileMenuOpen && (
        <div
          className={`md:hidden fixed left-0 right-0 z-40 bg-black/40 backdrop-blur-sm ${embedViewportBox ? '' : 'inset-0'}`}
          style={
            embedViewportBox
              ? { top: embedViewportBox.offsetTop, height: embedViewportBox.height }
              : undefined
          }
          onClick={closeMobileMenu}
        />
      )}

      {/* Sidebar Navigation */}
      <aside
        id={dashboardMobileDrawerDomId}
        data-testid="dashboard-mobile-drawer-aside"
        data-embed-vv-height={embedViewportBox?.height}
        className={`${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'} md:translate-x-0 fixed max-md:top-0 max-md:bottom-auto md:inset-y-0 left-0 z-50 transition-transform duration-300 w-64 max-md:h-svh max-md:max-h-svh md:relative md:h-full md:max-h-none flex-shrink-0 border-r border-[var(--awb-color3)] bg-[var(--awb-color2)] flex flex-col overflow-hidden max-md:overscroll-y-contain`}
        style={
          embedViewportBox
            ? {
                top: embedViewportBox.offsetTop,
                height: embedViewportBox.height,
                maxHeight: embedViewportBox.height,
                bottom: 'auto',
              }
            : undefined
        }
      >
         <div className="flex-shrink-0 p-6 pb-3">
             <div className="flex items-center justify-between gap-2 mb-4 pl-2 md:mb-6">
               {embeddedChrome ? (
                 <button
                   type="button"
                   data-testid="dashboard-sign-out"
                   className="md:hidden inline-flex items-center gap-2 rounded-xl border border-[var(--awb-color3)] bg-[var(--awb-color1)] px-3 py-2 text-sm font-semibold text-red-600 hover:bg-[var(--awb-color1)]/80"
                   onClick={handleSignOut}
                   aria-label="Log out"
                 >
                   Log out
                 </button>
               ) : (
                 <span className="md:hidden" aria-hidden="true" />
               )}
               <button type="button" className="md:hidden p-2 -mr-2 text-[var(--awb-color6)] hover:text-[var(--awb-color7)]" onClick={closeMobileMenu} aria-label="Close menu">
                 <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path></svg>
               </button>
             </div>
         </div>
         <div
           data-testid="dashboard-mobile-drawer-nav-scroll"
           className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain touch-pan-y styleflo-scrollbar px-6 pb-4 md:px-6 md:pb-6"
         >
            <nav className="space-y-1.5" aria-label="Dashboard">
              {(role === 'member' 
                 ? [
                    { id: 'scheduling', label: 'Master Calendar & Rota', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /> },
                    { id: 'my-profile', label: 'My Profile & Calendar', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /> }
                  ]
                : [
                    { id: 'chatbots', label: 'Agent', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 002-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />, count: (chatbots || []).filter(b => b.id !== globalBotId).length },
                    { id: 'scheduling', label: 'Master Calendar & Rota', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /> },
                    { id: 'conversations', label: 'Web Chat & Voice', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />, count: (conversations || []).filter(c => c && (c.channel ? (c.channel === 'web_chat' || c.channel === 'web_voice') : (!c.is_phone_call && (!c.user_session_id || !c.user_session_id.startsWith('phone_'))))).length },
                    { id: 'crawler', label: 'Knowledge Base', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" /> },
                    { id: 'integrations', label: 'Integrations', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z" /> },
                    ...(isSuperAdmin ? [{ id: 'openclaw-monitor', label: 'Gateways', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z" /> }] : []),
                    { id: 'telephony', label: 'Phone Calls', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />, count: (conversations || []).filter(c => c && (c.channel === 'phone' || c.is_phone_call || (c.is_voice_call && c.user_session_id?.startsWith('phone_')))).length },
                    { id: 'whatsapp', label: 'WhatsApp & Meta', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /> },
                    { id: 'billing', label: 'Subscriptions & Bolt-ons', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" /> },
                    { id: 'account', label: 'Account Settings', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /> },
                  ]
              ).map(tab => (
                 <button key={tab.id} onClick={() => { setActiveTab(tab.id as ReturnType<typeof useDashboardStore.getState>['activeTab']); setIsMobileMenuOpen(false); }} className={`w-full flex items-center justify-between px-3 py-3 rounded-xl text-sm font-semibold transition-all duration-200 border ${activeTab === tab.id ? 'bg-[var(--awb-color1)] text-[var(--awb-color8)] border-[var(--awb-color3)] shadow-sm' : 'text-[var(--awb-color6)] hover:text-[var(--awb-color7)] hover:bg-[var(--awb-color1)]/60 border-transparent'}`}>
                    <div className="flex items-center gap-3">
                       <svg className={`w-5 h-5 ${activeTab === tab.id ? 'text-[var(--awb-color5)]' : 'opacity-70'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">{tab.icon}</svg>
                       {tab.label}
                    </div>
                    {tab.count !== undefined && (
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-mono font-bold ${activeTab === tab.id ? 'bg-[#198fd9] text-white' : 'bg-[var(--awb-color3)] text-[var(--awb-color6)]'}`}>
                        {tab.count}
                      </span>
                    )}
                 </button>
              ))}
            </nav>
         </div>
         <div className={`flex-shrink-0 p-4 border-t border-[var(--awb-color3)] bg-[var(--awb-color2)] ${embeddedChrome ? 'max-md:hidden' : ''}`}>
            <button
              type="button"
              data-testid={embeddedChrome ? undefined : 'dashboard-sign-out'}
              className="w-full flex items-center justify-between p-3 rounded-xl hover:bg-[var(--awb-color1)] transition-colors group cursor-pointer border border-transparent hover:border-[var(--awb-color3)] text-left"
              onClick={handleSignOut}
              aria-label="Log out"
            >
               <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-[var(--awb-color8)] text-white flex items-center justify-center font-bold text-sm shadow shrink-0">
                    {userName[0]}
                  </div>
                  <div className="flex flex-col text-left min-w-0">
                     <span data-testid="salon-name" className="text-sm font-semibold text-[var(--awb-color8)] leading-tight truncate max-w-[9rem]">{tenantName}</span>
                     <span className="text-[11px] text-[var(--awb-color7)] leading-tight truncate max-w-[9rem]">{userName}</span>
                     <span className="text-[10px] text-[var(--awb-color6)] truncate max-w-[9rem]">{userEmail}</span>
                     <span className="text-xs font-semibold text-[var(--awb-color6)] group-hover:text-red-500 transition-colors mt-1">Log out</span>
                  </div>
               </div>
               <svg className="w-4 h-4 text-[var(--awb-color6)] group-hover:text-red-500 transition-colors shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
            </button>
         </div>
      </aside>

      <main className={`flex-1 flex flex-col h-full overflow-hidden relative ${isMobileMenuOpen ? 'max-md:touch-none' : ''}`}>
        <div className="absolute top-0 left-0 w-full h-[600px] bg-gradient-to-br from-indigo-500/10 via-purple-500/5 to-transparent pointer-events-none -z-10"></div>
        
        <div className={`flex-1 overflow-y-auto styleflo-scrollbar p-0 sm:p-6 lg:p-8 space-y-4 md:space-y-8 ${isMobileMenuOpen ? 'max-md:overflow-hidden max-md:touch-none' : ''}`}>
           <SetPasswordBanner />
           <CapacityThresholdBanner thresholds={billingData?.thresholds || []} tenantId={tenantId} smsRemindersPaused={Boolean(billingData?.smsRemindersPaused)} />

           {checkoutNotification && (
             <div className={`p-4 rounded-xl border flex items-center justify-between shadow-md transition-all ${
               checkoutNotification.type === 'success'
                 ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                 : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
             }`}>
               <div className="flex items-center gap-3 text-sm font-semibold">
                 <span>{checkoutNotification.message}</span>
               </div>
               <button
                 onClick={() => setCheckoutNotification(null)}
                 className="p-1 hover:bg-white/10 rounded-lg text-sm text-gray-400 hover:text-white"
                 aria-label="Dismiss banner"
               >
                 ✕
               </button>
             </div>
           )}
           <header className="md:hidden flex items-center justify-start mb-6 px-4 pt-4">
              <button type="button" data-testid="dashboard-mobile-menu-toggle" className="p-2 text-[var(--awb-color6)] hover:text-[var(--awb-color7)]" onClick={() => setIsMobileMenuOpen(true)} aria-label="Open menu">
                 <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h16"></path></svg>
              </button>
           </header>

           <div className="w-full space-y-8">

          {/* Chatbots Tab */}
          {activeTab === 'chatbots' && (
            <>
              {twilioMobileNumber ? <SmsRemindersDashboardCard tenantId={tenantId} /> : null}
              <ChatbotManagerView />
            </>
          )}

          {/* Crawler Tab */}
          {activeTab === 'crawler' && <KnowledgeBaseView />}

          {/* Conversations Tab */}
          {activeTab === 'conversations' && <InboxView />}


          {/* Billing & Usage Tab */}
          {activeTab === 'billing' && (
            <div className="space-y-6">
              {/* Standard Tenant View */}
              <div className="bg-[var(--awb-color1)] border border-[var(--awb-color3)] p-6 rounded-2xl shadow-xl">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
                  <div>
                    <h3 className="text-lg font-bold text-[var(--awb-color8)]">
                      {billingData?.ownership?.heading || 'Current plan: Foundation. Price unavailable'}
                    </h3>
                    <p className="text-xs text-[var(--awb-color6)] mt-1">
                      Manage your usage limits, active bolt-ons, and allowances.
                    </p>
                  </div>
                  <div
                    className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto"
                    data-testid="foundation-subscription-state"
                    data-state={
                      hasActiveFoundationSubscription === undefined
                        ? 'loading'
                        : hasActiveFoundationSubscription === null
                          ? 'unknown'
                          : hasActiveFoundationSubscription
                            ? 'active'
                            : 'inactive'
                    }
                  >
                    {hasActiveFoundationSubscription === false && (
                      <button
                        type="button"
                        data-testid="subscribe-foundation"
                        onClick={() => { void handleSubscribeFoundation(); }}
                        disabled={isStartingFoundationCheckout}
                        aria-busy={isStartingFoundationCheckout}
                        aria-label="Subscribe to Foundation"
                        className="w-full sm:w-auto bg-[#198fd9] hover:bg-[#157ab9] disabled:bg-[#198fd9]/60 text-white text-xs font-bold py-2.5 px-5 rounded-[4px] shadow-sm transition-colors whitespace-nowrap flex items-center justify-center gap-2 cursor-pointer"
                      >
                        {isStartingFoundationCheckout && (
                          <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                        )}
                        {isStartingFoundationCheckout ? 'Opening checkout...' : 'Subscribe to Foundation'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => { void openBillingPortal(); }}
                      disabled={isOpeningPortal}
                      className="w-full sm:w-auto bg-[#198fd9] hover:bg-[#157ab9] disabled:bg-[#198fd9]/60 text-white text-xs font-bold py-2.5 px-5 rounded-[4px] shadow-sm transition-colors whitespace-nowrap flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {isOpeningPortal && (
                        <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      )}
                      {isOpeningPortal ? 'Connecting to Stripe...' : 'Billing Receipts & Invoices'}
                    </button>
                  </div>
                </div>

                {billingMessage && (
                  <div className="mb-6 p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 flex items-center justify-between shadow-sm animate-fadeIn">
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-base">ℹ️</span>
                        <span>{billingMessage}</span>
                      </div>
                      {billingPortalFallbackUrl ? (
                        <a
                          href={billingPortalFallbackUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#198fd9] font-semibold hover:underline"
                        >
                          Continue to secure checkout
                        </a>
                      ) : null}
                    </div>
                    <button 
                      onClick={() => setBillingMessage(null)} 
                      className="text-amber-600 hover:text-amber-900 font-bold ml-3 text-sm cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>
                )}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {/* Knowledge items progress */}
                  <div className="bg-[var(--awb-color2)] p-5 rounded-xl border border-[var(--awb-color3)]">
                    <div className="flex justify-between items-start mb-2">
                      <h4 className="text-sm font-bold text-[var(--awb-color7)]">Knowledge items</h4>
                      <button
                        onClick={() => setBillingUpsellCategory('data_pack')}
                        className="bg-[#198fd9] hover:bg-[#157ab9] text-white text-[11px] font-bold py-1 px-3 rounded-[4px] shadow-sm transition-colors cursor-pointer flex items-center gap-1 shrink-0"
                        title="Purchase additional knowledge items capacity"
                      >
                        + Add knowledge items
                      </button>
                    </div>
                    <div className="flex justify-between text-xs text-[var(--awb-color6)] mb-2">
                      <span>
                        {(billingData?.usage?.chunks || 0).toLocaleString()} of{' '}
                        {(
                          billingData?.knowledgeItemsLimit ??
                          knowledgeItemsTotal({
                            entitlements: billingData?.entitlements,
                            addons: billingData?.addons,
                          })
                        ).toLocaleString()}{' '}
                        knowledge items
                      </span>
                    </div>
                    <div className="w-full bg-[var(--awb-color3)] rounded-full h-2.5">
                      <div
                        className="bg-[var(--awb-color4)] h-2.5 rounded-full"
                        style={{
                          width: `${Math.min(
                            100,
                            ((billingData?.usage?.chunks || 0) /
                              Math.max(
                                1,
                                billingData?.knowledgeItemsLimit ??
                                  knowledgeItemsTotal({
                                    entitlements: billingData?.entitlements,
                                    addons: billingData?.addons,
                                  }),
                              )) *
                              100,
                          )}%`,
                        }}
                      ></div>
                    </div>
                  </div>

                  {/* Message Allowance */}
                  <div className="bg-[var(--awb-color2)] p-5 rounded-xl border border-[var(--awb-color3)]">
                    <div className="flex justify-between items-start mb-2">
                      <h4 className="text-sm font-bold text-[var(--awb-color7)]">Monthly Chat Conversations</h4>
                      <button
                        onClick={() => {
                          setActiveTab('billing');
                        }}
                        className="bg-[var(--awb-color3)] hover:bg-[var(--awb-color4)] text-[var(--awb-color8)] text-[11px] font-bold py-1 px-3 rounded-[4px] shadow-sm transition-colors cursor-pointer flex items-center gap-1 shrink-0"
                        title="Manage monthly chat conversation quota"
                      >
                        Plan Allowance
                      </button>
                    </div>
                    <div className="flex justify-between text-xs text-[var(--awb-color6)] mb-2">
                      <span>{billingData?.usage?.messages || 0} used this month</span>
                      <span>
                        {billingData?.entitlements?.find((e: { feature_id: string; limit_value: number }) => e.feature_id === 'message_allowance')?.limit_value === -1 ? 'Unlimited' : (billingData?.entitlements?.find((e: { feature_id: string; limit_value: number }) => e.feature_id === 'message_allowance')?.limit_value || 1500) + ' total'}
                      </span>
                    </div>
                    <div className="w-full bg-[var(--awb-color3)] rounded-full h-2.5">
                      <div className="bg-[var(--awb-color5)] h-2.5 rounded-full" style={{ width: `${billingData?.entitlements?.find((e: { feature_id: string; limit_value: number }) => e.feature_id === 'message_allowance')?.limit_value === -1 ? 100 : Math.min(100, ((billingData?.usage?.messages || 0) / (billingData?.entitlements?.find((e: { feature_id: string; limit_value: number }) => e.feature_id === 'message_allowance')?.limit_value || 1500)) * 100)}%`}}></div>
                    </div>
                  </div>

                  {/* Voice Minutes (Rolling) */}
                  <div className="bg-[var(--awb-color2)] p-5 rounded-xl border border-[var(--awb-color3)]">
                    <div className="flex justify-between items-start mb-2">
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-bold text-[var(--awb-color7)]">Shared Voice Minutes</h4>
                        <span className="text-[9px] font-bold bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full">3-month rollover</span>
                      </div>
                    </div>
                    <div className="flex justify-between text-xs text-[var(--awb-color6)] mb-2">
                      <span>{billingData?.rolloverUsage?.voice_minutes_consumed || 0} used</span>
                      <span>{billingData?.rolloverUsage?.voice_minutes_remaining || 0} remaining</span>
                    </div>
                    <div className="w-full bg-[var(--awb-color3)] rounded-full h-2.5">
                      <div className="bg-[#9333ea] h-2.5 rounded-full" style={{ width: `${billingData?.rolloverUsage?.voice_minutes_allocated ? Math.min(100, (billingData.rolloverUsage.voice_minutes_consumed / billingData.rolloverUsage.voice_minutes_allocated) * 100) : 0}%`}}></div>
                    </div>
                  </div>

                  {/* SMS (Rolling) */}
                  <div className="bg-[var(--awb-color2)] p-5 rounded-xl border border-[var(--awb-color3)]">
                    <div className="flex justify-between items-start mb-2">
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-bold text-[var(--awb-color7)]">SMS Messages</h4>
                        <span className="text-[9px] font-bold bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full">3-month rollover</span>
                      </div>
                    </div>
                    <div className="flex justify-between text-xs text-[var(--awb-color6)] mb-2">
                      <span>{billingData?.rolloverUsage?.sms_consumed || 0} used</span>
                      <span>{billingData?.rolloverUsage?.sms_remaining || 0} remaining</span>
                    </div>
                    <div className="w-full bg-[var(--awb-color3)] rounded-full h-2.5">
                      <div className="bg-[#198fd9] h-2.5 rounded-full" style={{ width: `${billingData?.rolloverUsage?.sms_allocated ? Math.min(100, (billingData.rolloverUsage.sms_consumed / billingData.rolloverUsage.sms_allocated) * 100) : 0}%`}}></div>
                    </div>
                  </div>
                </div>

                {/* Active bolt-ons: the price this salon pays, including a grandfathered price */}
                {((billingData?.ownership?.monthly_bolt_ons || []).filter((item: any) => item.already_included).length > 0 || billingData?.addons?.length > 0) && (
                  <div className="mt-6">
                    <h4 className="text-sm font-bold text-[var(--awb-color7)] mb-3">Active bolt-ons</h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {((billingData?.ownership?.monthly_bolt_ons || []).filter((item: any) => item.already_included).length > 0
                        ? (billingData.ownership.monthly_bolt_ons as any[]).filter((item) => item.already_included)
                        : billingData.addons
                      ).map((addon: any) => {
                        const cancelLabel = formatBoltOnCancelLabel(addon.cancel_at);
                        return (
                        <div key={addon.id} className="bg-[var(--awb-color2)] border border-[var(--awb-color3)] rounded-xl p-4 flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-8 h-8 rounded-lg bg-[#260475] text-white flex items-center justify-center text-xs font-bold shrink-0">
                              {billingProductEmoji(addon.category)}
                            </div>
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-[var(--awb-color8)] truncate">{addon.name}</p>
                              <p className="text-[10px] text-[var(--awb-color6)]">
                                £{(((addon.price_paid_pence ?? addon.monthly_price_pence) || 0) / 100).toFixed(2)}
                                {addon.category === 'voice_pack' || addon.category === 'sms_pack' ? '' : '/mo'}
                              </p>
                              {cancelLabel ? (
                                <p className="text-[10px] font-semibold text-amber-800">
                                  {cancelLabel}
                                </p>
                              ) : null}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {addon.catalog_is_active === false || addon.addon_catalog_id === 'whatsapp_primary' ? (
                              <span className="text-[10px] font-bold text-amber-500 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded">
                                Not available to buy
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => { void openBillingPortal(); }}
                                disabled={isOpeningPortal}
                                className="bg-[var(--awb-color1)] hover:bg-[var(--awb-color3)] text-[var(--awb-color8)] border border-[var(--awb-color3)] text-[11px] font-bold py-1 px-2.5 rounded-[4px] transition-colors cursor-pointer disabled:opacity-60"
                              >
                                Adjust
                              </button>
                            )}
                            <div className="w-2 h-2 rounded-full bg-green-500 shrink-0" title="Active"></div>
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="mt-8 pt-6 border-t border-[var(--awb-color3)] space-y-8">
                  <div>
                    <div className="mb-4">
                      <h4 className="text-base font-extrabold text-[var(--awb-color8)]">Monthly bolt-ons</h4>
                      <p className="text-xs text-[var(--awb-color6)] mt-0.5">
                        These are added to the monthly total at the price this salon pays.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {(billingData?.ownership?.monthly_bolt_ons || []).map((product: any) => {
                        const catalogItem = billingData?.catalog?.find((c: any) => c.id === product.id);
                        const allowance = catalogItem ? formatAllowanceRange(catalogItem) : '';
                        const description = product.description
                          ? (allowance ? `${product.description} (${allowance})` : product.description)
                          : allowance;
                        const category = asBillingCategory(product.category);
                        return (
                          <div key={product.id} className="bg-[var(--awb-color2)] border border-[var(--awb-color3)] hover:border-[#198fd9] rounded-xl p-4 flex flex-col justify-between transition-colors shadow-sm">
                            <div>
                              <div className="flex items-center justify-between mb-2 gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-xl">{billingProductEmoji(product.category)}</span>
                                  <h5 className="text-xs font-extrabold text-[var(--awb-color8)]">{product.name}</h5>
                                </div>
                                <div className="text-right shrink-0">
                                  <span className="block text-[9px] font-bold uppercase tracking-wider text-[var(--awb-color6)]">Monthly</span>
                                  <span className="text-[11px] font-bold text-[var(--awb-color5)]">{product.price_label}</span>
                                </div>
                              </div>
                              {description ? (
                                <p className="text-[11px] text-[var(--awb-color6)] mb-3 leading-relaxed">{description}</p>
                              ) : null}
                            </div>
                            {product.already_included ? (
                              <button
                                type="button"
                                disabled
                                className="w-full bg-gray-300 text-gray-600 text-xs font-bold py-2 px-3 rounded-[4px] cursor-not-allowed"
                              >
                                Already included
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => category && setBillingUpsellCategory(category)}
                                disabled={!category}
                                className="w-full bg-[#198fd9] hover:bg-[#157ab9] disabled:bg-gray-300 text-white disabled:text-gray-500 text-xs font-bold py-2 px-3 rounded-[4px] shadow-sm transition-colors cursor-pointer disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
                              >
                                <span>{billingProductEmoji(product.category)}</span> {billingProductAction(product.category)}
                              </button>
                            )}
                          </div>
                        );
                      })}

                      <div className="bg-[var(--awb-color2)] border border-[var(--awb-color3)] rounded-xl p-4 flex flex-col justify-between shadow-sm opacity-50 filter grayscale pointer-events-none cursor-not-allowed select-none">
                        <div>
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-2">
                              <span className="text-xl">💬</span>
                              <h5 className="text-xs font-extrabold text-[var(--awb-color8)]">WhatsApp</h5>
                            </div>
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-gray-200 text-gray-700">{META_MESSAGING_COMING_SOON_LABEL}</span>
                          </div>
                          <p className="text-[11px] text-[var(--awb-color6)] mb-3 leading-relaxed">
                            Official Meta WhatsApp integration is {META_MESSAGING_COMING_SOON_LABEL.toLowerCase()}.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled
                          className="w-full bg-gray-300 text-gray-500 text-xs font-bold py-2 px-3 rounded-[4px] cursor-not-allowed flex items-center justify-center gap-1.5"
                        >
                          <span>💬</span> {META_MESSAGING_COMING_SOON_LABEL}
                        </button>
                      </div>

                      <div className="bg-[var(--awb-color2)] border border-[var(--awb-color3)] rounded-xl p-4 flex flex-col justify-between shadow-sm opacity-50 filter grayscale pointer-events-none cursor-not-allowed select-none">
                        <div>
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-2">
                              <span className="text-xl">📸</span>
                              <h5 className="text-xs font-extrabold text-[var(--awb-color8)]">Instagram</h5>
                            </div>
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-gray-200 text-gray-700">{META_MESSAGING_COMING_SOON_LABEL}</span>
                          </div>
                          <p className="text-[11px] text-[var(--awb-color6)] mb-3 leading-relaxed">
                            Instagram Direct Message integration is {META_MESSAGING_COMING_SOON_LABEL.toLowerCase()}.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled
                          className="w-full bg-gray-300 text-gray-500 text-xs font-bold py-2 px-3 rounded-[4px] cursor-not-allowed flex items-center justify-center gap-1.5"
                        >
                          <span>📸</span> {META_MESSAGING_COMING_SOON_LABEL}
                        </button>
                      </div>
                    </div>
                  </div>

                  {(billingData?.ownership?.one_off_packs || []).length > 0 && (
                  <div>
                    <div className="mb-4">
                      <h4 className="text-base font-extrabold text-[var(--awb-color8)]">One-off packs</h4>
                      <p className="text-xs text-[var(--awb-color6)] mt-0.5">
                        Voice and SMS packs are charged once. They are left out of the monthly total.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {(billingData?.ownership?.one_off_packs || []).map((product: any) => {
                        const catalogItem = billingData?.catalog?.find((c: any) => c.id === product.id);
                        const allowance = catalogItem ? formatAllowanceRange(catalogItem) : '';
                        const description = product.description
                          ? (allowance ? `${product.description} (${allowance})` : product.description)
                          : (allowance ? `One-off pack of ${allowance}. Expires 3 months after purchase.` : '');
                        const category = asBillingCategory(product.category);
                        const accent = product.category === 'voice_pack' ? 'text-[#9333ea]' : 'text-[var(--awb-color5)]';
                        const buttonClass = product.category === 'voice_pack'
                          ? 'w-full bg-[#9333ea] hover:bg-[#7e22ce] text-white text-xs font-bold py-2 px-3 rounded-[4px] shadow-sm transition-colors cursor-pointer flex items-center justify-center gap-1.5'
                          : 'w-full bg-[#198fd9] hover:bg-[#157ab9] text-white text-xs font-bold py-2 px-3 rounded-[4px] shadow-sm transition-colors cursor-pointer flex items-center justify-center gap-1.5';
                        return (
                          <div key={product.id} className={`bg-[var(--awb-color2)] border border-[var(--awb-color3)] rounded-xl p-4 flex flex-col justify-between transition-colors shadow-sm ${product.category === 'voice_pack' ? 'hover:border-[#9333ea]' : 'hover:border-[#198fd9]'}`}>
                            <div>
                              <div className="flex items-center justify-between mb-2 gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-xl">{billingProductEmoji(product.category)}</span>
                                  <h5 className="text-xs font-extrabold text-[var(--awb-color8)]">{product.name}</h5>
                                </div>
                                <div className="text-right shrink-0">
                                  <span className="block text-[9px] font-bold uppercase tracking-wider text-[var(--awb-color6)]">One-off</span>
                                  <span className={`text-[11px] font-bold ${accent}`}>{product.price_label}</span>
                                </div>
                              </div>
                              {description ? (
                                <p className="text-[11px] text-[var(--awb-color6)] mb-3 leading-relaxed">{description}</p>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              onClick={() => category && setBillingUpsellCategory(category)}
                              disabled={!category}
                              className={buttonClass}
                            >
                              <span>{billingProductEmoji(product.category)}</span> {billingProductAction(product.category)}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  )}
                </div>


                {/* Upsell Modal Mount for Subscriptions & Add-ons Tab */}
                {billingUpsellCategory && (
                  <AddOnUpsellModal
                    isOpen={true}
                    onClose={() => setBillingUpsellCategory(null)}
                    category={billingUpsellCategory}
                    tenantId={tenantId}
                  />
                )}
              </div>

              </div>
          )}

            {/* Account Settings Tab */}
            {activeTab === 'account' && (
              <div className="bg-[var(--awb-color1)] border border-[var(--awb-color3)] p-6 rounded-2xl shadow-sm space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-[var(--awb-color8)]">Account Settings</h3>
                  <p className="text-xs text-[var(--awb-color6)] mt-0.5">Manage your workspace account preferences and login security.</p>
                </div>
                <RetentionPeriodCard />
                <EmailDeliveryToggles accountEmail={userEmail} />

                {/* Password & Security Card */}
                <div className="bg-white border border-[#f2f3f5] p-6 rounded-xl space-y-4 shadow-sm">
                  <div className="flex items-center gap-3 pb-3.5 border-b border-purple-100/80">
                    <div className="w-9 h-9 rounded-xl bg-[#260475] text-white flex items-center justify-center text-base shadow-sm shrink-0">
                      🔐
                    </div>
                    <div>
                      <h4 className="text-base font-extrabold text-[#260475] tracking-tight">Password & Security</h4>
                      <p className="text-[11px] text-gray-500 font-medium">Set or update your account password to log in directly anytime</p>
                    </div>
                  </div>

                  <form onSubmit={handleAccountPasswordUpdate} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-[#212326] mb-1.5">Current Password</label>
                        <input
                          type="password"
                          value={accountOldPassword}
                          onChange={(e) => setAccountOldPassword(e.target.value)}
                          required
                          className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                          placeholder="Your current password"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#212326] mb-1.5">New Password</label>
                        <input
                          type="password"
                          value={accountNewPassword}
                          onChange={(e) => setAccountNewPassword(e.target.value)}
                          required
                          minLength={6}
                          className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                          placeholder="Min 6 characters"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#212326] mb-1.5">Confirm New Password</label>
                        <input
                          type="password"
                          value={accountConfirmPassword}
                          onChange={(e) => setAccountConfirmPassword(e.target.value)}
                          required
                          minLength={6}
                          className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                          placeholder="Re-enter new password"
                        />
                      </div>
                    </div>

                    {accountPasswordMsg && (
                      <div className={`p-3 rounded-lg text-xs font-semibold ${accountPasswordMsg.isError ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-emerald-50 text-emerald-800 border border-emerald-200'}`}>
                        {accountPasswordMsg.text}
                      </div>
                    )}

                    <div>
                      <button
                        type="submit"
                        disabled={isUpdatingAccountPassword}
                        className="px-5 py-2.5 bg-[#260475] hover:bg-[#1e1b4b] text-white text-xs font-bold rounded-lg shadow-sm transition-colors disabled:opacity-50"
                      >
                        {isUpdatingAccountPassword ? 'Updating Password...' : 'Save New Password'}
                      </button>
                    </div>
                  </form>
                </div>

                <form onSubmit={handleSaveAccountSettings} className="space-y-6">
                  {/* Custom Domain Card */}
                  <div className="bg-white border border-[#f2f3f5] p-6 rounded-xl space-y-4 shadow-sm">
                    <div className="flex items-center gap-3 pb-3.5 border-b border-purple-100/80">
                      <div className="w-9 h-9 rounded-xl bg-[#260475] text-white flex items-center justify-center text-base shadow-sm shrink-0">
                        ⚙️
                      </div>
                      <div>
                        <h4 className="text-base font-extrabold text-[#260475] tracking-tight">General Information</h4>
                        <p className="text-[11px] text-gray-500 font-medium">Configure primary domain & public branding options</p>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#212326] mb-1.5" htmlFor="account-salon-name">Salon name</label>
                      <input
                        id="account-salon-name"
                        data-testid="account-salon-name"
                        type="text"
                        value={tenantName}
                        readOnly
                        className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] font-semibold"
                      />
                      <p className="text-[10px] text-[#434549] mt-1">This is the salon name from sign-up. It is stored on your account.</p>
                    </div>
                    <div>
                      <p className="block text-xs font-semibold text-[#212326] mb-1.5">Business category</p>
                      <BusinessCategoryPicker
                        variant="settings"
                        testIdPrefix="account-business-category"
                        categoryId={businessCategoryId}
                        categoryName={businessCategoryName}
                        onChange={(category) => {
                          setBusinessCategoryId(category?.id || '');
                          setBusinessCategoryName(category?.name || '');
                        }}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#212326] mb-1.5">Custom Domain</label>
                      <input
                        type="text"
                        value={domain}
                        onChange={(e) => setDomain(e.target.value)}
                        className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                        placeholder="e.g. www.mycompany.com"
                      />
                      <p className="text-[10px] text-[#434549] mt-1">Add your custom domain (e.g. salonname.co.uk) to point to your StyleFlo booking site.</p>
                    </div>
                  </div>

                  {/* Trading Address Card */}
                  <div className="bg-white border border-[#f2f3f5] p-6 rounded-xl space-y-4 shadow-sm">
                    <div className="flex items-center gap-3 pb-3.5 border-b border-purple-100/80">
                      <div className="w-9 h-9 rounded-xl bg-[#260475] text-white flex items-center justify-center text-base shadow-sm shrink-0">
                        📍
                      </div>
                      <div>
                        <h4 className="text-base font-extrabold text-[#260475] tracking-tight">Trading Address</h4>
                        <p className="text-[11px] text-gray-500 font-medium">Physical storefront location & phone routing details</p>
                      </div>
                    </div>
                    
                    <div className="bg-blue-50 border border-blue-200 p-4 rounded-xl space-y-1.5">
                      <p className="text-xs text-blue-900 flex items-center gap-1.5 font-bold">
                        ℹ️ About Trading Address
                      </p>
                      <p className="text-[11px] text-blue-800 leading-relaxed">
                        This is the physical storefront or location where your business operates and trades. It is used by your AI assistant to answer questions about your location and provide routing directions.
                      </p>
                      <p className="text-[11px] text-amber-900 font-bold border-t border-blue-200/50 pt-1.5 mt-1.5">
                        ⚠️ If Omitted: Your AI assistant won't be able to provide directions or answers about your store location.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="md:col-span-2">
                        <label className="block text-xs font-semibold text-[#212326] mb-1.5">Street Address</label>
                        <input
                          type="text"
                          value={tradingAddressStreet}
                          onChange={(e) => setTradingAddressStreet(e.target.value)}
                          className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                          placeholder="e.g. 123 Salon Street"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#212326] mb-1.5">City</label>
                        <input
                          type="text"
                          value={tradingAddressCity}
                          onChange={(e) => setTradingAddressCity(e.target.value)}
                          className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                          placeholder="e.g. London"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#212326] mb-1.5">Postcode</label>
                        <input
                          type="text"
                          value={tradingAddressPostcode}
                          onChange={(e) => setTradingAddressPostcode(e.target.value)}
                          className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                          placeholder="e.g. SW1A 1AA"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-xs font-semibold text-[#212326] mb-1.5">Trading Phone Number</label>
                        <input
                          type="text"
                          value={tradingAddressPhone}
                          onChange={(e) => setTradingAddressPhone(e.target.value)}
                          className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                          placeholder="e.g. +44 123 456 7890"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Registered Business Address Card */}
                  <div className="bg-white border border-[#f2f3f5] p-6 rounded-xl space-y-4 shadow-sm">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3.5 border-b border-purple-100/80 gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-xl bg-[#260475] text-white flex items-center justify-center text-base shadow-sm shrink-0">
                          🏢
                        </div>
                        <div>
                          <h4 className="text-base font-extrabold text-[#260475] tracking-tight">Official Registered Address</h4>
                          <p className="text-[11px] text-gray-500 font-medium">Corporate entity details & UK CRN legal compliance</p>
                        </div>
                      </div>
                      <label className="flex items-center gap-2 cursor-pointer bg-purple-50 hover:bg-purple-100/60 px-3 py-1.5 rounded-lg border border-purple-200/60 transition-colors">
                        <input
                          type="checkbox"
                          checked={isRegisteredCompany}
                          onChange={(e) => setIsRegisteredCompany(e.target.checked)}
                          className="w-4 h-4 text-[#198fd9] bg-white border-[#f2f3f5] rounded focus:ring-[#198fd9]"
                        />
                        <span className="text-xs font-bold text-[#260475]">Business is a registered company</span>
                      </label>
                    </div>

                    <div className="bg-slate-50 border border-slate-200 p-4 rounded-xl space-y-1.5">
                      <p className="text-xs text-slate-800 flex items-center gap-1.5 font-semibold">
                        ℹ️ Registered Office & Company Number
                      </p>
                      <p className="text-[12px] text-slate-600 leading-relaxed">
                        If your business is a UK limited company, adding your registered office address and Companies House registration number (CRN) here ensures your receipts, invoices, and public contact details are accurate.
                      </p>
                    </div>

                    {isRegisteredCompany && (
                      <div className="space-y-4 pt-2">
                        <div>
                          <label className="block text-xs font-semibold text-[#212326] mb-1.5">Company Registration Number (CRN)</label>
                          <input
                            type="text"
                            value={companyRegistrationNumber}
                            onChange={(e) => setCompanyRegistrationNumber(e.target.value)}
                            className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                            placeholder="e.g. 12345678"
                          />
                        </div>

                        <div className="flex items-center justify-between pt-2 border-t border-[#f2f3f5]">
                          <span className="text-xs font-bold text-[#212326]">Registered Address matches Trading Address</span>
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={registeredAddressSameAsTrading}
                              onChange={(e) => setRegisteredAddressSameAsTrading(e.target.checked)}
                              className="w-4 h-4 text-[#198fd9] bg-white border-[#f2f3f5] rounded focus:ring-[#198fd9]"
                            />
                            <span className="text-xs font-bold text-[#212326]">Yes, same</span>
                          </label>
                        </div>

                        {!registeredAddressSameAsTrading && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                            <div className="md:col-span-2">
                              <label className="block text-xs font-semibold text-[#212326] mb-1.5">Registered Street Address</label>
                              <input
                                type="text"
                                value={registeredAddressStreet}
                                onChange={(e) => setRegisteredAddressStreet(e.target.value)}
                                className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                                placeholder="e.g. 456 Corporate Lane"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-semibold text-[#212326] mb-1.5">Registered City</label>
                              <input
                                type="text"
                                value={registeredAddressCity}
                                onChange={(e) => setRegisteredAddressCity(e.target.value)}
                                className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                                placeholder="e.g. Edinburgh"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-semibold text-[#212326] mb-1.5">Registered Postcode</label>
                              <input
                                type="text"
                                value={registeredAddressPostcode}
                                onChange={(e) => setRegisteredAddressPostcode(e.target.value)}
                                className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#198fd9]"
                                placeholder="e.g. EH1 1BB"
                              />
                            </div>
                          </div>
                        )}
                        {registeredAddressSameAsTrading && (
                          <p className="text-xs text-[#65bd7d] font-semibold">✓ Automatically synchronized with your Trading Address.</p>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="pt-2">
                    <button
                      type="submit"
                      disabled={isSavingAccountSettings}
                      className="awb-btn shadow-md disabled:opacity-50"
                    >
                      {isSavingAccountSettings ? 'Saving Settings...' : 'Save Account Settings'}
                    </button>
                  </div>
                </form>
              </div>
            )}

{/* Integrations Tab */}
          {activeTab === 'integrations' && <IntegrationsView />}
          {activeTab === 'telephony' && <TelephonyView />}
          {activeTab === 'whatsapp' && <WhatsAppMetaView />}
          {activeTab === 'scheduling' && <SchedulingView />}
          {activeTab === 'my-profile' && <MyProfileView />}
          {activeTab === 'openclaw-monitor' && <OpenClawMonitorView />}
            </div>
        </div>
      </main>
      </div>
    </div>
  );
}
