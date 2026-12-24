import { test, expect } from '@playwright/test';
import {
  META_MESSAGING_COMING_SOON_LABEL,
  metaMessagingChannelBadgeLabel,
  resolveWhatsAppConnectionState,
} from '@/lib/channels/meta-messaging-status';

test.describe('Meta messaging WhatsApp entitlement badges', () => {
  test('entitled and disconnected WhatsApp is ready to connect, not Coming soon', () => {
    const state = resolveWhatsAppConnectionState({
      isConnected: false,
      isVerifying: false,
      hasWhatsApp: true,
    });
    expect(state).toBe('ready');
    expect(metaMessagingChannelBadgeLabel('whatsapp', state)).toBe('Not connected');
    expect(metaMessagingChannelBadgeLabel('whatsapp', state)).not.toBe(META_MESSAGING_COMING_SOON_LABEL);
  });

  test('unentitled and disconnected WhatsApp stays Coming soon', () => {
    const state = resolveWhatsAppConnectionState({
      isConnected: false,
      isVerifying: false,
      hasWhatsApp: false,
    });
    expect(state).toBe('disabled');
    expect(metaMessagingChannelBadgeLabel('whatsapp', state)).toBe(META_MESSAGING_COMING_SOON_LABEL);
  });

  test('Instagram and Messenger stay Coming soon regardless of WhatsApp entitlement', () => {
    expect(metaMessagingChannelBadgeLabel('instagram')).toBe(META_MESSAGING_COMING_SOON_LABEL);
    expect(metaMessagingChannelBadgeLabel('messenger')).toBe(META_MESSAGING_COMING_SOON_LABEL);
  });
});
