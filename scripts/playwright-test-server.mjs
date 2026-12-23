#!/usr/bin/env node
/**
 * Playwright test server. Cloud Agent pre-push sets PLAYWRIGHT_WEBPACK=true
 * so the signed-out API sweep stays inside the VM memory limit. CI leaves
 * the flag unset and keeps the default Turbopack dev server.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nextBin = path.join(root, 'node_modules', '.bin', 'next');
const args = ['dev', '-p', '3001'];
if (process.env.PLAYWRIGHT_WEBPACK === 'true') {
  args.push('--webpack');
}

const child = spawn(nextBin, args, {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
