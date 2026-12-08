# StyleFlo production release checklist

Use this list before merging **`staging` → `main`** and deploying production (STYL-433).

## Voice and telephony

### Landline phone-call smoke test (manual)

After staging looks good and before production cutover:

1. Place a **short inbound call** to a **staging** UK landline number wired through Vapi (not the production shared number `3829bd68-*`).
2. Wait past the greeting and speak once so the bot replies at least once.
3. Hang up and confirm the call **endedReason** in Vapi dashboard / stored ingest is **not** a `pipeline-error*` reason (especially not `pipeline-error-custom-llm-401*`).
4. **Delete the test call** in the Vapi dashboard so logs stay tidy.

Do **not** run automated Vapi sweeps or dial production numbers from CI.

## Pre-merge checks

- Playwright **test:e2e** green on the release PR (`staging` → `main`).
- Superadmin **Connected accounts** shows Vapi balance or “Balance not available” (not a false “Pay-As-You-Go” healthy state when the org API did not return credits).
- Vapi webhook health (ops) reports no fixed assistants on inbound numbers and matching `X-Vapi-Secret` on assistant-request URLs.