'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { ensureEmbedParentOriginCaptured } from '@/lib/embed/embed-parent-origin';
import {
  getEmbedVisibleHeightCap,
  STYLEFLO_EMBED_MOBILE_DRAWER_STATE,
} from '@/lib/embed/embed-visible-viewport';
import {
  measureEmbedContentHeight,
  postIframeResizeToParent,
  requestIframeResize,
  shouldRunIframeResizer,
  STYLEFLO_IFRAME_RESIZE_REQUEST,
} from '@/lib/embed/iframe-resize';

function isMobileEmbedViewport(): boolean {
  if (typeof window === 'undefined') return false;
  const width = window.visualViewport?.width ?? window.innerWidth;
  return width <= 767;
}

export default function IframeResizer() {
  const pathname = usePathname();

  useEffect(() => {
    if (!shouldRunIframeResizer()) return undefined;

    ensureEmbedParentOriginCaptured();

    document.documentElement.classList.add('styleflo-embed-chrome');
    document.body.classList.add('styleflo-embed-chrome');

    let lastHeight = 0;
    let mobileDrawerOpen = false;

    const sendHeight = (force = false) => {
      let currentHeight = measureEmbedContentHeight();
      if (mobileDrawerOpen && isMobileEmbedViewport()) {
        currentHeight = Math.min(currentHeight, getEmbedVisibleHeightCap());
      }
      if (force || Math.abs(currentHeight - lastHeight) > 5) {
        lastHeight = currentHeight;
        postIframeResizeToParent(currentHeight);
      }
    };

    const onMobileDrawerState = (event: Event) => {
      const detail = (event as CustomEvent<{ open?: boolean }>).detail;
      mobileDrawerOpen = Boolean(detail?.open);
      onResizeRequest();
    };

    const onResizeRequest = () => {
      window.requestAnimationFrame(() => {
        sendHeight(true);
        window.setTimeout(() => sendHeight(true), 100);
        window.setTimeout(() => sendHeight(true), 350);
      });
    };

    sendHeight();
    window.setTimeout(sendHeight, 100);
    window.setTimeout(sendHeight, 350);

    const resizeObserver = new ResizeObserver(() => {
      sendHeight();
    });

    resizeObserver.observe(document.body);
    const onWindowResize = () => {
      sendHeight(false);
    };
    window.addEventListener('resize', onWindowResize);
    window.addEventListener(STYLEFLO_IFRAME_RESIZE_REQUEST, onResizeRequest);
    window.addEventListener(STYLEFLO_EMBED_MOBILE_DRAWER_STATE, onMobileDrawerState);

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener(STYLEFLO_IFRAME_RESIZE_REQUEST, onResizeRequest);
      window.removeEventListener(STYLEFLO_EMBED_MOBILE_DRAWER_STATE, onMobileDrawerState);
      document.documentElement.classList.remove('styleflo-embed-chrome');
      document.body.classList.remove('styleflo-embed-chrome');
    };
  }, []);

  useEffect(() => {
    if (!shouldRunIframeResizer()) return;
    requestIframeResize();
    const forced = window.setTimeout(() => requestIframeResize(), 500);
    return () => window.clearTimeout(forced);
  }, [pathname]);

  return null;
}