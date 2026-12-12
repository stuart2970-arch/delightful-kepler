import { create } from 'zustand';

export interface Chatbot {
  id: string;
  name: string;
  primary_color: string;
  voice_enabled?: boolean;
  vapi_public_key?: string;
  vapi_assistant_id?: string;
  configuration_json: {
    welcome_message?: string;
    suggested_prompts?: string[];
    agent_name?: string;
    agent_role?: string;
    agent_avatar_url?: string;
    branding_html?: string;
    branding_url?: string;
    ordered_service_ids?: string[];
    admin_email?: string;
    chatbot_rules?: string[] | string;
  };
  created_at: string;
}

export interface Conversation {
  id: string;
  chatbot_id: string;
  user_session_id: string;
  created_at: string;
  is_voice_call?: boolean;
  is_phone_call?: boolean;
  caller_phone_number?: string;
  caller_number?: string | null;
  channel?: 'web_chat' | 'web_voice' | 'phone' | string | null;
  resulted_in_booking?: boolean;
  recording_url?: string;
  transcript?: string;
  configuration_json?: {
    sms_reply_blocked_runout?: boolean;
    [key: string]: unknown;
  };
}

export interface Message {
  id: string;
  sender_type: 'user' | 'bot';
  text_content: string;
  created_at: string;
}

export interface Metrics {
  chatbotsCount: number;
  chunksCount: number;
  sessionsCount: number;
  messagesCount: number;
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

export interface BusinessDailySchedule {
  unavailable: boolean;
  hours: { start: string, end: string } | null;
}

export type BusinessWeeklySchedule = {
  weekCommencingDate: string; // YYYY-MM-DD format (Monday's date)
  monday: BusinessDailySchedule;
  tuesday: BusinessDailySchedule;
  wednesday: BusinessDailySchedule;
  thursday: BusinessDailySchedule;
  friday: BusinessDailySchedule;
  saturday: BusinessDailySchedule;
  sunday: BusinessDailySchedule;
};

export type ActiveTab = 'chatbots' | 'crawler' | 'conversations' | 'scheduling' | 'integrations' | 'telephony' | 'settings' | 'billing' | 'account' | 'superadmin_voices' | 'my-profile' | 'analytics' | 'openclaw-monitor' | 'whatsapp';

export interface Staff {
  id: string;
  tenant_id?: string;
  chatbot_id?: string;
  name: string;
  role?: string;
  email?: string;
  calendar_provider: 'google' | 'microsoft';
  microsoft_calendar_id?: string | null;
  google_calendar_id?: string | null;
  working_days?: any;
  image_url?: string | null;
  specialist_product?: string | null;
  bio?: string | null;
  created_at?: string;
}

export interface Appointment {
  id: string;
  tenant_id?: string;
  chatbot_id?: string;
  staff_id?: string | null;
  service_id?: string | null;
  customer_name?: string;
  customer_email?: string;
  customer_phone?: string;
  start_time: string;
  end_time: string;
  status?: string;
  google_event_id?: string | null;
  microsoft_event_id?: string | null;
  created_at?: string;
}

export interface BillingData {
  planTier: string;
  entitlements: Array<{ feature_id: string; limit_value: number | null; features?: { name: string; is_metered: boolean } }>;
  usage: { chunks: number; messages: number };
  knowledgeItemsLimit?: number;
  addons: Array<{ id: string; addon_catalog_id: string; name: string; category: string; monthly_price_pence: number; included_voice_minutes: number; included_sms: number; included_messages: number; included_data_chunks: number; quantity?: number; is_active: boolean; activated_at: string }>;
  channelFlags: { has_landline: boolean; has_mobile: boolean; has_whatsapp: boolean; has_google_calendar?: boolean; has_microsoft_calendar?: boolean };
  rolloverUsage: { voice_minutes_allocated: number; voice_minutes_consumed: number; voice_minutes_remaining: number; sms_allocated: number; sms_consumed: number; sms_remaining: number };
  thresholds: Array<{ featureId: string; featureName: string; percentUsed: number; currentUsage: number; limit: number; alertLevel?: 'warning' | 'limit'; upgradeAction?: 'addon' | 'plan'; upgradeCategory: string; upgradeAddonId: string; upgradeAddonName: string; upgradePricePence: number }>;
  catalog?: any[];
  foundationMonthlyPrice?: number | null;
}

export interface DashboardState {
  // User/Tenant Data
  tenantId: string;
  tenantName: string;
  userEmail: string;
  userName: string;
  isSuperAdmin: boolean;
  role: 'owner' | 'admin' | 'member';
  setRole: (role: 'owner' | 'admin' | 'member') => void;
  myStaffRecord: any;
  setMyStaffRecord: (staff: any) => void;
  
  // Navigation
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  isMobileMenuOpen: boolean;
  setIsMobileMenuOpen: (isOpen: boolean) => void;

  // Entities
  chatbots: Chatbot[];
  setChatbots: (chatbots: Chatbot[]) => void;
  conversations: Conversation[];
  setConversations: (convos: Conversation[]) => void;
  metrics: Metrics;
  setMetrics: (metrics: Metrics) => void;
  services: any[];
  setServices: (services: any[]) => void;
  staff: any[];
  setStaff: (staff: any[]) => void;
  appointments: any[];
  setAppointments: (appointments: any[]) => void;
  isGoogleConnected: boolean;
  setIsGoogleConnected: (connected: boolean) => void;
  googleConnectedEmail: string | null;
  setGoogleConnectedEmail: (email: string | null) => void;
  hasGoogleCalendarAddon: boolean;
  setHasGoogleCalendarAddon: (hasAddon: boolean) => void;
  isMicrosoftConnected: boolean;
  setIsMicrosoftConnected: (connected: boolean) => void;
  microsoftConnectedEmail: string | null;
  setMicrosoftConnectedEmail: (email: string | null) => void;
  hasMicrosoftCalendarAddon: boolean;
  setHasMicrosoftCalendarAddon: (hasAddon: boolean) => void;

  // Billing & Superadmin
  billingData: BillingData | null;
  superadminData: any;

  // Account Settings Context
  domain: string;
  setDomain: (domain: string) => void;
  businessAddress: string;
  setBusinessAddress: (address: string) => void;
  postcode: string;
  setPostcode: (postcode: string) => void;
  twilioShadowNumber: string | null;
  setTwilioShadowNumber: (number: string | null) => void;
  twilioMobileNumber: string | null;
  setTwilioMobileNumber: (number: string | null) => void;

  // New Address Profile Fields
  tradingAddressStreet: string;
  setTradingAddressStreet: (street: string) => void;
  tradingAddressCity: string;
  setTradingAddressCity: (city: string) => void;
  tradingAddressPostcode: string;
  setTradingAddressPostcode: (postcode: string) => void;
  tradingAddressPhone: string;
  setTradingAddressPhone: (phone: string) => void;

  companyRegistrationNumber: string;
  setCompanyRegistrationNumber: (number: string) => void;
  registeredAddressStreet: string;
  setRegisteredAddressStreet: (street: string) => void;
  registeredAddressCity: string;
  setRegisteredAddressCity: (city: string) => void;
  registeredAddressPostcode: string;
  setRegisteredAddressPostcode: (postcode: string) => void;

  isRegisteredCompany: boolean;
  setIsRegisteredCompany: (isRegistered: boolean) => void;
  registeredAddressSameAsTrading: boolean;
  setRegisteredAddressSameAsTrading: (same: boolean) => void;
  rwgAddressSameAsTrading: boolean;
  setRwgAddressSameAsTrading: (same: boolean) => void;

  // RWG & Scheduling Context
  /** Server-supplied STYL-416 visibility. Default off. */
  rwgUiEnabled: boolean;
  setRwgUiEnabled: (enabled: boolean) => void;
  rwgConfig: any;
  setRwgConfig: (config: any) => void;
  bookingMode: string;
  setBookingMode: (mode: string) => void;
  bookingUrl: string;
  setBookingUrl: (url: string) => void;
  
  // Calendar Policy & Operating Hours Context
  generalOperatingHours: any;
  setGeneralOperatingHours: (hours: any) => void;
  flexibleBreaks: boolean;
  setFlexibleBreaks: (flexible: boolean) => void;
  is247: boolean;
  setIs247: (is247: boolean) => void;
  openPublicHolidays: boolean;
  setOpenPublicHolidays: (open: boolean) => void;
  maxAdvanceWeeks: number;
  setMaxAdvanceWeeks: (weeks: number) => void;
  operatingHoursOverrides: any[];
  setOperatingHoursOverrides: (overrides: any[]) => void;
  holidaySettings: any;
  setHolidaySettings: (settings: any) => void;

  // Initialization
  initialize: (data: Partial<DashboardState>) => void;
}

export const useDashboardStore = create<DashboardState>((set) => ({
  tenantId: '',
  tenantName: '',
  userEmail: '',
  userName: '',
  isSuperAdmin: false,
  role: 'owner',
  setRole: (role) => set({ role }),
  myStaffRecord: null,
  setMyStaffRecord: (myStaffRecord) => set({ myStaffRecord }),
  
  businessAddress: '',
  setBusinessAddress: (addr) => set({ businessAddress: addr }),
  postcode: '',
  setPostcode: (postcode) => set({ postcode }),
  
  tradingAddressStreet: '',
  setTradingAddressStreet: (tradingAddressStreet) => set({ tradingAddressStreet }),
  tradingAddressCity: '',
  setTradingAddressCity: (tradingAddressCity) => set({ tradingAddressCity }),
  tradingAddressPostcode: '',
  setTradingAddressPostcode: (tradingAddressPostcode) => set({ tradingAddressPostcode }),
  tradingAddressPhone: '',
  setTradingAddressPhone: (tradingAddressPhone) => set({ tradingAddressPhone }),

  companyRegistrationNumber: '',
  setCompanyRegistrationNumber: (companyRegistrationNumber) => set({ companyRegistrationNumber }),
  registeredAddressStreet: '',
  setRegisteredAddressStreet: (registeredAddressStreet) => set({ registeredAddressStreet }),
  registeredAddressCity: '',
  setRegisteredAddressCity: (registeredAddressCity) => set({ registeredAddressCity }),
  registeredAddressPostcode: '',
  setRegisteredAddressPostcode: (registeredAddressPostcode) => set({ registeredAddressPostcode }),

  isRegisteredCompany: false,
  setIsRegisteredCompany: (isRegisteredCompany) => set({ isRegisteredCompany }),
  registeredAddressSameAsTrading: true,
  setRegisteredAddressSameAsTrading: (registeredAddressSameAsTrading) => set({ registeredAddressSameAsTrading }),
  rwgAddressSameAsTrading: true,
  setRwgAddressSameAsTrading: (rwgAddressSameAsTrading) => set({ rwgAddressSameAsTrading }),

  activeTab: 'chatbots',
  setActiveTab: (tab) => set({ activeTab: tab }),
  isMobileMenuOpen: false,
  setIsMobileMenuOpen: (isOpen) => set({ isMobileMenuOpen: isOpen }),

  chatbots: [],
  setChatbots: (chatbots) => set({ chatbots }),
  conversations: [],
  setConversations: (conversations) => set({ conversations }),
  metrics: { chatbotsCount: 0, chunksCount: 0, sessionsCount: 0, messagesCount: 0 },
  setMetrics: (metrics) => set({ metrics }),
  services: [],
  setServices: (services) => set({ services }),
  staff: [],
  setStaff: (staff) => set({ staff }),
  appointments: [],
  setAppointments: (appointments) => set({ appointments }),
  isGoogleConnected: false,
  setIsGoogleConnected: (isGoogleConnected) => set({ isGoogleConnected }),
  googleConnectedEmail: null,
  setGoogleConnectedEmail: (googleConnectedEmail) => set({ googleConnectedEmail }),
  hasGoogleCalendarAddon: false,
  setHasGoogleCalendarAddon: (hasGoogleCalendarAddon) => set({ hasGoogleCalendarAddon }),
  isMicrosoftConnected: false,
  setIsMicrosoftConnected: (isMicrosoftConnected) => set({ isMicrosoftConnected }),
  microsoftConnectedEmail: null,
  setMicrosoftConnectedEmail: (microsoftConnectedEmail) => set({ microsoftConnectedEmail }),
  hasMicrosoftCalendarAddon: false,
  setHasMicrosoftCalendarAddon: (hasMicrosoftCalendarAddon) => set({ hasMicrosoftCalendarAddon }),

  billingData: {
    planTier: 'free',
    entitlements: [],
    usage: { chunks: 0, messages: 0 },
    addons: [],
    channelFlags: { has_landline: false, has_mobile: false, has_whatsapp: false, has_google_calendar: false, has_microsoft_calendar: false },
    rolloverUsage: { voice_minutes_allocated: 0, voice_minutes_consumed: 0, voice_minutes_remaining: 0, sms_allocated: 0, sms_consumed: 0, sms_remaining: 0 },
    thresholds: []
  },
  superadminData: null,

  domain: '',
  setDomain: (domain) => set({ domain }),
  twilioShadowNumber: null,
  setTwilioShadowNumber: (number) => set({ twilioShadowNumber: number }),
  twilioMobileNumber: null,
  setTwilioMobileNumber: (number) => set({ twilioMobileNumber: number }),
  rwgUiEnabled: false,
  setRwgUiEnabled: (rwgUiEnabled) => set({ rwgUiEnabled }),
  rwgConfig: {},
  setRwgConfig: (rwgConfig) => set({ rwgConfig }),
  bookingMode: 'single_calendar',
  setBookingMode: (mode) => set({ bookingMode: mode }),
  bookingUrl: '',
  setBookingUrl: (url) => set({ bookingUrl: url }),
  generalOperatingHours: {},
  setGeneralOperatingHours: (hours) => set({ generalOperatingHours: hours }),
  flexibleBreaks: true,
  setFlexibleBreaks: (flexibleBreaks) => set({ flexibleBreaks }),
  is247: false,
  setIs247: (is247) => set({ is247 }),
  openPublicHolidays: false,
  setOpenPublicHolidays: (openPublicHolidays) => set({ openPublicHolidays }),
  maxAdvanceWeeks: 12,
  setMaxAdvanceWeeks: (maxAdvanceWeeks) => set({ maxAdvanceWeeks }),
  operatingHoursOverrides: [],
  setOperatingHoursOverrides: (overrides) => set({ operatingHoursOverrides: overrides }),
  holidaySettings: {},
  setHolidaySettings: (settings) => set({ holidaySettings: settings }),

  initialize: (data) => set((state) => ({ ...state, ...data })),
}));

export const useStore = useDashboardStore;
