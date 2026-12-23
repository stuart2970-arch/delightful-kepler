import type { NextConfig } from "next";
import { deterministicCiFontsEnabled } from "./src/lib/fonts/ci-font-mode";
import {
  buildBillingContentSecurityPolicy,
  buildFrameAncestorsDirective,
  type FrameAncestorsEnv,
} from "./src/lib/security/security-headers";

const isStaging =
  (process.env.APP_ENV || process.env.NEXT_PUBLIC_ENV || "")
    .trim()
    .toLowerCase() === "staging";

const appEnvName = (process.env.APP_ENV || process.env.NEXT_PUBLIC_ENV || "")
  .trim()
  .toLowerCase();

const isProductionSecurityHeaders =
  !isStaging &&
  appEnvName !== "development" &&
  appEnvName !== "test" &&
  (appEnvName === "production" || (process.env.NODE_ENV || "").toLowerCase() === "production");

// STYL-203: set BUILD-only in apphosting.yaml. Unset for local, CI, and Cloud Run
// Docker builds so those paths still typecheck (CI/deploy.yml already gate PRs).
const isAppHostingBuild = process.env.STYL_APPHOSTING_BUILD === "1";

const playwrightServer = process.env.PLAYWRIGHT_TEST === 'true';

const frameAncestorsEnv: FrameAncestorsEnv = {
  isStaging,
  isProductionApp: isProductionSecurityHeaders,
};

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  allowedDevOrigins: ['app.styleflo.test', 'styleflo.test'],
  // The Playwright dev server compiles every route. Drop inactive pages and
  // skip the webpack cache so a long run does not exhaust the machine.
  ...(playwrightServer
    ? {
        onDemandEntries: {
          maxInactiveAge: 15 * 1000,
          pagesBufferLength: 2,
        },
      }
    : {}),
  // Next.js 16 defaults `next build` and `next dev` to Turbopack. A `webpack`
  // hook with no `turbopack` key makes that build exit 1
  // ("This build is using Turbopack, with a `webpack` config and no `turbopack` config").
  // The hook below is a no-op in production (`dev` is false). An empty turbopack
  // config keeps App Hosting on Turbopack, which is what previously shipped.
  // The Firebase adapter spreads this object and only sets images.unoptimized,
  // so this key is still present when that overlay runs.
  // STYL-408: Playwright / non-production CI dev servers alias the font barrel
  // to a stub that does not import next/font/google. Production builds
  // (NODE_ENV=production) keep turbopack: {} and the real Google fonts.
  turbopack: deterministicCiFontsEnabled()
    ? {
        resolveAlias: {
          "@/lib/fonts": "./src/lib/fonts/ci-font-entry.ts",
          "@/lib/fonts/index": "./src/lib/fonts/ci-font-entry.ts",
          "@/lib/fonts/index.ts": "./src/lib/fonts/ci-font-entry.ts",
        },
      }
    : {},
  webpack: (config: { devtool?: false | string; cache?: false | object }, { dev }: { dev: boolean }) => {
    if (dev && playwrightServer) {
      config.devtool = false;
      config.cache = false;
    }
    return config;
  },
  typescript: {
    // App Hosting e2-medium (~4 GB) OOMs during next build's embedded tsc.
    // Skip only on App Hosting; Playwright workflow + deploy.yml still run tsc.
    ignoreBuildErrors: isAppHostingBuild,
  },
  experimental: {
    serverActions: {
      bodySizeLimit: '25mb',
    },
    // Playwright compiles every API route in the signed-out sweep. Evict
    // Turbopack's in-memory cache after each disk snapshot so that sweep
    // does not exhaust the machine.
    ...(playwrightServer ? { turbopackMemoryEviction: 'full' as const } : {}),
  },
  async headers() {
    const stagingNoIndex = isStaging
      ? [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }]
      : [];

    return [
      {
        source: '/turnstile.html',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: buildFrameAncestorsDirective(frameAncestorsEnv, 'widgetBridge'),
          },
          ...stagingNoIndex,
        ],
      },
      {
        source: '/billing/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: buildBillingContentSecurityPolicy(frameAncestorsEnv),
          },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(self), geolocation=()',
          },
          ...(isProductionSecurityHeaders
            ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]
            : []),
          ...stagingNoIndex,
        ],
      },
      {
        source: '/:path((?!turnstile\\.html|billing).*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            // STYL-203: allow staging App Hosting host (+ optional custom domain) for widget embeds.
            value: buildFrameAncestorsDirective(frameAncestorsEnv, 'default'),
          },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(self), geolocation=()',
          },
          ...(isProductionSecurityHeaders
            ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]
            : []),
          ...stagingNoIndex,
        ],
      },
    ];
  },
};

export default nextConfig;
