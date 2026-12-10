import { bookingResultKind } from '@/app/api/chat/stream/calendar';
import { utcToLocalParts } from '@/lib/calendar/availability';
import { formatBookingConfirmation } from '@/lib/chat/stream-reply';

type NamedRow = { id: string; name?: string | null };

export function voiceBookingConfirmationSpeech(args: {
  toolResult: string;
  staffId: string;
  serviceId: string;
  slotStart: string;
  custEmail: string;
  timezone: string;
  services: NamedRow[];
  staff: NamedRow[];
}): string | null {
  if (bookingResultKind(args.toolResult) !== 'booked') return null;
  const parts = utcToLocalParts(new Date(args.slotStart), args.timezone);
  const svc = args.services.find((s) => s.id === args.serviceId);
  const staffMember = args.staff.find((s) => s.id === args.staffId);
  return formatBookingConfirmation({
    service: svc?.name?.trim() || 'appointment',
    staff: staffMember?.name,
    displayDate: parts.displayDate,
    time: parts.timeStr,
    email: args.custEmail,
  });
}