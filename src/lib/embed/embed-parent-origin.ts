'use client';

import { analyticsParentAllowlist } from '@/lib/billing/tracking/parent-post-message';
import { resolveEmbedParentOrigins } from '@/lib/env/embed-parent';

function isFramed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export const STYLEFLO_EMBED_PARENT_ORIGIN_KEY = 'styleflo_embed_parent_origin';

const LOCAL_DEV_PARENT_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:3002',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:3001',
  'http://127.0.0.1:3002',
];

const HOST_SUFFIXES = ['.styleflo.ai', '.hosted.app', '.web.app', '.styleflo.test', '.tempurl.host'];

export function normalizeEmbedOrigin(value: string | null | undefined): string | null {
  const trimmed = (value || '').trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function originFromReferrer(referrer: string | null | undefined): string | null {
  const trimmed = (referrer || '').trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

/** Allow-listed origins that may receive iframe resize / embed postMessages (parent hosts). */
export function allowedEmbedParentOrigins(appOrigin?: string): Set<string> {
  const allow = new Set<string>([
    ...analyticsParentAllowlist(),
    ...resolveEmbedParentOrigins(),
    'https://www.styleflo.ai',
    'http://www.styleflo.ai',
    ...LOCAL_DEV_PARENT_ORIGINS,
  ]);
  const normalizedApp = normalizeEmbedOrigin(appOrigin);
  if (normalizedApp) allow.add(normalizedApp);
  return allow;
}

export function isAllowedEmbedParentOriginForResize(origin: string | null | undefined, appOrigin?: string): boolean {
  const normalized = normalizeEmbedOrigin(origin);
  if (!normalized) return false;
  if (allowedEmbedParentOrigins(appOrigin).has(normalized)) return true;

  let host = '';
  try {
    host = new URL(normalized).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === 'styleflo.ai' || host === 'styleflo.test') return true;
  return HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function readAncestorParentOrigin(): string | null {
  if (typeof window === 'undefined') return null;
  const list = (window.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
  if (!list?.length) return null;
  return normalizeEmbedOrigin(list[0] ?? '');
}

function readParentOriginParam(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  return (
    normalizeEmbedOrigin(params.get('embed_parent_origin')) ??
    normalizeEmbedOrigin(params.get('parent_origin'))
  );
}

function isInFrameNavigationReferrer(referrerOrigin: string, appOrigin: string): boolean {
  return isFramed() && referrerOrigin === appOrigin;
}

export function readPersistedEmbedParentOrigin(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = normalizeEmbedOrigin(sessionStorage.getItem(STYLEFLO_EMBED_PARENT_ORIGIN_KEY));
    if (stored && isAllowedEmbedParentOriginForResize(stored)) return stored;
  } catch {
    // ignore
  }
  return null;
}

export function persistEmbedParentOrigin(origin: string | null | undefined): void {
  if (typeof window === 'undefined') return;
  const normalized = normalizeEmbedOrigin(origin);
  if (!normalized || !isAllowedEmbedParentOriginForResize(normalized)) return;
  try {
    sessionStorage.setItem(STYLEFLO_EMBED_PARENT_ORIGIN_KEY, normalized);
  } catch {
    // ignore
  }
}

/**
 * Infer the parent frame origin on first load (referrer, ancestorOrigins, query param).
 * Skips document.referrer when it only reflects an in-frame navigation (same app origin).
 */
export function discoverEmbedParentOrigin(): string | null {
  if (typeof window === 'undefined') return null;
  const appOrigin = window.location.origin;
  const allow = allowedEmbedParentOrigins(appOrigin);

  const fromAncestor = readAncestorParentOrigin();
  if (fromAncestor && allow.has(fromAncestor)) {
    return fromAncestor;
  }

  const fromReferrer = originFromReferrer(document.referrer);
  if (
    fromReferrer &&
    allow.has(fromReferrer) &&
    !isInFrameNavigationReferrer(fromReferrer, appOrigin)
  ) {
    return fromReferrer;
  }

  const fromParam = readParentOriginParam();
  if (fromParam && allow.has(fromParam)) {
    return fromParam;
  }

  try {
    if (window.parent !== window) {
      const parentOrigin = window.parent.location.origin;
      if (allow.has(parentOrigin)) {
        return parentOrigin;
      }
    }
  } catch {
    // cross-origin parent
  }

  return null;
}

export function ensureEmbedParentOriginCaptured(): string | null {
  const persisted = readPersistedEmbedParentOrigin();
  if (persisted) return persisted;
  const discovered = discoverEmbedParentOrigin();
  if (discovered) persistEmbedParentOrigin(discovered);
  return discovered ?? null;
}

/**
 * Target origin for STYLEFLO_IFRAME_RESIZE postMessage — always the parent shell, never
 * the app origin after in-frame redirects unless the embed is genuinely same-origin.
 */
export function resolveEmbedParentPostMessageTarget(): string {
  if (typeof window === 'undefined') {
    return analyticsParentAllowlist()[0] ?? 'https://styleflo.ai';
  }

  const appOrigin = window.location.origin;
  const captured = ensureEmbedParentOriginCaptured();
  if (captured) return captured;

  const discovered = discoverEmbedParentOrigin();
  if (discovered) {
    persistEmbedParentOrigin(discovered);
    return discovered;
  }

  const fromReferrer = originFromReferrer(document.referrer);
  if (
    fromReferrer &&
    isAllowedEmbedParentOriginForResize(fromReferrer, appOrigin) &&
    !isInFrameNavigationReferrer(fromReferrer, appOrigin)
  ) {
    return fromReferrer;
  }

  const [fallback] = analyticsParentAllowlist();
  return fallback ?? 'https://styleflo.ai';
}