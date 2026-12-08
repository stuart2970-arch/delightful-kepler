/** STYL-341 / G5: shared CSP frame-ancestors for next.config headers(). */

export type FrameAncestorsProfile = 'default' | 'widgetBridge' | 'billing';

export type FrameAncestorsEnv = {
  isStaging: boolean;
  /** Production app host (tight ancestors, no Firebase preview wildcards). */
  isProductionApp: boolean;
};

export function buildFrameAncestorsDirective(
  env: FrameAncestorsEnv,
  profile: FrameAncestorsProfile = 'default',
): string {
  if (profile === 'widgetBridge') {
    return 'frame-ancestors *';
  }

  const parts = ["'self'", 'https://styleflo.ai', 'https://*.styleflo.ai'];

  if (env.isStaging) {
    parts.push(
      'https://staging.styleflo.ai',
      'https://*.hosted.app',
      'https://*.web.app',
      'https://styleflo-final.staging.tempurl.host',
    );
  } else if (!env.isProductionApp) {
    parts.push(
      'http://styleflo.test:*',
      'http://styleflo.test',
      'http://*.styleflo.test:*',
      'http://localhost:*',
      'http://127.0.0.1:*',
    );
  }

  return `frame-ancestors ${parts.join(' ')}`;
}

export function buildBillingContentSecurityPolicy(env: FrameAncestorsEnv): string {
  const frameAncestors = buildFrameAncestorsDirective(env, 'billing');
  return [
    frameAncestors,
    "; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com",
    '; frame-src \'self\' https://js.stripe.com https://hooks.stripe.com https://m.stripe.network',
    '; connect-src \'self\' https://api.stripe.com https://m.stripe.network https://*.supabase.co wss://*.supabase.co',
    '; img-src \'self\' data: https://*.stripe.com',
    "; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    '; font-src \'self\' https://fonts.gstatic.com data:',
  ].join('');
}

/** RFC 9116 security.txt body (STYL-352). */
export function buildSecurityTxtBody(expires: Date = defaultSecurityTxtExpiry()): string {
  const expiresLine = expires.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return ['Contact: mailto:security@styleflo.ai', `Expires: ${expiresLine}`, ''].join('\n');
}

export function defaultSecurityTxtExpiry(): Date {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() + 12);
  return d;
}