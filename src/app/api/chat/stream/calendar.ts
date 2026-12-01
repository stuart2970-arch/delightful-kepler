import { createClient } from '@supabase/supabase-js';
import {
  getBusy,
  createEvent,
  BusyInterval,
  StaffCalendarTarget,
} from '@/lib/calendar/provider';
import { queryStaffCalendars, type BusyLookup } from '@/lib/calendar/staff-busy';
import { calendarFallbackMessage } from '@/lib/calendar/fallback-message';
import {
  calculateAvailableSlots,
  getAvailableDays,
  getSlotsForDay,
  formatQuickDaysTag,
  formatQuickTimesTag,
  formatAvailabilitySearchWindow,
  CalculatedSlot,
  AvailableDay,
  QualifiedStaff,
  ServiceConfig,
  utcToLocalParts,
} from '@/lib/calendar/availability';
import {
  appointmentWithinSalonOpeningHours,
  normaliseOpeningHours,
  staffHoursOverrideAccepted,
} from '@/lib/opening-hours';
import { insertBookedAppointmentIfFree } from '@/lib/booking/insert-booked-appointment';
import {
  fetchOverlappingAppointments,
  resolveBusyAppointmentIntervals,
  AppointmentOverlapQueryError,
  type VerifyCalendarEvent,
} from '@/lib/booking/appointment-calendar-sync';
import { APPOINTMENT_STATUS_BOOKED } from '@/lib/booking/appointment-status';
import { hasActiveManageToken, issueManageToken } from '@/lib/booking/manage-token';
import { sendBookingConfirmationEmail } from '@/lib/booking/booking-confirmation-email';

// Helper to lazily initialize Supabase Admin
function getSupabaseAdmin() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Supabase admin environment variables are missing');
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export type AvailabilityOutcome =
  | 'ok'
  | 'service_not_found'
  | 'no_staff'
  | 'none_connected'
  | 'unreachable'
  | 'no_slots'
  | 'invalid_window'
  | 'error';

export interface AvailabilityFixture {
  service: {
    id: string;
    name: string;
    duration_minutes?: number | null;
    buffer_minutes?: number | null;
    price?: number | null;
  } | null;
  staff: Array<{
    id: string;
    name: string;
    email?: string | null;
    working_days?: unknown;
    calendar_provider?: string | null;
    google_calendar_id?: string | null;
    microsoft_calendar_id?: string | null;
  }>;
  staffServices?: Array<{ staff_id: string; custom_duration?: number | null }> | null;
  maxWeeks?: number;
  bookingUrl?: string | null;
  /** Omit to leave slot generation on staff hours only (existing callers). */
  openingHours?: unknown;
  staffHoursOverrideAccepted?: boolean;
  is24_7?: boolean;
}

export interface AvailabilityDeps {
  now?: Date;
  timeoutMs?: number;
  lookup?: BusyLookup;
  log?: (message: string) => void;
  fixture?: AvailabilityFixture;
  verifyCalendarEvent?: VerifyCalendarEvent;
}

export interface AvailabilityResult {
  text: string;
  outcome: AvailabilityOutcome;
  slots: CalculatedSlot[];
  availableDays: AvailableDay[];
  quickDaysTag: string;
  quickTimesTag?: string;
  timeSlotsTag: string;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function bookingResultKind(result: string): 'booked' | 'taken' | 'failed' {
  if (result.startsWith('Successfully booked')) return 'booked';
  if (/no longer available/i.test(result)) return 'taken';
  return 'failed';
}

function unavailable(text: string, outcome: AvailabilityOutcome): AvailabilityResult {
  return {
    text,
    outcome,
    slots: [],
    availableDays: [],
    quickDaysTag: '',
    timeSlotsTag: '',
  };
}

/**
 * Checks multi-staff availability and returns both natural text for AI/voice
 * and structured quick-link tags.
 */
export async function checkAvailability(
  tenantId: string,
  staffId: string,
  serviceId: string,
  startDateStr: string,
  endDateStr: string,
  timezone: string = 'Europe/London'
): Promise<string> {
  const data = await getAvailabilityData(tenantId, staffId, serviceId, startDateStr, endDateStr, timezone);
  return data.text;
}

/**
 * Structured availability query returning calculated slots, available days, and quick-reply markers.
 */
export async function getAvailabilityData(
  tenantId: string,
  staffId: string,
  serviceId: string,
  startDateStr: string,
  endDateStr: string,
  timezone: string = 'Europe/London',
  deps?: AvailabilityDeps
): Promise<AvailabilityResult> {
  let bookingUrl: string | null = null;
  try {
    console.log(`[Calendar] Checking availability for staff ${staffId}, service ${serviceId} from ${startDateStr} to ${endDateStr} (TZ: ${timezone})`);

    // 0. Fetch Service
    let service: AvailabilityFixture['service'] = null;
    if (deps?.fixture) {
      service = deps.fixture.service;
    } else {
      const { data, error: srvError } = await getSupabaseAdmin()
        .from('services')
        .select('id, name, duration_minutes, buffer_minutes, price')
        .eq('id', serviceId)
        .single();
      if (!srvError && data) service = data;
    }

    if (!service) {
      return unavailable('Error: Service not found.', 'service_not_found');
    }

    const serviceConfig: ServiceConfig = {
      id: service.id,
      name: service.name,
      durationMinutes: service.duration_minutes || 30,
      bufferMinutes: service.buffer_minutes || 0,
      price: service.price ?? undefined,
    };

    // 1. Enforce max advance booking window limit
    let maxWeeks = 12;
    let openingHoursRaw: unknown = undefined;
    let hoursOverrideAccepted = false;
    let is24_7 = false;
    if (deps?.fixture) {
      maxWeeks = deps.fixture.maxWeeks || 12;
      bookingUrl = deps.fixture.bookingUrl ?? null;
      if (deps.fixture.openingHours !== undefined) openingHoursRaw = deps.fixture.openingHours;
      hoursOverrideAccepted = deps.fixture.staffHoursOverrideAccepted === true;
      is24_7 = deps.fixture.is24_7 === true;
    } else {
      const { data: tenantData } = await getSupabaseAdmin()
        .from('tenants')
        .select('max_advance_weeks, booking_url, general_operating_hours, holiday_settings, is_24_7')
        .eq('id', tenantId)
        .maybeSingle();

      maxWeeks = tenantData?.max_advance_weeks || 12;
      bookingUrl = tenantData?.booking_url ?? null;
      openingHoursRaw = tenantData?.general_operating_hours ?? null;
      hoursOverrideAccepted = staffHoursOverrideAccepted(tenantData?.holiday_settings);
      is24_7 = tenantData?.is_24_7 === true;
    }
    const now = deps?.now ?? new Date();
    const maxAdvanceDate = new Date(now.getTime() + maxWeeks * 7 * 24 * 60 * 60 * 1000);

    let start = new Date(startDateStr);
    let end = new Date(endDateStr);

    if (isNaN(start.getTime())) start = now;
    if (isNaN(end.getTime())) {
      end = new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
    }

    if (start < now) start = now;
    if (end > maxAdvanceDate) end = maxAdvanceDate;

    if (start >= end) {
      return unavailable(
        `Cannot check availability: Dates must be in the future and within the next ${maxWeeks} weeks.`,
        'invalid_window'
      );
    }

    // 2. Fetch staff members
    let allStaff: AvailabilityFixture['staff'] | null = null;
    let staffServices: Array<{ staff_id: string; custom_duration?: number | null }> | null = null;
    if (deps?.fixture) {
      allStaff = deps.fixture.staff;
      staffServices = deps.fixture.staffServices ?? null;
    } else {
      const { data, error: staffError } = await getSupabaseAdmin()
        .from('staff')
        .select('*')
        .eq('tenant_id', tenantId);

      if (staffError) {
        return unavailable('Error: No staff members found or misconfigured for this business.', 'no_staff');
      }
      allStaff = data || [];

      const { data: mapping } = await getSupabaseAdmin()
        .from('staff_services')
        .select('staff_id, custom_duration')
        .eq('service_id', serviceId);
      staffServices = mapping;
    }

    if (!allStaff || allStaff.length === 0) {
      return unavailable('Error: No staff members found or misconfigured for this business.', 'no_staff');
    }

    const qualifiedStaffIds = staffServices && staffServices.length > 0
      ? staffServices.map((ss) => ss.staff_id)
      : allStaff.map((s) => s.id);

    let targetStaffList = allStaff.filter((s) => qualifiedStaffIds.includes(s.id));
    if (targetStaffList.length === 0) {
      targetStaffList = allStaff;
    }

    const isSpecificStaffRequested = staffId && !['ANY', 'ALL', 'any', 'all'].includes(staffId);
    const requestedStaff = targetStaffList.find((s) => s.id === staffId);

    // 3. Query every staff calendar at once. A failed calendar is excluded, never treated as free.
    const staffTargets: StaffCalendarTarget[] = targetStaffList.map((staffMember) => ({
      id: staffMember.id,
      name: staffMember.name,
      email: staffMember.email ?? undefined,
      calendar_provider: staffMember.calendar_provider ?? undefined,
      google_calendar_id: staffMember.google_calendar_id ?? undefined,
      microsoft_calendar_id: staffMember.microsoft_calendar_id ?? undefined,
    }));

    const calendarQuery = await queryStaffCalendars({
      tenantId,
      staff: staffTargets,
      startUtc: start,
      endUtc: end,
      timeoutMs: deps?.timeoutMs,
      lookup: deps?.lookup ?? getBusy,
      log: deps?.log,
    });

    if (calendarQuery.succeeded.length === 0) {
      const allDisconnected = calendarQuery.failed.length > 0
        && calendarQuery.failed.every((failure) => failure.reason === 'not_connected');
      const kind = allDisconnected ? 'none_connected' : 'unreachable';
      return unavailable(calendarFallbackMessage(kind, bookingUrl), kind);
    }

    const succeededIds = new Set(calendarQuery.succeeded.map((hit) => hit.staff.id));
    const reachableStaff = targetStaffList.filter((member) => succeededIds.has(member.id));
    const busyMap = new Map<string, BusyInterval[]>();
    for (const hit of calendarQuery.succeeded) {
      busyMap.set(hit.staff.id, [...hit.busy]);
    }

    // Internal appointments are not on the external calendar until the event
    // exists. Without this, a refused slot is offered again.
    if (!deps?.fixture && succeededIds.size > 0) {
      const admin = getSupabaseAdmin();
      const staffById = new Map<string, StaffCalendarTarget>();
      for (const member of reachableStaff) {
        staffById.set(member.id, {
          id: member.id,
          name: member.name,
          email: member.email ?? undefined,
          calendar_provider: member.calendar_provider ?? undefined,
          google_calendar_id: member.google_calendar_id ?? undefined,
          microsoft_calendar_id: member.microsoft_calendar_id ?? undefined,
        });
      }
      try {
        const overlappingRows = await fetchOverlappingAppointments(
          admin,
          tenantId,
          start,
          end,
          [...succeededIds],
        );
        const busyIntervals = await resolveBusyAppointmentIntervals({
          admin,
          tenantId,
          staffById,
          windowStart: start,
          windowEnd: end,
          rows: overlappingRows,
          verify: deps?.verifyCalendarEvent,
        });
        for (const appt of busyIntervals) {
          if (!appt.staff_id || !appt.start_time || !appt.end_time) continue;
          const list = busyMap.get(appt.staff_id) || [];
          list.push({ start: new Date(appt.start_time), end: new Date(appt.end_time) });
          busyMap.set(appt.staff_id, list);
        }
      } catch (err) {
        if (err instanceof AppointmentOverlapQueryError) {
          for (const staffId of succeededIds) {
            busyMap.set(staffId, [{ start, end }]);
          }
        } else {
          throw err;
        }
      }
    }

    const failedRequested = isSpecificStaffRequested
      ? calendarQuery.failed.find((failure) => failure.staff.id === staffId)
      : undefined;

    // 4. Transform qualified staff for pure calculation. Only calendars that answered are included.
    const qualifiedList: QualifiedStaff[] = reachableStaff.map((s) => {
      const mapping = staffServices?.find((ss) => ss.staff_id === s.id);
      return {
        id: s.id,
        name: s.name,
        schedule: s.working_days as QualifiedStaff['schedule'],
        customDuration: mapping?.custom_duration ?? undefined,
        calendar_provider: s.calendar_provider ?? undefined,
        google_calendar_id: s.google_calendar_id ?? undefined,
        microsoft_calendar_id: s.microsoft_calendar_id ?? undefined,
      };
    });

    // 5. Calculate available slots using pure engine
    const slots = calculateAvailableSlots({
      staffList: qualifiedList,
      busyMap,
      service: serviceConfig,
      startDateUtc: start,
      endDateUtc: end,
      maxAdvanceWeeks: maxWeeks,
      nowUtc: now,
      timeZone: timezone,
      ...(openingHoursRaw !== undefined && openingHoursRaw !== null
        ? { openingHours: normaliseOpeningHours(openingHoursRaw) }
        : {}),
      staffHoursOverrideAccepted: hoursOverrideAccepted,
      is24_7,
    });

    if (slots.length === 0) {
      const windowLabel = formatAvailabilitySearchWindow(start, end, timezone);
      return unavailable(
        `No available slots found for "${service.name}" for ${windowLabel}.`,
        'no_slots'
      );
    }

    const availableDays = getAvailableDays(slots);
    const quickDaysTag = formatQuickDaysTag(serviceId, staffId || 'ANY', availableDays);

    // Build time slots JSON for legacy [TIME_SLOTS] support
    const timeSlotsMap: Record<string, string[]> = {};
    for (const s of slots) {
      if (!timeSlotsMap[s.date]) timeSlotsMap[s.date] = [];
      if (!timeSlotsMap[s.date].includes(s.time)) {
        timeSlotsMap[s.date].push(s.time);
      }
    }
    const timeSlotsTag = `[TIME_SLOTS: ${JSON.stringify(timeSlotsMap)}]`;

    // If slots span only 1 day, also prepare quick times tag
    let quickTimesTag: string | undefined;
    if (availableDays.length === 1) {
      const daySlots = getSlotsForDay(slots, availableDays[0].date);
      quickTimesTag = formatQuickTimesTag(availableDays[0].date, serviceId, daySlots);
    }

    // 6. Build text breakdown for AI/voice
    const outputLines: string[] = [];
    if (failedRequested) {
      const missedName = failedRequested.staff.name || 'that colleague';
      outputLines.push(`I couldn't check ${missedName}'s calendar, so none of their times are offered.`);
    }
    outputLines.push(`Availability Breakdown for "${service.name}":\n`);

    if (isSpecificStaffRequested && requestedStaff) {
      const requestedSlots = slots.filter((s) => s.staffId === requestedStaff.id);
      if (requestedSlots.length > 0) {
        outputLines.push(`Requested Staff Member: ${requestedStaff.name} (ID: ${requestedStaff.id}):`);
        outputLines.push(
          requestedSlots.slice(0, 10).map((s) => `- ${s.displayDate} at ${s.time}`).join('\n')
        );
      } else if (failedRequested) {
        outputLines.push(`Requested Staff Member: ${requestedStaff.name} (ID: ${requestedStaff.id}) could not be checked, so their times are not offered.`);
      } else {
        outputLines.push(`Requested Staff Member: ${requestedStaff.name} (ID: ${requestedStaff.id}) has NO available slots in this timeframe.`);
      }

      const altSlots = slots.filter((s) => s.staffId !== requestedStaff.id);
      if (altSlots.length > 0) {
        outputLines.push(`\nALTERNATIVE QUALIFIED STAFF MEMBERS AVAILABLE FOR THIS SERVICE:`);
        const groupedAlt = new Map<string, CalculatedSlot[]>();
        for (const s of altSlots) {
          if (!groupedAlt.has(s.staffName)) groupedAlt.set(s.staffName, []);
          groupedAlt.get(s.staffName)!.push(s);
        }
        for (const [staffName, sList] of groupedAlt.entries()) {
          outputLines.push(`- ${staffName}:`);
          outputLines.push(sList.slice(0, 10).map((s) => `  * ${s.displayDate} at ${s.time}`).join('\n'));
        }
      }
    } else {
      outputLines.push(`Available Days and Times:`);
      for (const day of availableDays) {
        const dSlots = getSlotsForDay(slots, day.date);
        outputLines.push(`- ${day.displayDate}: ${dSlots.slice(0, 8).map((s) => s.time).join(', ')}`);
      }
    }

    // Append structured tags
    outputLines.push(`\n${quickDaysTag}`);
    if (quickTimesTag) {
      outputLines.push(quickTimesTag);
    }
    outputLines.push(timeSlotsTag);

    return {
      text: outputLines.join('\n'),
      outcome: 'ok',
      slots,
      availableDays,
      quickDaysTag,
      quickTimesTag,
      timeSlotsTag,
    };
  } catch (error: any) {
    console.error('[Calendar] Error checking availability:', error);
    return unavailable(calendarFallbackMessage('unreachable', bookingUrl), 'unreachable');
  }
}

/**
 * Books an appointment in Google or Microsoft Calendar and records it in `appointments`.
 * Idempotent per session + slot to prevent double-booking.
 */
export async function bookMeeting(
  tenantId: string,
  staffId: string,
  serviceId: string,
  customerName: string,
  customerEmail: string,
  customerPhone: string,
  startTimeStr: string,
  endTimeStr: string,
  timezone: string = 'Europe/London'
): Promise<string> {
  try {
    console.log(`[Calendar] Booking meeting for ${customerName} with staff ${staffId} for service ${serviceId} at ${startTimeStr} (TZ: ${timezone})`);

    const startUtc = new Date(startTimeStr);
    let endUtc = new Date(endTimeStr);

    if (isNaN(startUtc.getTime())) {
      return 'Error: Invalid appointment start time.';
    }

    // Fetch Staff Details. Quick-links pass a staff id. A model tool call may pass the colleague's name.
    const admin = getSupabaseAdmin();
    let staff: { id: string; name?: string; email?: string; calendar_provider?: string; google_calendar_id?: string; microsoft_calendar_id?: string } | null = null;
    let staffError: { message: string } | null = null;
    if (isUuid(staffId)) {
      const byId = await admin
        .from('staff')
        .select('*')
        .eq('id', staffId)
        .eq('tenant_id', tenantId)
        .maybeSingle();
      staff = byId.data;
      staffError = byId.error;
    }
    if (!staff && !staffError) {
      const { data: staffByName } = await admin
        .from('staff')
        .select('*')
        .eq('tenant_id', tenantId)
        .ilike('name', staffId.trim())
        .limit(2);
      if (staffByName && staffByName.length === 1) staff = staffByName[0];
    }

    if (staffError || !staff) {
      return 'Error: Staff member not found.';
    }

    // Fetch Service details. Id first, then a unique service name.
    const serviceSelect = 'id, name, duration_minutes, buffer_minutes';
    let service: { id: string; name: string; duration_minutes: number | null; buffer_minutes?: number | null } | null = null;
    if (isUuid(serviceId)) {
      const byId = await admin
        .from('services')
        .select(serviceSelect)
        .eq('id', serviceId)
        .eq('tenant_id', tenantId)
        .maybeSingle();
      service = byId.data;
    }
    if (!service) {
      const byName = await admin
        .from('services')
        .select(serviceSelect)
        .eq('tenant_id', tenantId)
        .ilike('name', serviceId.trim())
        .limit(2);
      if (byName.data && byName.data.length === 1) service = byName.data[0];
    }
    if (!service) {
      return 'Error: Service not found.';
    }
    const serviceName = service.name;
    const durationMins = service.duration_minutes || 30;
    const resolvedStaffId = staff.id as string;
    const resolvedServiceId = service.id;

    if (isNaN(endUtc.getTime()) || endUtc <= startUtc) {
      endUtc = new Date(startUtc.getTime() + durationMins * 60 * 1000);
    }

    const { data: tenantHoursRow } = await admin
      .from('tenants')
      .select('general_operating_hours, is_24_7, holiday_settings')
      .eq('id', tenantId)
      .maybeSingle();
    const openingView = normaliseOpeningHours(tenantHoursRow?.general_operating_hours);
    const startParts = utcToLocalParts(startUtc, timezone);
    const endParts = utcToLocalParts(endUtc, timezone);
    if (
      !appointmentWithinSalonOpeningHours(startParts, endParts, openingView, {
        is24_7: tenantHoursRow?.is_24_7 === true,
        staffOverride: staffHoursOverrideAccepted(tenantHoursRow?.holiday_settings),
      })
    ) {
      return 'Error: That time is outside our opening hours. Please choose another time.';
    }

    // 1. Idempotency Check: if this customer already has an appointment booked for this exact slot
    const { data: existingAppt } = await getSupabaseAdmin()
      .from('appointments')
      .select('id, google_event_id, start_time')
      .eq('tenant_id', tenantId)
      .eq('staff_id', resolvedStaffId)
      .eq('status', APPOINTMENT_STATUS_BOOKED)
      .eq('customer_email', customerEmail.trim().toLowerCase())
      .gte('start_time', new Date(startUtc.getTime() - 1000).toISOString())
      .lte('start_time', new Date(startUtc.getTime() + 1000).toISOString())
      .maybeSingle();

    if (existingAppt) {
      console.log(`[Calendar] Idempotent booking hit for appointment ${existingAppt.id}`);
      return `Successfully booked appointment. Confirmation sent to ${customerEmail}.`;
    }

    const staffTarget: StaffCalendarTarget = {
      id: staff.id,
      name: staff.name,
      email: staff.email,
      calendar_provider: staff.calendar_provider,
      google_calendar_id: staff.google_calendar_id,
      microsoft_calendar_id: staff.microsoft_calendar_id,
    };

    // 2. Re-check Free/Busy status right before booking to prevent race conditions
    // Check internal appointments table (excluding any booking by the same customer)
    const customerNorm = customerEmail.trim().toLowerCase();
    let blocking: Awaited<ReturnType<typeof resolveBusyAppointmentIntervals>> = [];
    try {
      const overlappingRows = await fetchOverlappingAppointments(
        admin,
        tenantId,
        startUtc,
        endUtc,
        [resolvedStaffId],
      );
      const othersOverlap = overlappingRows.filter(
        (row) => String(row.customer_email || '').trim().toLowerCase() !== customerNorm,
      );
      const staffById = new Map<string, StaffCalendarTarget>([[staff.id, staffTarget]]);
      blocking = await resolveBusyAppointmentIntervals({
        admin,
        tenantId,
        staffById,
        windowStart: startUtc,
        windowEnd: endUtc,
        rows: othersOverlap,
      });
    } catch (err) {
      if (err instanceof AppointmentOverlapQueryError) {
        console.warn('[Calendar] Overlap query failed during booking; treating slot as busy.');
        return `Error: That time slot is no longer available. Please choose another time.`;
      }
      throw err;
    }

    if (blocking.length > 0) {
      console.warn(`[Calendar] Race condition: slot ${startTimeStr} was taken in appointments table before booking confirmation.`);
      return `Error: That time slot is no longer available. Please choose another time.`;
    }

    try {
      const busyIntervals = await getBusy(tenantId, staffTarget, startUtc, endUtc);
      const isTaken = busyIntervals.some(
        (busy) => startUtc < busy.end && endUtc > busy.start
      );

      if (isTaken) {
        console.warn(`[Calendar] Race condition: slot ${startTimeStr} was taken before booking confirmation.`);
        return `Error: That time slot is no longer available. Please choose another time.`;
      }
    } catch (busyErr: unknown) {
      const message = busyErr instanceof Error ? busyErr.message : String(busyErr);
      console.warn('[Calendar] Free/busy verification failed; treating slot as busy:', message);
      return 'Error: That time slot is no longer available. Please choose another time.';
    }

    // 3. Create event in connected Google or Microsoft Calendar.
    // A write failure must not be reported as "slot taken": the free/busy
    // re-check above already passed, so the rota row is still saved.
    let eventResult: { id: string; provider?: string } | null = null;
    try {
      eventResult = await withTimeout(
        createEvent(tenantId, staffTarget, {
          tenantId,
          summary: `[StyleFlo] ${serviceName} - ${customerName}`,
          description: `Customer Name: ${customerName}\nEmail: ${customerEmail}\nPhone: ${customerPhone}\nService: ${serviceName}\nStaff: ${staff.name}\n\nBooked via StyleFlo AI`,
          startTime: startUtc.toISOString(),
          endTime: endUtc.toISOString(),
          attendeeEmail: customerEmail,
          attendeeName: customerName,
          attendeePhone: customerPhone,
          calendarId: staff.google_calendar_id || staff.microsoft_calendar_id,
        }),
        8000,
        'Calendar write timed out',
      );
    } catch (eventErr: any) {
      console.error('[Calendar] Event create failed; saving the appointment locally:', eventErr?.message || eventErr);
    }

    const googleEventId = eventResult?.provider === 'microsoft' ? null : eventResult?.id || null;
    const microsoftEventId = eventResult?.provider === 'microsoft' ? eventResult.id : null;

    const atomicInsert = await insertBookedAppointmentIfFree(admin, {
      tenant_id: tenantId,
      staff_id: resolvedStaffId,
      service_id: resolvedServiceId,
      customer_name: customerName,
      customer_email: customerEmail.trim().toLowerCase(),
      customer_phone: customerPhone,
      start_time: startUtc.toISOString(),
      end_time: endUtc.toISOString(),
      google_event_id: googleEventId,
      microsoft_event_id: microsoftEventId,
    });

    if (!atomicInsert.ok) {
      if (atomicInsert.reason === 'overlap') {
        return 'Error: That time slot is no longer available. Please choose another time.';
      }
      return 'Booking could not be saved. Please try again.';
    }

    const appointmentId = atomicInsert.appointmentId;
    let manageTokenRaw: string | null = null;
    try {
      const issued = await issueManageToken(appointmentId);
      manageTokenRaw = issued.rawToken;
    } catch (tokenErr: unknown) {
      const message = tokenErr instanceof Error ? tokenErr.message : String(tokenErr);
      console.warn('[Calendar] Manage token issue failed; sending confirmation without manage link:', message);
    }

    // 5. Send confirmation email (with manage link when token issued)
    try {
      const { data: tenantRow } = await getSupabaseAdmin()
        .from('tenants')
        .select('company_name')
        .eq('id', tenantId)
        .maybeSingle();
      const formattedStart = startUtc.toLocaleString('en-GB', { timeZone: timezone });
      await sendBookingConfirmationEmail({
        customerName,
        customerEmail,
        serviceName,
        staffName: staff.name || 'Colleague',
        formattedStart,
        manageToken: manageTokenRaw,
        businessName: tenantRow?.company_name,
        tenantId,
      });
      console.log(`[Calendar] Sent confirmation to ${customerEmail}${manageTokenRaw ? ' (with manage link)' : ''}`);
    } catch (mgErr: unknown) {
      const message = mgErr instanceof Error ? mgErr.message : String(mgErr);
      console.warn('[Calendar] Exception sending confirmation email:', message);
    }

    return `Successfully booked appointment. Confirmation sent to ${customerEmail}.`;
  } catch (error: any) {
    console.error('[Calendar] Error booking meeting:', error);
    return `Failed to book meeting: ${error.message}`;
  }
}

/**
 * Looks up future appointments for a customer.
 */
function digitsOnly(phone: string): string {
  return phone.replace(/\D/g, '');
}

export async function lookupAppointments(
  tenantId: string,
  customerEmail: string,
  customerPhone: string,
  timezone: string = 'Europe/London'
) {
  try {
    const emailNorm = customerEmail.trim().toLowerCase();
    const phoneDigits = digitsOnly(customerPhone);

    const now = new Date().toISOString();
    const { data: appointments, error } = await getSupabaseAdmin()
      .from('appointments')
      .select('id, start_time, customer_phone, staff(name), services(name)')
      .eq('tenant_id', tenantId)
      .eq('status', APPOINTMENT_STATUS_BOOKED)
      .ilike('customer_email', emailNorm)
      .gte('start_time', now)
      .order('start_time', { ascending: true });

    if (error) throw error;

    const filtered = (appointments || []).filter((appt) => {
      if (!phoneDigits || phoneDigits.length < 7) return true;
      const stored = digitsOnly(String(appt.customer_phone || ''));
      if (!stored) return true;
      return stored.endsWith(phoneDigits.slice(-7)) || phoneDigits.endsWith(stored.slice(-7));
    });

    if (filtered.length === 0) {
      return 'No upcoming appointments found for those details.';
    }

    const validAppointments: string[] = [];
    const manageLinks: string[] = [];
  let remindExistingEmailLink = false;
    for (const appt of filtered) {
      const displayTime = new Date(appt.start_time).toLocaleString('en-GB', {
        timeZone: timezone,
        dateStyle: 'full',
        timeStyle: 'short',
      });
      const svc = appt.services as { name?: string } | { name?: string }[] | null;
      const stf = appt.staff as { name?: string } | { name?: string }[] | null;
      const serviceName = Array.isArray(svc) ? svc[0]?.name : svc?.name;
      const staffName = Array.isArray(stf) ? stf[0]?.name : stf?.name;
      validAppointments.push(
        `- ${serviceName || 'Appointment'} with ${staffName || 'Colleague'} on ${displayTime} (ref: ${appt.id})`,
      );
      const apptId = appt.id as string;
      if (await hasActiveManageToken(apptId)) {
        remindExistingEmailLink = true;
        continue;
      }
      try {
        const issued = await issueManageToken(apptId, { replaceExisting: false });
        manageLinks.push(issued.manageUrl);
      } catch {
        remindExistingEmailLink = true;
      }
    }

    let output = `Found ${validAppointments.length} upcoming appointment(s):\n${validAppointments.join('\n')}`;
    if (manageLinks.length > 0) {
      output += `\n\nThe customer can cancel or reschedule using their secure manage link(s):\n${manageLinks.join('\n')}`;
      output += '\nPolitely share the manage link in your reply (do not read token hashes aloud on voice).';
    } else if (remindExistingEmailLink) {
      output += '\n\nA manage link was already sent in the customer\'s confirmation email. Ask them to use that link to cancel or reschedule (do not issue a new link).';
    }
    return output;
  } catch (error: unknown) {
    console.error('[Calendar] Error looking up appointments:', error);
    return `Error: Failed to look up appointments.`;
  }
}
