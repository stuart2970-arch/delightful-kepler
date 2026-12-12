import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test.describe('CI Playwright misc shards', () => {
  test('validate partitions misc specs across misc-1..misc-N jobs', () => {
    const result = spawnSync('node', ['scripts/ci-playwright-groups.mjs', 'validate'], {
      encoding: 'utf8',
      cwd: process.cwd(),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/misc-1: \d+ spec file\(s\)/);
    expect(result.stdout).toMatch(/misc-5: \d+ spec file\(s\)/);

    const miscLine = result.stdout
      .split('\n')
      .find((line) => line.startsWith('misc: '));
    expect(miscLine).toBeTruthy();
    const miscTotal = Number(miscLine?.replace(/^misc: (\d+) spec file\(s\)$/, '$1'));
    const shardSum = [1, 2, 3, 4, 5].reduce((sum, shard) => {
      const line = result.stdout
        .split('\n')
        .find((l) => l.startsWith(`misc-${shard}: `));
      const count = Number(line?.replace(/^misc-\d+: (\d+) spec file\(s\)$/, '$1'));
      return sum + count;
    }, 0);
    expect(shardSum).toBe(miscTotal);
    expect(miscTotal).toBeGreaterThan(5);
  });

  test('playwright workflow matrix lists every misc shard from ci-playwright-groups', () => {
    const matrix = spawnSync('node', ['scripts/ci-playwright-groups.mjs', 'matrix-areas'], {
      encoding: 'utf8',
      cwd: process.cwd(),
    });
    expect(matrix.status, matrix.stderr).toBe(0);
    const areas = JSON.parse(matrix.stdout) as string[];
    const shardIds = areas.filter((id) => id.startsWith('misc-'));
    expect(shardIds.length).toBeGreaterThan(0);

    const workflow = readFileSync(join(process.cwd(), '.github/workflows/playwright.yml'), 'utf8');
    for (const id of shardIds) {
      expect(workflow).toContain(`- ${id}`);
    }
    expect(workflow).not.toMatch(/\n\s+-\s+misc\s*$/m);
  });
});