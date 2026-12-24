#!/usr/bin/env node
/**
 * CI Playwright area groups: each spec file belongs to exactly one group.
 * The `misc` group is a catch-all for files not matched by earlier groups.
 */
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '..');
const testsDir = join(root, 'tests');

/** Parallel CI jobs for the catch-all `misc` group (keep in sync with playwright.yml matrix). */
export const MISC_SHARD_COUNT = 5;

const MISC_SHARD_RE = /^misc-(\d+)$/;

/**
 * @returns {string[]}
 */
export function miscShardAreaIds() {
  return Array.from({ length: MISC_SHARD_COUNT }, (_, i) => `misc-${i + 1}`);
}

/**
 * @param {string} areaId
 * @returns {{ baseId: string, miscShard: number | null }}
 */
export function parsePlaywrightAreaId(areaId) {
  const shardMatch = MISC_SHARD_RE.exec(areaId);
  if (shardMatch) {
    return { baseId: 'misc', miscShard: Number(shardMatch[1]) };
  }
  return { baseId: areaId, miscShard: null };
}

/**
 * Deterministic shard buckets for misc specs (sorted paths, round-robin by index).
 * @param {string[]} miscPaths
 * @param {number} shardIndex 1-based
 * @param {number} shardCount
 */
export function miscPathsForShard(miscPaths, shardIndex, shardCount) {
  if (!Number.isInteger(shardIndex) || shardIndex < 1 || shardIndex > shardCount) {
    throw new Error(`Invalid misc shard index: ${shardIndex} (count ${shardCount})`);
  }
  const bucket = shardIndex - 1;
  return miscPaths.filter((_, i) => i % shardCount === bucket);
}

/**
 * Matrix area ids for `.github/workflows/playwright.yml` (non-misc areas + misc shards).
 * @returns {string[]}
 */
export function ciPlaywrightMatrixAreaIds() {
  const nonMisc = CI_PLAYWRIGHT_GROUPS.filter((g) => g.id !== 'misc').map((g) => g.id);
  return [...nonMisc, ...miscShardAreaIds()];
}

/** @type {{ id: string, label: string, matchers: RegExp[], catchAll?: boolean }[]} */
export const CI_PLAYWRIGHT_GROUPS = [
  {
    id: 'booking-calendar',
    label: 'Booking & calendar',
    matchers: [
      /tests\/styl-182-calendar-booking\.spec\.ts$/,
      /tests\/styl-284-book-meeting-hardening\.spec\.ts$/,
      /tests\/styl-189-ingest-dedupe\.spec\.ts$/,
      /tests\/styl-195-check-availability\.spec\.ts$/,
      /tests\/styl-244-rota-roundtrip\.spec\.ts$/,
      /tests\/styl-245-opening-hours\.spec\.ts$/,
      /tests\/styl-266-create-booking-auth\.spec\.ts$/,
      /tests\/styl-407-rwg-check-availability\.spec\.ts$/,
      /tests\/styl-416-rwg-ui-hidden\.spec\.ts$/,
      /tests\/styl-416-rwg-feeds-disabled\.spec\.ts$/,
      /tests\/styl-412-staff-token-grants\.spec\.ts$/,
      /tests\/styl-289-integration-status-auth\.spec\.ts$/,
      /tests\/styl-293-evening-slot-booking\.spec\.ts$/,
      /tests\/styl-389-booking-manage\.spec\.ts$/,
      /tests\/styl-456-reschedule-push-race\.spec\.ts$/,
      /tests\/styl-392-cancelled-slot-availability\.spec\.ts$/,
      /tests\/styl-372-prod-smoke\.spec\.ts$/,
      /tests\/styl-404-calendar-push-sync\.spec\.ts$/,
      /tests\/scheduling-verification\.spec\.ts$/,
      /tests\/multi-colleague\.spec\.ts$/,
      /tests\/voice-availability\.spec\.ts$/,
      /tests\/integrations\.spec\.ts$/,
      /tests\/unit\/appointment-calendar-sync\.spec\.ts$/,
      /tests\/unit\/availability\.spec\.ts$/,
      /tests\/unit\/booking-confirmation-email\.spec\.ts$/,
      /tests\/unit\/manage-token-url\.spec\.ts$/,
      /tests\/unit\/styl-404-calendar-push-sync\.spec\.ts$/,
      /tests\/unit\/designmynight-client\.spec\.ts$/,
      /tests\/unit\/designmynight-config\.spec\.ts$/,
      /tests\/unit\/designmynight-dashboard\.spec\.ts$/,
      /tests\/designmynight-dashboard\.spec\.ts$/,
      /tests\/designmynight-rwg-feeds\.spec\.ts$/,
    ],
  },
  {
    id: 'chat-widget',
    label: 'Chat & widget',
    matchers: [
      /tests\/chatbot\.spec\.ts$/,
      /tests\/chat-unfinished-tool-tag\.spec\.ts$/,
      /tests\/homepage-widget\.spec\.ts$/,
      /tests\/greeting\.spec\.ts$/,
      /tests\/knowledge-base\.spec\.ts$/,
      /tests\/styl-518-sitemap-knowledge-import\.spec\.ts$/,
      /tests\/styl-190-phone-calls-channel\.spec\.ts$/,
      /tests\/styl-197-usage-metering\.spec\.ts$/,
      /tests\/styl-199-mock-reply-guard\.spec\.ts$/,
      /tests\/styl-233-chat-reply-complete\.spec\.ts$/,
      /tests\/styl-240-prompt-leak-guard\.spec\.ts$/,
      /tests\/styl-241-text-chat-no-voice\.spec\.ts$/,
      /tests\/styl-247-preview-inbox\.spec\.ts$/,
      /tests\/styl-247-receptionist-preview\.spec\.ts$/,
      /tests\/styl-271-widget-channel-lead\.spec\.ts$/,
      /tests\/styl-295-296-voice-minute-gate\.spec\.ts$/,
      /tests\/styl-361-turnstile-iframe\.spec\.ts$/,
      /tests\/styl-turnstile-prewarm-mobile\.spec\.ts$/,
      /tests\/styl-226-widget-turnstile\.spec\.ts$/,
      /tests\/styl-226-widget-voice-recording\.spec\.ts$/,
      /tests\/openclaw\.spec\.ts$/,
      /tests\/unit\/lead-notifier-html\.spec\.ts$/,
      /tests\/styl-292-lead-email-columns\.spec\.ts$/,
      /tests\/unit\/styl-310-conversation-metering\.spec\.ts$/,
      /tests\/unit\/styl-425-gemini-chat-persist\.spec\.ts$/,
    ],
  },
  {
    id: 'billing-stripe-entitlements',
    label: 'Billing, Stripe & entitlements',
    matchers: [
      /tests\/addon-text\.spec\.ts$/,
      /tests\/addons-sliding-scale\.spec\.ts$/,
      /tests\/billing-checkout-auth\.spec\.ts$/,
      /tests\/styl-177-pack-text\.spec\.ts$/,
      /tests\/styl-179-disabled-addons\.spec\.ts$/,
      /tests\/styl-197-entitlement-rls\.spec\.ts$/,
      /tests\/styl-200-billing-account-tab\.spec\.ts$/,
      /tests\/styl-202-entitlement-rls\.spec\.ts$/,
      /tests\/styl-218-knowledge-items-billing\.spec\.ts$/,
      /tests\/styl-242-billing-already-included\.spec\.ts$/,
      /tests\/styl-242-entitlement-rls\.spec\.ts$/,
      /tests\/styl-243-bolt-on-activation-idempotent\.spec\.ts$/,
      /tests\/styl-142-stripe-invoice-presentation\.spec\.ts$/,
      /tests\/styl-249-billing-pending-cancel\.spec\.ts$/,
      /tests\/styl-249-pending-cancel-webhook\.spec\.ts$/,
      /tests\/styl-312-legacy-voice-cap\.spec\.ts$/,
      /tests\/styl-voice-pack-dashboard-banner\.spec\.ts$/,
      /tests\/styl-457-voice-packs-landline\.spec\.ts$/,
      /tests\/styl-463-sms-metering\.spec\.ts$/,
      /tests\/sms-allowance-runout\.spec\.ts$/,
      /tests\/sms-auto-topup\.spec\.ts$/,
      /tests\/voice-auto-topup\.spec\.ts$/,
      /tests\/unit\/sms-auto-topup\.spec\.ts$/,
      /tests\/unit\/voice-auto-topup\.spec\.ts$/,
      /tests\/unit\/auto-topup-stripe\.spec\.ts$/,
      /tests\/unit\/sms-runout\.spec\.ts$/,
      /tests\/styl-472-474-sms-voice-thresholds\.spec\.ts$/,
      /tests\/unit\/usage-threshold-notify\.spec\.ts$/,
      /tests\/unit\/sms-allowance\.spec\.ts$/,
      /tests\/unit\/sms-segments\.spec\.ts$/,
      /tests\/unit\/styl-voice-gate-dashboard-allowance\.spec\.ts$/,
      /tests\/unit\/styl-308-monthly-credit-policy\.spec\.ts$/,
      /tests\/styl-261-webhook-cancel-race\.spec\.ts$/,
      /tests\/styl-279-stripe-webhook-event-idempotency\.spec\.ts$/,
      /tests\/styl-274-failed-payment-state\.spec\.ts$/,
      /tests\/styl-460-trial-end-payment-failure\.spec\.ts$/,
      /tests\/styl-275-account-closure\.spec\.ts$/,
      /tests\/styl-385-credit-grant-idempotency\.spec\.ts$/,
      /tests\/styl-226-addon-subscription-status\.spec\.ts$/,
      /tests\/styl-226-stripe-webhook-signature\.spec\.ts$/,
      /tests\/unit\/bolton-activation\.spec\.ts$/,
      /tests\/unit\/styl-309-tier-voice-grant\.spec\.ts$/,
      /tests\/unit\/styl-142-checkout-invoice-presentation\.spec\.ts$/,
      /tests\/unit\/styl-142-stripe-checkout-customer\.spec\.ts$/,
      /tests\/styl-414-stripe-customer-race\.spec\.ts$/,
      /tests\/styl-413-subscribe-foundation\.spec\.ts$/,
      /tests\/styl-439-foundation-checkout-gate\.spec\.ts$/,
      /tests\/styl-441-stale-checkout-next\.spec\.ts$/,
      /tests\/unit\/styl-439-signup-checkout-trial\.spec\.ts$/,
      /tests\/styl-441-payment-confirmed-trial\.spec\.ts$/,
      /tests\/unit\/styl-441-trial-invoice-status\.spec\.ts$/,
      /tests\/unit\/embedded-checkout\.spec\.ts$/,
      /tests\/unit\/embedded-checkout-page-copy\.spec\.ts$/,
      /tests\/styl-embedded-checkout-heading\.spec\.ts$/,
      /tests\/styl-addon-upsell-embedded-checkout\.spec\.ts$/,
      /tests\/billing-return-activation-poll\.spec\.ts$/,
      /tests\/billing-checkout-after-handoff\.spec\.ts$/,
      /tests\/styl-billing-manual-invoice-packs\.spec\.ts$/,
      /tests\/unit\/telephony-mobile-catalogue-copy\.spec\.ts$/,
      /tests\/unit\/styl-439-public-callback-origin\.spec\.ts$/,
      /tests\/unit\/styl-420-421-signup-auth\.spec\.ts$/,
      /tests\/security-hardening-checkout\.spec\.ts$/,
    ],
  },
  {
    id: 'auth',
    label: 'Auth & session',
    matchers: [
      /tests\/auth\.spec\.ts$/,
      /tests\/business-category-registration\.spec\.ts$/,
      /tests\/unit\/business-category\.spec\.ts$/,
      /tests\/styl-225-banned-names\.spec\.ts$/,
      /tests\/crypto\.spec\.ts$/,
      /tests\/styl-228-magic-link-auth\.spec\.ts$/,
      /tests\/styl-265-batch4a-toggles\.spec\.ts$/,
      /tests\/styl-228-turnstile-site-key\.spec\.ts$/,
      /tests\/styl-231-google-sign-in-scopes\.spec\.ts$/,
      /tests\/embed-iframe-return\.spec\.ts$/,
      /tests\/styl-226-app-origin\.spec\.ts$/,
      /tests\/unit\/embed-sf-path-next\.spec\.ts$/,
      /tests\/styl-239-tenant-created-auth\.spec\.ts$/,
      /tests\/styl-287-tenant-settings-auth\.spec\.ts$/,
      /tests\/styl-288-conversations-auth\.spec\.ts$/,
      /tests\/styl-290-oauth-callback-auth\.spec\.ts$/,
      /tests\/styl-354-dashboard-save-auth\.spec\.ts$/,
      /tests\/styl-361-staging-turnstile-sitekey\.spec\.ts$/,
      /tests\/meta-pixel-consent\.spec\.ts$/,
    ],
  },
  {
    id: 'admin-superadmin',
    label: 'Admin & superadmin',
    matchers: [
      /tests\/superadmin-auth\.spec\.ts$/,
      /tests\/telephony-deprovision-auth\.spec\.ts$/,
      /tests\/styl-194-account-ownership\.spec\.ts$/,
      /tests\/styl-203-firebase-app-hosting\.spec\.ts$/,
      /tests\/styl-203-staging-core-secrets\.spec\.ts$/,
      /tests\/styl-210-live-supabase-guard\.spec\.ts$/,
      /tests\/styl-436-dev-safety-scripts\.spec\.ts$/,
      /tests\/unit\/styl-436-dev-safety\.spec\.ts$/,
      /tests\/styl-250-addon-audit-rls\.spec\.ts$/,
      /tests\/styl-251-wordpress-publish-rollback\.spec\.ts$/,
      /tests\/styl-252-wp-trigger-superadmin-guard\.spec\.ts$/,
      /tests\/styl-298-wpmudev-webhook-auth\.spec\.ts$/,
      /tests\/styl-299-data-deletion-signed-request\.spec\.ts$/,
      /tests\/styl-304-tenant-created-bearer\.spec\.ts$/,
      /tests\/styl-397-service-role-table-grants\.spec\.ts$/,
      /tests\/styl-238-no-wp-token-literal\.spec\.ts$/,
      /tests\/styl-226-telephony-deprovision\.spec\.ts$/,
      /tests\/styl-226-telephony-provision-route\.spec\.ts$/,
      /tests\/styl-226-telephony-provision-safety\.spec\.ts$/,
      /tests\/styl-telephony-provision-vapi-name\.spec\.ts$/,
      /tests\/styl-226-wordpress-disabled-on-staging\.spec\.ts$/,
      /tests\/styl-371-visitor-legal-pages\.spec\.ts$/,
      /tests\/system-email-.*\.spec\.ts$/,
      /tests\/styl-265-batch4-notices\.spec\.ts$/,
      /tests\/styl-263-.*\.spec\.ts$/,
      /tests\/styl-264-.*\.spec\.ts$/,
      /tests\/styl-335-349-calendar-oauth-audit\.spec\.ts$/,
    ],
  },
  {
    id: 'voice-telephony-vapi',
    label: 'Voice, telephony & Vapi',
    matchers: [
      /tests\/styl-vapi-end-of-call-ingest\.spec\.ts$/,
      /tests\/styl-vapi-web-call-guard\.spec\.ts$/,
      /tests\/styl-432-vapi-call-delete\.spec\.ts$/,
      /tests\/styl-433-vapi-webhook-health\.spec\.ts$/,
      /tests\/vapi-webhook-secret-prod-apphosting\.spec\.ts$/,
      /tests\/styl-245-voice-hours\.spec\.ts$/,
      /tests\/styl-315-foundation-voice-renewal\.spec\.ts$/,
      /tests\/styl-384-vapi-no-recording\.spec\.ts$/,
      /tests\/styl-388-voice-diagnostics\.spec\.ts$/,
      /tests\/styl-401-315-dashboard-copy\.spec\.ts$/,
      /tests\/styl-226-vapi-no-prod-fallback\.spec\.ts$/,
      /tests\/styl-226-vapi-webhook-auth\.spec\.ts$/,
      /tests\/styl-226-voice-gate\.spec\.ts$/,
      /tests\/styl-226-voice-log-hygiene\.spec\.ts$/,
      /tests\/styl-226-inbound-schema\.spec\.ts$/,
      /tests\/styl-452-ambient-audio-levels\.spec\.ts$/,
      /tests\/styl-453-voice-booking-turns\.spec\.ts$/,
      /tests\/unit\/styl-453-voice-start-speaking-plan\.spec\.ts$/,
    ],
  },
  {
    id: 'channels-meta-whatsapp',
    label: 'Channels (Meta, WhatsApp, Twilio)',
    matchers: [
      /tests\/twilio-sms\.spec\.ts$/,
      /tests\/styl-461-sms-booking\.spec\.ts$/,
      /tests\/styl-461-sms-idle-thread\.spec\.ts$/,
      /styl-462-sms-opt-out\.spec\.ts$/,
      /tests\/sms-reminders-settings\.spec\.ts$/,
      /tests\/sms-reminder-message\.spec\.ts$/,
      /tests\/sms-reminders-sweep\.spec\.ts$/,
      /tests\/sms-status-callback\.spec\.ts$/,
      /tests\/unit\/sms-reminder-schedule\.spec\.ts$/,
      /tests\/twilio-whatsapp-verification\.spec\.ts$/,
      /tests\/whatsapp-onboard-webhook\.spec\.ts$/,
      /tests\/whatsapp-purge\.spec\.ts$/,
      /tests\/whatsapp-ui\.spec\.ts$/,
      /tests\/whatsapp-connect-signup\.spec\.ts$/,
      /tests\/unit\/meta-messaging-status\.spec\.ts$/,
      /tests\/wa-4-whatsapp-reply-engine\.spec\.ts$/,
      /tests\/unit\/wa-4-whatsapp-session-window\.spec\.ts$/,
      /tests\/meta-data-deletion-erasure\.spec\.ts$/,
      /tests\/meta-webhook-signature\.spec\.ts$/,
      /tests\/styl-219-meta-channel-labels\.spec\.ts$/,
      /tests\/unit\/styl-256-whatsapp-templates\.spec\.ts$/,
      /tests\/whatsapp-template-status\.spec\.ts$/,
      /tests\/unit\/whatsapp-template-status\.spec\.ts$/,
      /tests\/wa-1-whatsapp-tenant-resolution\.spec\.ts$/,
      /tests\/wa-2-whatsapp-entitlement-gate\.spec\.ts$/,
      /tests\/wa-3-whatsapp-allowance-metering\.spec\.ts$/,
      /tests\/wa-10-whatsapp-usage-card\.spec\.ts$/,
    ],
  },
  {
    id: 'misc',
    label: 'Other / misc',
    catchAll: true,
    matchers: [],
  },
];

function listSpecFiles(dir = testsDir, base = testsDir) {
  /** @type {string[]} */
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listSpecFiles(full, base));
      continue;
    }
    if (name.endsWith('.spec.ts')) {
      out.push(relative(root, full).split('\\').join('/'));
    }
  }
  return out.sort();
}

/**
 * @param {string} relPath
 * @returns {string | null}
 */
export function groupForSpec(relPath) {
  const normalized = relPath.split('\\').join('/');
  for (const group of CI_PLAYWRIGHT_GROUPS) {
    if (group.catchAll) continue;
    if (group.matchers.some((re) => re.test(normalized))) {
      return group.id;
    }
  }
  const misc = CI_PLAYWRIGHT_GROUPS.find((g) => g.catchAll);
  return misc ? misc.id : null;
}

export function buildAssignmentMap() {
  const files = listSpecFiles();
  /** @type {Record<string, string[]>} */
  const byGroup = {};
  for (const g of CI_PLAYWRIGHT_GROUPS) {
    byGroup[g.id] = [];
  }
  /** @type {Record<string, string>} */
  const fileToGroup = {};
  for (const file of files) {
    const g = groupForSpec(file);
    if (!g) {
      throw new Error(`No group for ${file}`);
    }
    fileToGroup[file] = g;
    byGroup[g].push(file);
  }
  return { files, fileToGroup, byGroup };
}

export function validateCiPlaywrightGroups() {
  const { files, fileToGroup, byGroup } = buildAssignmentMap();
  const errors = [];
  const seen = new Map();
  const miscPaths = byGroup.misc ?? [];

  const miscShardUnion = new Set();
  for (let shard = 1; shard <= MISC_SHARD_COUNT; shard += 1) {
    for (const path of miscPathsForShard(miscPaths, shard, MISC_SHARD_COUNT)) {
      if (miscShardUnion.has(path)) {
        errors.push(`${path}: appears in more than one misc shard`);
      }
      miscShardUnion.add(path);
    }
  }
  for (const path of miscPaths) {
    if (!miscShardUnion.has(path)) {
      errors.push(`${path}: missing from misc shard partition`);
    }
  }

  for (const file of files) {
    const group = fileToGroup[file];
    const matches = CI_PLAYWRIGHT_GROUPS.filter(
      (g) => !g.catchAll && g.matchers.some((re) => re.test(file)),
    );
    if (matches.length > 1) {
      errors.push(`${file}: matched more than one group: ${matches.map((m) => m.id).join(', ')}`);
    }
    if (!group) {
      errors.push(`${file}: not assigned to any group`);
    }
    seen.set(file, group);
  }

  const assigned = new Set(files);
  if (assigned.size !== files.length) {
    errors.push('Duplicate paths in spec list');
  }

  for (const [file, group] of seen) {
    if (!byGroup[group]?.includes(file)) {
      errors.push(`${file}: internal map inconsistency`);
    }
  }

  return { ok: errors.length === 0, errors, files, fileToGroup, byGroup };
}

/**
 * @param {string} groupId
 * @returns {string[]}
 */
export function testPathsForGroup(groupId) {
  const { baseId, miscShard } = parsePlaywrightAreaId(groupId);
  const { byGroup } = buildAssignmentMap();
  const paths = byGroup[baseId];
  if (!paths) {
    throw new Error(`Unknown CI Playwright group: ${groupId}`);
  }
  if (miscShard !== null) {
    return miscPathsForShard(paths, miscShard, MISC_SHARD_COUNT);
  }
  return paths;
}

function isMain() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  return import.meta.url === pathToFileURL(argv1).href;
}

if (isMain()) {
  const mode = process.argv[2] || 'validate';
  if (mode === 'validate') {
    const result = validateCiPlaywrightGroups();
    if (!result.ok) {
      for (const err of result.errors) {
        console.error(err);
      }
      process.exit(1);
    }
    for (const group of CI_PLAYWRIGHT_GROUPS) {
      const paths = result.byGroup[group.id];
      console.log(`${group.id}: ${paths.length} spec file(s)`);
    }
    for (let shard = 1; shard <= MISC_SHARD_COUNT; shard += 1) {
      const shardPaths = miscPathsForShard(
        result.byGroup.misc,
        shard,
        MISC_SHARD_COUNT,
      );
      console.log(`misc-${shard}: ${shardPaths.length} spec file(s)`);
    }
    console.log(`Total: ${result.files.length} spec file(s)`);
    process.exit(0);
  }
  if (mode === 'matrix-areas') {
    console.log(JSON.stringify(ciPlaywrightMatrixAreaIds()));
    process.exit(0);
  }
  if (mode === 'report') {
    const result = validateCiPlaywrightGroups();
    console.log(JSON.stringify(result.byGroup, null, 2));
    process.exit(result.ok ? 0 : 1);
  }
  if (mode === 'list-files') {
    const groupId = process.argv[3];
    if (!groupId) {
      console.error('Usage: node scripts/ci-playwright-groups.mjs list-files <area-id>');
      process.exit(2);
    }
    const paths = testPathsForGroup(groupId);
    process.stdout.write(`${paths.join(' ')}\n`);
    process.exit(0);
  }
  console.error(`Usage: node scripts/ci-playwright-groups.mjs [validate|report|list-files <area-id>]`);
  process.exit(2);
}