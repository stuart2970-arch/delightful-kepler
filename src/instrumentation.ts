/**
 * Next.js instrumentation — runs once when a Node server instance starts.
 * STYL-436: refuse live Stripe keys and the production Supabase project when
 * NODE_ENV=development or APP_ENV is development/test. Covers `next dev`
 * (`npm run dev:next`) and `npm run test:server`, which skip scripts/dev.mjs.
 *
 * Production App Hosting reads only apphosting.yaml (NODE_ENV=production) and
 * is not enforced here, including when APP_ENV=staging with live *_LIVE Stripe
 * secret names. Production Cloud Run (NODE_ENV=production, APP_ENV unset) is
 * also a no-op.
 *
 * STYL-210: warn if the process is pointed at the live Supabase project
 * outside production.
 * STYL-203: when APP_ENV=staging, throw if the live project appears.
 */
export async function register() {
  // Only run on the Node.js runtime (not Edge).
  if (process.env.NEXT_RUNTIME && process.env.NEXT_RUNTIME !== 'nodejs') {
    return;
  }

  const { assertDevSafety } = await import('@/lib/env/dev-safety');
  assertDevSafety(process.env, console);

  const {
    assertNoLiveSupabaseWhenStaging,
    warnIfLiveSupabaseInNonProduction,
  } = await import('@/lib/env/live-supabase-guard');

  // Staging must fail loud — never continue against live.
  assertNoLiveSupabaseWhenStaging(process.env);
  warnIfLiveSupabaseInNonProduction(process.env, console);

  const { warnOrRefuseUnsafeVoiceAtStartup } = await import('@/lib/env/vapi-config');
  warnOrRefuseUnsafeVoiceAtStartup(process.env, console);

  const { ignoreClientAbort } = await import('@/lib/server/ignore-client-abort');
  ignoreClientAbort();
}
