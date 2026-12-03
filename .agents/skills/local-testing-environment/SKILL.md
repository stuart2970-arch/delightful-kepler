---
name: local-testing-environment
description: Best practices for local development against staging (default) or the local Supabase CLI stack, with Stripe sandbox / mock keys only. Live database and live API credentials must never be used on a developer machine.
---

# Local Testing Environment & Dual Config Management

## Overview & Core Purpose (STYL-436; supersedes STYL-210)

`npm run dev` defaults to **staging** Supabase `lriugykhrfnnouexqqhm` plus Stripe sandbox `sk_test_` keys. Playwright / CI stay on the **local CLI stack** at `http://127.0.0.1:54321`.

**Live credentials are never used on a developer machine.** That includes the live Supabase project (`tkoasyjvrgaglofpzduq`), and live Mailgun, Twilio, Stripe (`sk_live_` / `rk_live_`), Vapi, Gemini, Meta, or Turnstile keys.

1. **`.env.local` (Day-to-day `npm run dev`)**
   - Default: `npm run env:local` from gitignored `.env.staging.local` (staging, not live).
   - Opt-in local CLI: `npm run env:local -- --local` after `npx supabase start`.
   - Local runs share staging data: test tenants only, no real customer data.

2. **`.env.test` (Playwright / `test:server` / Husky)**
   - Written by `npm run env:local -- --local` (app URL on port 3001).
   - Used by `npm run test:e2e`, `npm run test:server`, and pre-push hooks.
   - Outbound mail is trapped in local Inbucket (`http://127.0.0.1:54324`).

> [!CAUTION]
> NEVER paste live cloud credentials into `.env.local` or `.env.test`. Doing so can mutate production data and send real emails/SMS. If you need shared cloud data, use a dedicated staging project — not live.

See `.env.example` for the full list of variable **names** (no values). Names marked **[TEST KEYS ONLY]** must stay as mocks or vendor test keys on a developer machine.

---

## Environment File Breakdown

| Configuration Variable | Local / test (required default) | Forbidden on a dev machine |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Staging `lriugykhrfnnouexqqhm` (or local CLI `http://127.0.0.1:54321`) | Live project `tkoasyjvrgaglofpzduq` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Local Supabase CLI anon key | Live anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Local Supabase CLI service role key | Live service role key |
| `MAILGUN_API_KEY` | `mock_mailgun_api_key_for_local_testing` | Real Mailgun API key |
| `STRIPE_SECRET_KEY` | `sk_test_…` / sandbox | Live `sk_live_` / `rk_live_` |
| `TWILIO_*` / `VAPI_*` / `GEMINI_API_KEY` | Mocks / vendor test keys | Live production keys |
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3000` (dev) / `:3001` (tests) | — |

---

## Runbook: Local development (safe default)

```bash
npm run env:local           # staging .env.local from .env.staging.local
npm run dev                 # refuses live Stripe keys and prod Supabase
# Opt-in local CLI (Playwright / CI):
npx supabase start && npm run env:local -- --local
```

`scripts/dev.mjs` and `src/instrumentation.ts` run `src/lib/env/dev-safety.ts` when `NODE_ENV=development` or `APP_ENV` is development/test. Production App Hosting (`NODE_ENV=production`, `apphosting.yaml` only) is not gated.

---

## Runbook: Running Tests Locally

### Step 1: Start Local Supabase DB
```bash
npx supabase start
npm run env:local -- --local
```
Verify services:
```bash
npx supabase status
```

### Step 2: Run Automated Playwright Tests
```bash
npm run test:e2e
```
Or interactive UI mode:
```bash
npm run test:e2e:ui
```

### Step 3: Local Mail Inspection
```
http://127.0.0.1:54324
```
All transactional emails from local/test runs appear in Inbucket.

---

## Safeguards & Troubleshooting

- **If tests report `AuthApiError: Invalid login credentials`**:
  Do **NOT** copy live credentials into `.env.test`. Ensure local Supabase is running (`npx supabase start`) and seeded (`npx supabase db reset`), then `npm run env:local -- --local`.
- **If `npm run dev` refuses to start**:
  A live Stripe key or the prod Supabase ref is set. Use staging or `--local`. Errors name the variable and never print the secret.
- **If tests fail due to port conflicts**:
  Stop orphaned Next.js processes on ports 3000/3001.
