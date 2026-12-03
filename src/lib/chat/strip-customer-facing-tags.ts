import { stripCalendarTags } from '@/lib/calendar/availability'
import { stripLeadTags } from '@/lib/lead-notification/tags'

/**
 * Removes structured tool and lead-notification tags before text is shown to customers
 * (widget stream, voice transcript bubbles, stored bot messages).
 */
export function stripCustomerFacingTags(text: string, options?: { trim?: boolean }): string {
  const shouldTrim = options?.trim ?? false
  let result = stripCalendarTags(text)
  result = stripLeadTags(result, { trim: false })
  return shouldTrim ? result.trim() : result
}