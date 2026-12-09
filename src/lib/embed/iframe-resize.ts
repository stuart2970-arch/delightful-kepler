'use client';

import { resolveEmbedParentPostMessageTarget } from '@/lib/embed/embed-parent-origin';
import { isFramed, isStylefloEmbed } from '@/lib/env/embed-context';

export const STYLEFLO_IFRAME_RESIZE = 'STYLEFLO_IFRAME_RESIZE';
export const STYLEFLO_IFRAME_RESIZE_REQUEST = 'styleflo:iframe-resize-request';

/** Allow-listed parent origin persisted across in-frame navigations (not document.referrer after login). */
export function resolveIframeResizePostMessageTarget(): string {
  return resolveEmbedParentPostMessageTarget();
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
  const rounded = Math.max(1, Math.ceil(height));
  const targetOrigin = resolveIframeResizePostMessageTarget();
  window.parent.postMessage({ type: STYLEFLO_IFRAME_RESIZE, height: rounded }, targetOrigin);
}

export function requestIframeResize(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(STYLEFLO_IFRAME_RESIZE_REQUEST));
}