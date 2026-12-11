# SMS appointment reminders

Staging only until Stuart says yes for production. Do not run `supabase db push`. Do not point this at the live project.

## Kill switch

| Variable | Staging (`apphosting.staging.yaml`) | Production (`apphosting.yaml`) |
| --- | --- | --- |
| `SMS_REMINDERS_ENABLED` | `true` | `false` |

Any value other than the exact string `true` (including unset) sends nothing. The sweep still returns HTTP 200 so Cloud Scheduler does not retry.

`CRON_SECRET` is already bound in both App Hosting files. The sweep expects `Authorization: Bearer <CRON_SECRET>`.

## Sweep

`POST /api/reminders/sweep` every 10 minutes. It creates missing `appointment_reminders` rows for upcoming bookings of tenants who have reminders on, then sends rows whose `scheduled_for` has passed. A conditional update to `claimed` stops two sweeps sending the same row.

Before a send it checks, and otherwise marks the row `skipped` with a reason:

- reminders are on
- the tenant has a StyleFlo mobile number (the From address)
- the customer phone is a UK mobile and is not opted out (`isSmsOptedOut` in `src/lib/sms/sms-opt-out.ts`)
- `checkSmsAllowance` passes
- the current time is outside quiet hours (21:00–08:00 UK)

Cancelled or moved bookings are skipped. The Twilio SID and segment count are stored on a successful send. Delivery updates arrive at `POST /api/webhooks/twilio/status`.

## Cloud Scheduler (not created by this repo)

Create this job for **staging only**. Do not create the production job until Stuart says yes.

```bash
gcloud scheduler jobs create http sms-reminder-sweep \
  --project=styleflo-staging \
  --location=europe-west2 \
  --schedule="*/10 * * * *" \
  --time-zone="Europe/London" \
  --uri="https://staging.styleflo.ai/api/reminders/sweep" \
  --http-method=POST \
  --headers="Authorization=Bearer ${CRON_SECRET}"
```

Use the staging `CRON_SECRET` value from Secret Manager. Do not paste it into the repo.

## Delivery status

`POST /api/webhooks/twilio/status` is the `statusCallback` on each reminder. It lives under `/api/webhooks/`, so the signed-out route sweep treats it as vendor traffic. Twilio's signature is the gate, checked the same way as the inbound SMS webhook. The route stores `queued`, `sent`, `delivered`, `undelivered`, or `failed` on `twilio_delivery_status`. `undelivered` and `failed` set the reminder to `failed` and keep the Twilio error code. Error `21610` calls `recordSmsOptOut` (the stub until STYL-462). There is no scheduler job for this route.

## Opt-out

`src/lib/sms/sms-opt-out.ts` is a stub so reminders work before STYL-462. That ticket should replace `isSmsOptedOut` and `recordSmsOptOut` in the same file (same arguments). The stub treats nobody as opted out and does not write a suppression row for Twilio error 21610.
