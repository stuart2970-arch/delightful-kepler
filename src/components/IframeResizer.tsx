'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { ensureEmbedParentOriginCaptured } from '@/lib/embed/embed-parent-origin';
import {
  measureEmbedContentHeight,
  postIframeResizeToParent,
  requestIframeResize,
  shouldRunIframeResizer,
  STYLEFLO_IFRAME_RESIZE_REQUEST,
} from '@/lib/embed/iframe-resize';

export default function IframeResizer() {
  const pathname = usePathname();

  useEffect(() => {
    if (!shouldRunIframeResizer()) return undefined;

    ensureEmbedParentOriginCaptured();

    document.documentElement.classList.add('styleflo-embed-chrome');
    document.body.classList.add('styleflo-embed-chrome');

    let lastHeight = 0;

    const sendHeight = (force = false) => {
      const currentHeight = measureEmbedContentHeight();
      if (force || Math.abs(currentHeight - lastHeight) > 5) {
        lastHeight = currentHeight;
        postIframeResizeToParent(currentHeight);
      }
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

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener(STYLEFLO_IFRAME_RESIZE_REQUEST, onResizeRequest);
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