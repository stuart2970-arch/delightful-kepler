# Staging (STYL-202 / STYL-203 / STYL-226)

Staging is a **second** Supabase project built only from this repo’s migrations and `supabase/seed.sql`. It must never hold live customer data.

The staging **app** runs on **Firebase App Hosting** (STYL-203) in Firebase project `styleflo-staging`. Supabase remains the database — Firebase is used for App Hosting only (no Firestore, Storage, RTDB, or Data Connect). Production stays on Cloud Run `styleflo-new` via `.github/workflows/deploy.yml` and deploys automatically on push to `main` (no GitHub `production` environment gate).

## Release path (STYL-226)

One long-lived `staging` branch is the Product Owner gate. Nothing to `main` without Stuart’s yes.

1. Open a feature PR into **`staging`**. Playwright runs on pull requests to both `main` and `staging` (local Supabase + mock keys; STYL-210).
2. After Playwright passes and the PR is merged, Firebase App Hosting **automatic rollouts** (already on for branch `staging`) deploy to **`https://staging.styleflo.ai`** (backend `delightful-kepler`, project `styleflo-staging`).
3. The Product Owner smoke-tests staging.
4. After Stuart’s yes, open a PR **`staging` → `main`**. Production then deploys from `main` via `.github/workflows/deploy.yml` to Cloud Run `styleflo-new`.
5. **Same-day hotfix back-merge:** if a hotfix is merged to `main` with Stuart’s yes, open a PR **`main` → `staging` the same day** (or merge locally and PR if needed) so staging does not drift behind production.

Do **not** deploy every open PR onto the single staging backend. Do **not** add `deploy-staging.yml`. App Hosting must watch `staging`, never `main`.

## Project details (no secrets)

| Field | Value |
| :--- | :--- |
| Name | `styleflo-staging` |
| Project ref | `lriugykhrfnnouexqqhm` |
| API URL | `https://lriugykhrfnnouexqqhm.supabase.co` |
| Region | `eu-west-1` |
| Plan | Free (£0/month) |
| Live ref (never use) | `tkoasyjvrgaglofpzduq` |
| Firebase project | `styleflo-staging` (Blaze) |
| App Hosting backend id | `delightful-kepler` |
| App Hosting region | `europe-west4` |
| Staging app URL | `https://staging.styleflo.ai` |
| App Hosting default URL | `https://delightful-kepler--styleflo-staging.europe-west4.hosted.app` (legacy; do not use for redirects) |
| Live branch | `staging` (automatic rollouts **ON**) |

Do **not** commit anon, service_role, or database passwords. Staging server secrets live in **Google Cloud Secret Manager** for the Firebase project (see below). GitHub Environment **`staging`** may still hold copies for future CI workflows — never commit them.

## Reset (one command — CLI)

Local CLI stack (opt-in; Playwright / CI):

```bash
npx supabase start          # if not already running
npm run db:reset            # migrations + seed; refuses live ref
npm run env:local -- --local   # refresh .env.local / .env.test from local status
```

Day-to-day `npm run dev` defaults to this staging project (STYL-436). Copy staging URL, staging JWTs, and Stripe sandbox `sk_test_` keys into gitignored `.env.staging.local`, then `npm run env:local`. Local runs share staging data — test tenants only, no real customer data. The startup guard refuses the live project `tkoasyjvrgaglofpzduq` and live Stripe keys. Production App Hosting is not gated (`NODE_ENV=production`; prod reads only `apphosting.yaml`).

Linked remote (staging project only — after `supabase link` to staging):

```bash
npm run db:reset -- --linked
```

Explicit Postgres URL (must not contain the live ref):

```bash
npm run db:reset -- --db-url "$STAGING_DB_URL"
```

The script hard-refuses project ref `tkoasyjvrgaglofpzduq`. Seed data is synthetic only (see the header comment in `supabase/seed.sql`).

## Reset (SQL editor — no CLI)

When you only have the Supabase SQL editor / a Postgres connector against **staging**:

1. In the **same session**, confirm the target (required guard):

   ```sql
   SELECT set_config('app.confirm_staging_reset', 'styleflo-staging', false);
   -- local CLI DB instead: set_config(..., 'local', false);
   ```

2. Run [`supabase/reset_staging.sql`](../supabase/reset_staging.sql) — truncates tenant/auth fixtures; preserves migration catalogue tables. The guard raises if the confirm GUC is wrong or the DB has fewer than 50 recorded migrations (live historically tracks ~11).

3. Run [`supabase/seed.sql`](../supabase/seed.sql) in the same database. Seed is idempotent for re-runs via SQL alone (including `tenant_active_addons` via `ON CONFLICT (tenant_id, addon_catalog_id)`).

Never point these scripts at live (`tkoasyjvrgaglofpzduq`).

## Free-plan 7-day inactivity pause

Free projects pause after about **seven days** without activity. Options:

1. **Lightweight keep-alive** — workflow `.github/workflows/staging-keepalive.yml` runs on a weekly schedule and issues a cheap HTTPS request to the staging API URL (not live). Enable the workflow’s schedule when staging secrets/URL are ready.
2. **Manual resume** — in the Supabase dashboard, open `styleflo-staging` and use **Restore** / resume if paused, then re-run `npm run db:reset -- --linked` if the schema was wiped.

## Auth settings Stuart must set (dashboard)

In Supabase → Authentication for `styleflo-staging`:

1. **Site URL** — `https://staging.styleflo.ai` (not `https://app.styleflo.ai`).
2. **Redirect URLs** — include `https://staging.styleflo.ai/**`, the older hosted.app origin if still needed, and local redirects used in QA (`http://localhost:3000/**` if needed).
3. **SMTP** — Mailgun **sandbox** or another mock provider. Never point staging auth mail at production Mailgun or real customer inboxes. Local CLI uses Inbucket instead (`http://127.0.0.1:54324`).

Optional: enable the Custom Access Token hook `public.custom_access_token_hook` if JWT tenant claims are required (same as live).

## Where staging secrets go

| Variable | Kind | Where |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_URL` | Plain value | **`apphosting.yaml`** (base — BUILD + RUNTIME; staging-only Firebase project) |
| `APP_ENV` / `NEXT_PUBLIC_ENV` | Plain value | **`apphosting.yaml`** → `staging` (also re-asserted in `apphosting.staging.yaml`) |
| `NEXT_PUBLIC_APP_URL` / `NEXT_PUBLIC_SITE_URL` | Plain value | **`apphosting.yaml`** and **`apphosting.staging.yaml`** → `https://staging.styleflo.ai` |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Plain value | **`apphosting.staging.yaml`** — Cloudflare always-pass site key `1x00000000000000000000AA` (BUILD + RUNTIME). Overrides the base file for the staging backend only. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Secret Manager | Base + staging yaml — **BUILD + RUNTIME** (must be grantaccess’d) |
| Core + feature secrets | Secret Manager | Listed below — referenced **by name** in `apphosting.staging.yaml` |
| Twilio bundle / address SIDs | Plain values | Staging SIDs from Jira STYL-226 comment 10163 (not secrets) |
| WordPress publish | **Unwired on staging** | Base `apphosting.yaml` binds `STYLEFLO_WP_CREATE_BUSINESS_TOKEN` and `WORDPRESS_SITE_URL` (`https://styleflo.ai`) for production App Hosting. `apphosting.staging.yaml` replaces both with plain values (no Secret Manager ref; site URL `https://wordpress.invalid`). `STYLEFLO_WP_API_SECRET` and `WPMUDEV_WEBHOOK_SECRET` stay absent. Publishing is disabled when `APP_ENV=staging`. |
| Tenant-created webhook | Vault + staging app override | The database trigger reads Supabase Vault (`tenant_created_webhook_url`, `tenant_created_webhook_secret`, `tenant_created_webhook_environment`). It posts only when the environment is exactly `staging` or `production` and the URL is exactly that environment's tenant-created endpoint. Anything else, including a missing secret, does nothing. Base `apphosting.yaml` binds `TENANT_CREATED_WEBHOOK_SECRET` for production. Staging replaces that variable with a three-space plain value (App Hosting rejects `value: ""` and does not drop a base variable the environment file omits). The route trims it and returns 401 until Ops provisions a staging-only bearer that matches the vault secret. Do not reuse a production secret. |
| `META_APP_SECRET` | **Unwired on staging** | Base file binds it for production WhatsApp onboarding. Staging replaces it with a three-space plain value, so styleflo-staging does not fetch the secret. Token exchange and real Meta webhook signatures do not succeed. |
| `TOKEN_ENC_KEY` | Staging secret | Already referenced in `apphosting.staging.yaml`. That entry replaces the base binding. It resolves `TOKEN_ENC_KEY` in project **styleflo-staging**, not a `projects/styleflo-ai/...` path. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Calendar OAuth (RUNTIME) | Base **`apphosting.yaml`** binds both for production App Hosting (`styleflo-ai`). **`apphosting.staging.yaml`** re-declares the same variable names so the merged staging config keeps styleflo-staging Secret Manager refs. Not used at BUILD. |
| `NEXT_PUBLIC_META_*` | Public ids, not overridden | `NEXT_PUBLIC_META_APP_ID`, `NEXT_PUBLIC_META_ES_CONFIG_ID`, and `NEXT_PUBLIC_META_GRAPH_VERSION` stay in the base file (STYL-254). They are public client ids, not secrets. The dashboard hardcodes the same app id as a fallback, so a staging override would not keep it out of the bundle. Server-side Meta stays off without `META_APP_SECRET`. |

Plain `NEXT_PUBLIC_*` values live in **base** `apphosting.yaml` so App Hosting BUILD still sees them even if the backend Environment name is unset (that caused the `/login` prerender failure on build `f287d45b`). Production App Hosting (`styleflo-ai` / `delightful-kepler-1`, no environment name) reads that base file and does **not** merge `apphosting.staging.yaml`. The staging backend must keep Environment name `staging`, or the rollout tries to load the production-only secret names inside styleflo-staging and fails.

Production Cloud Run continues to use production secrets. `deploy.yml` typechecks on **Node 22** (aligned with `package.json` engines); deploy behaviour is otherwise unchanged. `deploy.yml` does **not** apply database migrations.

---

## Firebase App Hosting (STYL-203) — Stuart runbook

### Prerequisites (already done)

* Firebase project `styleflo-staging` on **Blaze**, budget alert from STYL-209.
* App Hosting backend **`delightful-kepler`**: region **europe-west4**, app root `/`, live branch `staging`, **automatic rollouts ON**.
* **Required:** Environment name **`staging`** (Settings → Environment) so `apphosting.staging.yaml` is merged for secrets. Public `NEXT_PUBLIC_*` also live in base `apphosting.yaml` as a safety net.
* Repo `apphosting.yaml` + `apphosting.staging.yaml` on `main`. Node **22** via `package.json` `engines.node`.

### Cloudflare Turnstile on staging (always-pass test keys)

Cloudflare’s documented **always-pass** pair works for staging QA. The site key and the secret key are different strings. `embed.js` inlines the site key into `/turnstile.html`. The secret is only for server-side siteverify.

| Role | Value |
| :--- | :--- |
| Site key (public, staging override) | `1x00000000000000000000AA` |
| Secret key (Secret Manager) | `1x0000000000000000000000000000000AA` |

`apphosting.staging.yaml` sets `NEXT_PUBLIC_TURNSTILE_SITE_KEY` to `1x00000000000000000000AA` (baked into `embed.js` and `widget.js` at App Hosting BUILD). The base `apphosting.yaml` value is left unchanged so production App Hosting (`styleflo-ai` / `delightful-kepler-1`) keeps its own value. Set `CLOUDFLARE_TURNSTILE_SECRET_KEY` to the matching secret. Do **not** use these always-pass keys in production.

### 1. Create the six core Secret Manager secrets

From a machine with Firebase CLI logged into the **styleflo-staging** Google account. Generate the two random signing/encryption keys locally first:

```bash
# Random keys (paste into the matching secrets:set prompts below)
openssl rand -hex 32   # → CHAT_SESSION_SIGNING_SECRET
openssl rand -hex 32   # → TOKEN_ENC_KEY
```

Then create each secret (prompts for the value; never commit values):

```bash
firebase apphosting:secrets:set NEXT_PUBLIC_SUPABASE_ANON_KEY --project styleflo-staging
firebase apphosting:secrets:set SUPABASE_SERVICE_ROLE_KEY --project styleflo-staging
firebase apphosting:secrets:set GEMINI_API_KEY --project styleflo-staging
firebase apphosting:secrets:set CLOUDFLARE_TURNSTILE_SECRET_KEY --project styleflo-staging
firebase apphosting:secrets:set CHAT_SESSION_SIGNING_SECRET --project styleflo-staging
firebase apphosting:secrets:set TOKEN_ENC_KEY --project styleflo-staging
```

Value sources:

* `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` — Supabase dashboard for project `lriugykhrfnnouexqqhm` (anon + service_role).
* `GEMINI_API_KEY` — Google AI Studio / Gemini API key used for staging (not the live production key if you want isolation).
* `CLOUDFLARE_TURNSTILE_SECRET_KEY` — use `1x0000000000000000000000000000000AA` for always-pass staging (see above).
* `CHAT_SESSION_SIGNING_SECRET` / `TOKEN_ENC_KEY` — from `openssl rand -hex 32` (unique to staging).

Aliases in yaml (same Secret Manager name, no extra create): `SUPABASE_ANON_KEY` → `NEXT_PUBLIC_SUPABASE_ANON_KEY`; `GOOGLE_GENERATIVE_AI_API_KEY` → `GEMINI_API_KEY`.

### 2. Grant the App Hosting backend access

```bash
firebase apphosting:secrets:grantaccess NEXT_PUBLIC_SUPABASE_ANON_KEY --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess SUPABASE_SERVICE_ROLE_KEY --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess GEMINI_API_KEY --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess CLOUDFLARE_TURNSTILE_SECRET_KEY --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess CHAT_SESSION_SIGNING_SECRET --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess TOKEN_ENC_KEY --backend delightful-kepler --project styleflo-staging
```

Alternatively, in Cloud Console → Secret Manager → each secret → Permissions → grant **Secret Manager Secret Accessor** to the App Hosting runtime service account (`firebase-app-hosting-compute@styleflo-staging.iam.gserviceaccount.com`).

### 3. Confirm Environment name is `staging` (Stuart — console)

Firebase console → App Hosting → backend `delightful-kepler` → **Settings → Environment** → Environment name = exactly **`staging`**.

Without that name, `apphosting.staging.yaml` is **not** merged (service-role and other secrets missing at RUNTIME). Public env is still applied from base `apphosting.yaml`.

### 4. Grant BUILD access for the anon key (Stuart — CLI if rollout still fails prerender)

`NEXT_PUBLIC_SUPABASE_ANON_KEY` must be available at **BUILD** (Next inlines `NEXT_PUBLIC_*` into prerendered pages). If Secret Manager access was only granted for runtime, re-run:

```bash
firebase apphosting:secrets:grantaccess NEXT_PUBLIC_SUPABASE_ANON_KEY --backend delightful-kepler --project styleflo-staging
```

### 5. Rollouts

Automatic rollouts are **ON** for branch `staging`. Merges to `staging` that pass Playwright deploy to `https://staging.styleflo.ai`. A manual rollout is still available if needed:

* Console: App Hosting → `delightful-kepler` → **Roll out** / create rollout from `staging`, **or**
* CLI: `firebase apphosting:rollouts:create delightful-kepler --git-branch staging --project styleflo-staging`

#### Build OOM / TypeScript heap (STYL-203)

App Hosting Cloud Build uses **e2-medium (~4 GB RAM)** by default (not configurable in `apphosting.yaml` today). Next 16’s embedded typecheck during `next build` OOMs at Node’s default ~2 GB heap after a successful compile.

`apphosting.yaml` therefore sets **BUILD-only**:

* `STYL_APPHOSTING_BUILD=1` → `next.config.ts` sets `typescript.ignoreBuildErrors` so App Hosting skips the duplicate `tsc` (CI **Typecheck and Playwright** and production `deploy.yml` still run `npm run typecheck`).
* `NODE_OPTIONS=--max-old-space-size=3072` → gives Turbopack headroom under the 4 GB VM (4 GB heap would be unsafe).

Neither variable is available at **RUNTIME** (Cloud Run staging stays at `memoryMiB: 1024`). Production Cloud Run Docker builds do **not** set `STYL_APPHOSTING_BUILD`, so they still typecheck inside `next build` after CI has already passed.

#### `/login` prerender + missing `NEXT_PUBLIC_*` (STYL-203)

Build `f287d45b` compiled in ~62s (heap fix) then failed prerendering `/login` because `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` were undefined at BUILD. `assert-staging-env.mjs` had passed because `APP_ENV` was unset when `apphosting.staging.yaml` was not merged.

Repo fix:

* Base `apphosting.yaml` carries staging plain `NEXT_PUBLIC_*` + anon secret with **BUILD + RUNTIME**.
* `/login`, `/register`, `/onboard` create the browser Supabase client lazily (`src/lib/supabase-browser.ts`) so prerender cannot throw.

#### Empty `value: ""` rejected by App Hosting (STYL-203)

Build `4c860af7` failed **before** building with: `Your apphosting.yaml file … is not formatted properly`. Cause: empty-string env values (`NEXT_PUBLIC_GA_MEASUREMENT_ID: ""` and similar analytics IDs). App Hosting forbids empty strings — omit unused variables instead.

CI: `npm run check:apphosting-yaml` (also in the Playwright workflow) validates `apphosting*.yaml` against the documented schema offline.

### 6. Smoke-check the staging URL

Open `https://staging.styleflo.ai`:

* Visible **STAGING** banner and `X-Robots-Tag: noindex`.
* Page source / network must **not** contain live ref `tkoasyjvrgaglofpzduq`.
* `/widget.js` loads; `/api/chatbots/<id>` returns staging data.
* Unset feature secrets (Stripe, Twilio, …) must **not** crash boot — those routes return errors / no-ops until secrets are added.

### Wired feature secrets (STYL-226)

`apphosting.staging.yaml` now references these Secret Manager **names** (plus the six core secrets above). Grant access if a rollout fails on a missing secret:

```bash
firebase apphosting:secrets:grantaccess STRIPE_SECRET_KEY --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess STRIPE_WEBHOOK_SECRET --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess TWILIO_ACCOUNT_SID --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess TWILIO_AUTH_TOKEN --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess VAPI_API_KEY --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess NEXT_PUBLIC_VAPI_PUBLIC_KEY --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess VAPI_MASTER_ASSISTANT_ID --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess VAPI_WEBHOOK_SECRET --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess VAPI_ORG_ID --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess MAILGUN_API_KEY --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess MAILGUN_DOMAIN --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess CRON_SECRET --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess GOOGLE_CLIENT_ID --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess GOOGLE_CLIENT_SECRET --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess MICROSOFT_CLIENT_ID --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess MICROSOFT_CLIENT_SECRET --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess ELEVENLABS_API_KEY --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess GOOGLE_PLACES_SERVER_API_KEY --backend delightful-kepler --project styleflo-staging
```

Aliases (same Secret Manager name, no extra create): `VAPI_PRIVATE_API_KEY` / `VAPI_PRIVATE_KEY` → `VAPI_API_KEY`; `VAPI_PUBLIC_KEY` → `NEXT_PUBLIC_VAPI_PUBLIC_KEY`. Do not add a third private-key alias.

Mailgun on staging uses the **EU** API (`api.eu.mailgun.net`, already in `src/lib/lead-notifier.ts`) and domain `staging.styleflo.ai`. Product Owner tests should use the agreed test inbox only.

Twilio bundle and address SIDs are **plain values** in yaml (Jira STYL-226 comment 10163), not secrets. Do not buy numbers. Do not copy production bundle SIDs.

`VOICE_ENABLED` is a **plain** App Hosting env value (`false` in `apphosting.staging.yaml`), not a Secret Manager reference, so rollouts do not fail on a missing secret. Leave it `false` until Vapi values are non-placeholder and not production IDs.

`VAPI_WEBHOOK_SECRET` is a Secret Manager reference. The staging rollout **will fail unless that secret already exists** and the backend has `grantaccess`. Create it before the next App Hosting rollout:

```bash
firebase apphosting:secrets:set VAPI_WEBHOOK_SECRET --project styleflo-staging
firebase apphosting:secrets:grantaccess VAPI_WEBHOOK_SECRET --backend delightful-kepler --project styleflo-staging
firebase apphosting:secrets:grantaccess VAPI_ORG_ID --backend delightful-kepler --project styleflo-staging
```

Web-call webhook auth: the browser must not create the Vapi call. `/api/voice/web-call` creates it server-side via `POST https://api.vapi.ai/call/web` using a short-lived **public** JWT (HS256, signed with the private key, claims `orgId` + `allowTransientAssistant`) and an `Origin` header matching the embed origin. The transient assistant is sealed with `server.headers['X-Vapi-Secret']` and `model.headers['X-Vapi-Secret']` from `VAPI_WEBHOOK_SECRET`. Requires **`VAPI_ORG_ID`** (Vapi organization UUID) plus **`VAPI_API_KEY`**. The widget only receives `id` and `webCallUrl`, then joins with `reconnect`.

Also set the **org-level Server URL** in the Vapi dashboard to `https://staging.styleflo.ai/api/webhooks/vapi` (production: `https://app.styleflo.ai/api/webhooks/vapi`) with an `X-Vapi-Secret` credential (Bearer Token credential, header name `X-Vapi-Secret`, Bearer prefix off). That covers dashboard test calls and any assistant or number that does not get a server URL from our API. On each saved assistant and each imported phone number, set the same Server URL and credential. Phone-number imports send the `X-Vapi-Secret` header from the server-side provision route. They do not send legacy `server.secret` or `serverUrl`. If `VAPI_WEBHOOK_SECRET` is missing, provisioning fails closed. Do not turn recording on.

`STRIPE_WEBHOOK_SECRET` is wired and verified with `stripe.webhooks.constructEvent`. Stuart creates the Stripe **test-mode** endpoint for `https://staging.styleflo.ai/api/webhooks/stripe`.

**Do not wire on staging:** WordPress publish secrets, `META_APP_SECRET`, any `sk_live_` Stripe name. The base file binds some of these for production. Staging neutralises them with plain-value overrides in `apphosting.staging.yaml`. Do not delete those overrides: App Hosting would then keep the base `secret:` entry and the styleflo-staging rollout would look up a secret this project does not have.

**Stripe go-live (production only):** base `apphosting.yaml` binds `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PORTAL_CONFIG_OWNER` and `STRIPE_PORTAL_CONFIG_ADMIN` to the `*_LIVE` secrets in `styleflo-ai`. `apphosting.staging.yaml` replaces all four with the styleflo-staging test-mode secrets of the same variable name; keep those overrides. Firebase console env on `delightful-kepler-1` takes precedence over the file, so the console entries for `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` (the `*_PREPROD` secrets) must be removed in the same go-live, or production keeps using Pre-Prod.

#### Meta / WhatsApp (still unwired)

`META_APP_SECRET` is overridden to a non-secret blank stand-in. Do not point it at a Secret Manager secret, and do not create one for staging in this setup. Embedded Signup can still see the public `NEXT_PUBLIC_META_*` ids from the base file. Token exchange and production webhook signatures stay off. `TOKEN_ENC_KEY` remains the existing staging secret.

#### WordPress (must stay unwired)

Do **not** run `secrets:set` / `grantaccess` for `WPMUDEV_WEBHOOK_SECRET`, `STYLEFLO_WP_API_SECRET`, or `STYLEFLO_WP_CREATE_BUSINESS_TOKEN`. Publishing is refused when `APP_ENV=staging` or when the token is missing. The staging override of `STYLEFLO_WP_CREATE_BUSINESS_TOKEN` is three spaces (trims to empty) and `WORDPRESS_SITE_URL` is `https://wordpress.invalid`, not `https://styleflo.ai`. Production still reads `STYLEFLO_WP_CREATE_BUSINESS_TOKEN` (not `STYLEFLO_WP_API_SECRET`) through `getWordpressPublishConfig` from the base file. Ops rotates that live value separately.

`TENANT_CREATED_WEBHOOK_SECRET` is overridden the same way (three spaces). The route trims it and `/api/webhooks/tenant-created` stays 401. Do not replace that override with a `secret:` line until Ops provisions a staging-only value. Callers that should succeed must send `Authorization: Bearer` with that secret.

STYL-252 restored `trigger_sync_tenant_to_wordpress`. The migration does not store a bearer. On each new tenant it reads Vault. It posts only when `tenant_created_webhook_environment` is exactly `staging` or `production` and `tenant_created_webhook_url` is exactly that environment's endpoint below. Any other URL (userinfo, trailing dot, query string, `http`, a different host), any other environment value, or a missing environment row does nothing. A missing secret does nothing.

Set these in the **staging** Supabase SQL editor (`styleflo-staging` / `lriugykhrfnnouexqqhm` only — never the live project) after choosing a staging-only bearer. Use the same bearer as `TENANT_CREATED_WEBHOOK_SECRET` once that app secret exists. Do not copy the production bearer.

```sql
select vault.create_secret(
  'https://staging.styleflo.ai/api/webhooks/tenant-created',
  'tenant_created_webhook_url',
  'STYL-252 staging tenant-created URL'
);
select vault.create_secret(
  '<staging-only TENANT_CREATED_WEBHOOK_SECRET>',
  'tenant_created_webhook_secret',
  'STYL-252 staging bearer'
);
select vault.create_secret(
  'staging',
  'tenant_created_webhook_environment',
  'STYL-252 staging host lock'
);
```

Vault names are unique. If a name already exists, update that row with `vault.update_secret(id, new_value, name, description)` instead of inserting a second secret.

Production (only when this migration is promoted, and only in the live SQL editor) needs the same three names: URL exactly `https://app.styleflo.ai/api/webhooks/tenant-created`, the existing production `TENANT_CREATED_WEBHOOK_SECRET`, and environment exactly `production`. Until those vault rows exist, sign-up does not call WordPress. Any other URL or environment value does nothing.

Local checks (this repo does not apply the migration to a hosted project):

```bash
npx supabase start
npm run env:local
npx playwright test tests/styl-252-wp-trigger-superadmin-guard.spec.ts
```

Staging checks after Ops applies the migration there (SQL editor, not this repo's CLI against live):

```sql
select has_column_privilege('authenticated', 'public.profiles', 'is_super_admin', 'UPDATE'); -- f
select has_column_privilege('authenticated', 'public.profiles', 'tenant_id', 'UPDATE');       -- f
select has_column_privilege('anon', 'public.profiles', 'is_super_admin', 'UPDATE');           -- f
select has_column_privilege('anon', 'public.profiles', 'tenant_id', 'UPDATE');                 -- f
-- A normal user's JWT update of is_super_admin or tenant_id must error.
-- service_role may still update both columns.
-- After the vault rows above, a test sign-up should show only the staging URL:
select url from private.tenant_created_webhook_dispatch order by id desc limit 5;
select url from net.http_request_queue order by id desc limit 5;
-- STYL-304: confirm the trigger sent Authorization Bearer (value is in vault only):
select d.tenant_id,
       q.headers ->> 'Authorization' as authorization_header
from private.tenant_created_webhook_dispatch d
join net.http_request_queue q on q.id = d.request_id
order by d.id desc
limit 5;
```

Vault secret **names** (values live in Supabase Vault / Firebase or Cloud Run secrets, never in git):

| Name | Purpose |
| :--- | :--- |
| `tenant_created_webhook_url` | Exact tenant-created app URL for this environment |
| `tenant_created_webhook_secret` | Bearer token; must match `TENANT_CREATED_WEBHOOK_SECRET` on the app host |
| `tenant_created_webhook_environment` | `staging` or `production` (pairs with URL allow-list) |

#### OpenClaw (optional, still unwired)

```bash
firebase apphosting:secrets:set OPENCLAW_BEARER_TOKEN --project styleflo-staging
firebase apphosting:secrets:grantaccess OPENCLAW_BEARER_TOKEN --backend delightful-kepler --project styleflo-staging
```

### Fallback if App Hosting + Next.js 16 cannot work

If the adapter still cannot build or serve Next.js 16 after the dependency fix: stop and use **Firebase Hosting** with a rewrite to a **Cloud Run** service in the staging project (**europe-west2**), built from the existing `Dockerfile` (with required build-args, no live fallbacks). Do not implement that fallback in this ticket unless Next 16 is proven incompatible.

### CI guard

`npm run check:staging-no-live-ref` (also in the Playwright workflow) fails if `tkoasyjvrgaglofpzduq` appears in `apphosting.yaml` or `apphosting.staging.yaml`.

## Aligning migration versions (`supabase migration repair`)

Staging was first built by applying every file under `supabase/migrations/` (70 files at main `d196328`). Version rows may use **today’s timestamps** in `supabase_migrations.schema_migrations` while **names** still match the repo files.

If the CLI complains that remote history diverges from local files:

```bash
# Inspect
npx supabase migration list --linked

# Mark a version as applied or reverted without re-running SQL
npx supabase migration repair --status applied <version>
npx supabase migration repair --status reverted <version>
```

Use repair only to align **bookkeeping**. Prefer applying new forward migrations (e.g. STYL-202 RLS/hardening) with `npm run db:reset -- --linked` on staging, or `supabase db push` after link — never against live from a developer machine.

## Deploy vs migrations

`.github/workflows/deploy.yml` (push to `main`) builds and deploys Cloud Run only. It does **not** run `supabase db push` or otherwise migrate live or staging. Schema changes ship as SQL files and are applied deliberately (local/CI reset, or an operator against staging).

## Seed mode (`app.seed_mode`)

`supabase/seed.sql` sets `app.seed_mode=on` while inserting fixtures so `handle_new_user` and `protect_super_admin_flag` skip signup provisioning / superadmin protection. The seed role is not the owner of `auth.users`, so disabling that trigger is not possible. Normal signups are unchanged when the GUC is unset or `off`.

`tenant_active_addons` has a unique constraint on `(tenant_id, addon_catalog_id)` so re-running seed does not duplicate the Acme `google_calendar_addon` row.

## STYL-243 — never run `20261024130000` on production

`supabase/migrations/20261024130000_styl202_addon_unique_and_helpers.sql` step 1 **DELETEs** duplicate `tenant_active_addons` rows, then adds `UNIQUE (tenant_id, addon_catalog_id)`. **Never apply that file to production** (`tkoasyjvrgaglofpzduq`). It would delete live rows. Leave the file in the repo (local and staging already applied it, and `supabase/seed.sql` relies on the full unique constraint). Do not edit it.

`20261109171005_styl242_243_tenant_active_addons_rls_and_unique.sql` supersedes that uniqueness step for production. Apply it to **staging first**. Step 0 refuses to run while two active rows share a bolt-on, and changes nothing. It deactivates (it does not delete) newer duplicates only when that same session has run `SELECT set_config('app.styl243_dedupe','deactivate_newer', false);`. Production currently has one active landline duplicate, so the migration stops there until Stuart chooses. Do not set that opt-in from this repo or from CI.

### Promoting the STYL-202 RLS migrations production is missing

Production's `schema_migrations` has none of the `styl202_*` versions. Staging has all four. On promote, apply the repo files production is missing in timestamp order, **excluding** `20261024130000_styl202_addon_unique_and_helpers.sql`:

1. `20261024120000_styl202_entitlement_tables_rls.sql` — SELECT policies. Safe to apply. The STYL-242 migration drops and recreates the same policy names, so either order leaves the same policies.
2. `20261024120100_styl202_security_definer_hardening.sql`
3. `20261024120200_styl202_seed_mode_guc.sql`
4. `20261109171005_styl242_243_tenant_active_addons_rls_and_unique.sql` — after the duplicate decision. This is the production uniqueness step.

Do not apply `20261024130000_styl202_addon_unique_and_helpers.sql` to production at any point in that list.

## STYL-249 / STYL-250 — pending cancel and audit RLS

`20261111084313_styl249_250_pending_cancel_and_audit_rls.sql` adds nullable `cancel_at_period_end` and `cancel_at` on `tenant_active_addons`, replaces `addon_audit_log` `USING (true)` with own-tenant and superadmin SELECT, and widens `addon_audit_log_action_check` so `addon_cancel_scheduled` / `addon_cancel_unscheduled` can be written. It does not delete rows and does not depend on `20261024130000`, `20261024120100`, or `20261024120200`.

Apply that named file on staging first. On production promote, apply this named file only — not a plain `supabase db push`, which would also pick up `20261024130000`. If `knowledge_sources` or `referral_clicks` exist, the file only enables RLS. It does not create those tables and it does not add JWT policies. Local and staging do not have them; that branch is a no-op.

## Meta data-deletion status (release 10006)

`20261113153132_meta_data_deletion_requests.sql` creates `meta_data_deletion_requests` for the opaque confirmation code and status returned to Meta. It does not store the Meta user id. RLS is enabled and grants are limited to `service_role`.

Apply that named file on staging first. Do not use `supabase db push` for it. Production promote, when this ships, uses the same named file.

## Empty historical migration

`20260712182829_add_chatbot_to_services_staff.sql` is intentionally empty; the real `chatbot_id` columns are added in `20260712183000_add_chatbot_id_to_services_staff.sql`. Do not edit the empty file (checksum already recorded on staging).

## Live schema drift (do not fix live here)

Live has tables that no repo migration creates. Capturing them later would need new migrations such as:

1. **`referral_clicks`** — used by `src/app/api/track/route.ts` (`chatbot_id`, `source_host`, plus typical `id` / `created_at`). Tracked under STYL-197 / STYL-207.
2. **`knowledge_sources`** — referenced on live only; app knowledge path uses `document_chunks`. Confirm live columns before writing a migration (STYL-197 / STYL-207).

Live also appears to track far fewer applied migration versions than the repo (hand-applied drift). Do not “repair” live from this workstream without an explicit STYL-197/207 plan.

## Mock model replies (STYL-199)

`ALLOW_MOCK_REPLY` lets automated tests supply `mockModelReply` / `mockPass2Reply` and the `x-mock-*` headers on the chat and voice routes. Those fields are honoured only when the value is `true` or `1` and `resolveAppEnv` is not production. Production Cloud Run must never set the flag. Do not add it to `apphosting.yaml` or `apphosting.staging.yaml` — staging salon traffic uses the real model. Playwright and the test file written by `npm run env:local` set it for the test process only.

## Follow-on: other production URLs (not this ticket)

Hard-coded `app.styleflo.ai` still appears in `src/lib/lead-notifier.ts`, dashboard help text, Meta webhook copy, and telephony provision fallbacks. Those do not steal a login session. Clean them up later; they are not blockers for the staging gate.
