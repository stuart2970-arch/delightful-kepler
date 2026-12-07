import { stripCustomerFacingTags } from '@/lib/chat/strip-customer-facing-tags';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Matches the website widget assistant bubble formatting: **bold** → &lt;strong&gt;,
 * markdown links, newlines → &lt;br/&gt;. Bullet lines that start with "* " stay literal.
 */
export function formatAssistantMessageHtml(raw: string, primaryColor = '#4f46e5'): string {
  let formatted = stripCustomerFacingTags(raw)
    .replace(/\[REMAINING_TASKS:[\s\S]*?(?:\]|$)/g, '')
    .replace(/\[BOOKING_OPTIONS:[\s\S]*?(?:\]|$)/g, '')
    .replace(/\[BOOKING_OPTIONS\]/g, '')
    .replace(/\[GMAPS_OPTIONS:[\s\S]*?(?:\]|$)/g, '')
    .replace(/\[GMAPS_OPTIONS\]/g, '')
    .replace(/\[ACCOUNT_CREATED_DASHBOARD:[\s\S]*?(?:\]|$)/g, '')
    .replace(/\[ACCOUNT_CREATED_DASHBOARD\]/g, '');

  formatted = escapeHtml(formatted);
  const safePrimary = escapeHtml(primaryColor);

  formatted = formatted
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,
      `<a href="$2" target="_blank" rel="noopener noreferrer" class="font-semibold text-indigo-600 hover:underline" style="color: ${safePrimary}; text-decoration: underline;">$1</a>`,
    )
    .replace(/\n/g, '<br/>');

  return formatted;
}