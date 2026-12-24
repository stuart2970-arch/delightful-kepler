import type { Metadata } from "next";
import { rootFontClassName } from "@/lib/fonts";
import "./globals.css";

const isStaging =
  (process.env.APP_ENV || process.env.NEXT_PUBLIC_ENV || "")
    .trim()
    .toLowerCase() === "staging";

export const metadata: Metadata = {
  title: isStaging
    ? "[STAGING] StyleFlo AI Chatbot Platform"
    : "StyleFlo AI Chatbot Platform",
  description: "AI-Powered Customer Support & Scheduling Widget",
  ...(isStaging
    ? { robots: { index: false, follow: false, nocache: true } }
    : {}),
};

import { Suspense } from "react";
import IframeResizer from "@/components/IframeResizer";
import EmbedBootstrap from "@/components/EmbedBootstrap";
import { DashboardSessionExpiredPrompt } from "@/lib/auth/dashboard-session-expired";
import Analytics from "@/components/Analytics";
import StagingBanner from "@/components/StagingBanner";

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={rootFontClassName}
    >
      <head>
        {/* 1. Google Consent Mode v2 (default denied, runs before any tag/script both inside and outside frame) */}
        <script
          id="google-consent-mode-default"
          dangerouslySetInnerHTML={{
            __html: `
              window.dataLayer = window.dataLayer || [];
              function gtag(){dataLayer.push(arguments);}
              gtag('consent', 'default', {
                'analytics_storage': 'denied',
                'ad_storage': 'denied',
                'ad_user_data': 'denied',
                'ad_personalization': 'denied',
                'wait_for_update': 500
              });
              gtag('set', 'ads_data_redaction', true);
              gtag('set', 'url_passthrough', true);
            `,
          }}
        />

        {/* 2. CookieYes Banner Script: ONLY load when top-level (window.self === window.top) */}
        {/* Inside styleflo.ai/app/ frame, do NOT load CookieYes banner at all */}
        <script
          id="cookieyes-conditional-loader"
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                var isTopWindow = false;
                try {
                  isTopWindow = (window.self === window.top);
                } catch(e) {
                  isTopWindow = false;
                }

                if (isTopWindow && !${JSON.stringify(process.env.PLAYWRIGHT_TEST === 'true')}) {
                  // Direct visit on app.styleflo.ai: load CookieYes banner
                  var script = document.createElement('script');
                  script.id = 'cookieyes';
                  script.type = 'text/javascript';
                  script.src = 'https://cdn-cookieyes.com/client_data/d5b119468f48c13f083b0c3f59232ce3/script.js';
                  document.head.appendChild(script);

                  // Production shares consent on domain=.styleflo.ai. Staging must not
                  // sync: document.cookie.match() returns the first cookieyes-consent
                  // value, which can be an unanswered .styleflo.ai cookie and would
                  // overwrite staging's host-only accepted cookie. CookieYes owns the
                  // host-only cookie on staging.*; do not read or rewrite .styleflo.ai.
                  var host = window.location.hostname;
                  var isStagingHost = host === 'staging.styleflo.ai' || host.indexOf('staging.') === 0;
                  if (!isStagingHost) {
                    function syncConsentCookie() {
                      if (!host.endsWith('styleflo.ai')) return;
                      var match = document.cookie.match(/(?:^|;\\s*)cookieyes-consent=([^;]+)/);
                      if (match && match[1]) {
                        document.cookie = 'cookieyes-consent=' + match[1] + '; domain=.styleflo.ai; path=/; max-age=31536000; SameSite=Lax; Secure';
                      }
                    }
                    document.addEventListener('cookieyes_consent_update', syncConsentCookie);
                    if (document.readyState === 'loading') {
                      document.addEventListener('DOMContentLoaded', syncConsentCookie);
                    } else {
                      syncConsentCookie();
                    }
                  }
                }
              })();
            `,
          }}
        />
      </head>
      <body className="flex flex-col bg-[var(--awb-color3)] text-[var(--awb-color7)] font-sans">
        <StagingBanner />
        <Suspense fallback={null}>
          <Analytics />
        </Suspense>
        <IframeResizer />
        <EmbedBootstrap />
        <DashboardSessionExpiredPrompt />
        <div id="styleflo-embed-measure-root" className="flex flex-col flex-1 min-h-0">
          {children}
        </div>
      </body>
    </html>
  );
}
