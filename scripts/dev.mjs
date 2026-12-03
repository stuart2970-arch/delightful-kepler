#!/usr/bin/env node
/**
 * STYL-436: Safe local development entrypoint.
 * Ensures `.env.local` exists and is not the live Supabase project, then
 * runs the shared dev-safety guard and starts `next dev`.
 *
 * `next dev` / `npm run test:server` are also covered in-app via
 * `src/instrumentation.ts`.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertDevSafety,
  isLiveSupabaseUrl,
  mergeNextDevEnv,
} from '../src/lib/env/dev-safety.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

export function parseDevArgs(argv) {
  const nextArgs = [];
  let checkOnly = false;
  let envDir = root;
  const args = [...argv];
  while (args.length) {
    const token = args.shift();
    if (token === '--check-only') checkOnly = true;
    else if (token === '--env-dir') envDir = path.resolve(args.shift() || envDir);
    else nextArgs.push(token);
  }
  return { checkOnly, envDir, nextArgs };
}

function ensureLocalEnv(envDir) {
  const envLocalPath = path.join(envDir, '.env.local');
  const existing = fs.existsSync(envLocalPath)
    ? mergeNextDevEnv(envDir, {})
    : {};
  const url = existing.NEXT_PUBLIC_SUPABASE_URL || existing.SUPABASE_URL;

  if (!fs.existsSync(envLocalPath) || !url || isLiveSupabaseUrl(url)) {
    if (isLiveSupabaseUrl(url)) {
      console.error(
        '[dev] .env.local currently points at the LIVE Supabase project. Regenerating a safe env…',
      );
    } else {
      console.log('[dev] .env.local missing or incomplete. Generating a safe env…');
    }
    const result = spawnSync(
      process.execPath,
      [path.join(root, 'scripts/write-local-env.mjs'), '--dir', envDir, '--skip-test'],
      {
        cwd: root,
        stdio: 'inherit',
      },
    );
    if (result.status !== 0) {
      console.error(
        '[dev] Could not create a safe .env.local. Add `.env.staging.local` (staging) or run `npx supabase start` then `npm run env:local -- --local`.',
      );
      process.exit(result.status || 1);
    }
  }
}

function runGuard(envDir) {
  const merged = mergeNextDevEnv(envDir, process.env);
  const envForGuard = {
    ...merged,
    NODE_ENV: merged.NODE_ENV || 'development',
  };
  try {
    assertDevSafety(envForGuard, console);
  } catch {
    process.exit(1);
  }
  const url = merged.NEXT_PUBLIC_SUPABASE_URL || merged.SUPABASE_URL;
  console.log(`[dev] Using Supabase at ${url || '(unset)'}`);
}

const { checkOnly, envDir, nextArgs } = parseDevArgs(process.argv.slice(2));
ensureLocalEnv(envDir);
runGuard(envDir);

if (checkOnly) {
  process.exit(0);
}

const child = spawn('npx', ['next', 'dev', ...nextArgs], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
