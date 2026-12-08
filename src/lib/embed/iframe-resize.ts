'use client';

import { analyticsParentAllowlist } from '@/lib/billing/tracking/parent-post-message';
import { resolveEmbedParentOrigins } from '@/lib/env/embed-parent';
import { isFramed, isStylefloEmbed } from '@/lib/env/embed-context';

export const STYLEFLO_IFRAME_RESIZE = 'STYLEFLO_IFRAME_RESIZE';
export const STYLEFLO_IFRAME_RESIZE_REQUEST = 'styleflo:iframe-resize-request';

function originFromReferrer(referrer: string | null | undefined): string | null {
  const trimmed = (referrer || '').trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

/** Same allow-list pattern as analytics postMessage (STYL-151), plus embed parents and same-origin hosts. */
export function resolveIframeResizePostMessageTarget(): string {
  if (typeof window === 'undefined') {
    return analyticsParentAllowlist()[0] ?? 'https://styleflo.ai';
  }

  const allow = new Set<string>([
    ...analyticsParentAllowlist(),
    ...resolveEmbedParentOrigins(),
    window.location.origin,
  ]);

  try {
    if (window.parent !== window) {
      const parentOrigin = window.parent.location.origin;
      if (allow.has(parentOrigin)) {
        return parentOrigin;
      }
    }
  } catch {
    // Cross-origin parent — use referrer fallback below.
  }

  const fromReferrer = originFromReferrer(document.referrer);
  if (fromReferrer && allow.has(fromReferrer)) {
    return fromReferrer;
  }

  const [fallback] = analyticsParentAllowlist();
  return fallback ?? 'https://styleflo.ai';
}

export function shouldRunIframeResizer(): boolean {
  if (typeof window === 'undefined') return false;
  return isFramed() || isStylefloEmbed();
}

/** Intrinsic document height without viewport-unit layout floors (embed chrome). */
export function measureEmbedContentHeight(): number {
  if (typeof document === 'undefined') return 0;
  const measureRoot = document.getElementById('styleflo-embed-measure-root');
  if (measureRoot) {
    return Math.ceil(measureRoot.scrollHeight);
  }

  const body = document.body;
  if (!body) return 0;

  let maxBottom = 0;
  for (const node of Array.from(body.children)) {
    const el = node as HTMLElement;
    if (el.tagName === 'SCRIPT' || el.getAttribute('aria-hidden') === 'true') continue;
    const style = window.getComputedStyle(el);
    if (style.position === 'fixed' && style.display !== 'none') continue;
    const rect = el.getBoundingClientRect();
    maxBottom = Math.max(maxBottom, rect.bottom + window.scrollY);
  }

  return Math.ceil(maxBottom);
}

export function postIframeResizeToParent(height: number): void {
  if (typeof window === 'undefined' || !shouldRunIframeResizer()) return;
  const targetOrigin = resolveIframeResizePostMessageTarget();
  window.parent.postMessage({ type: STYLEFLO_IFRAME_RESIZE, height }, targetOrigin);
}

export function requestIframeResize(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(STYLEFLO_IFRAME_RESIZE_REQUEST));
}