import { test, expect, type Page } from '@playwright/test';
import { createTestNormalUser, type TestUserSession } from './test-auth-helper';

const ACME = '10000000-0000-0000-0000-000000000001';
const HOME_URL = 'https://salon.example.test/';
const PAGE_URLS = [
  'https://salon.example.test/',
  'https://salon.example.test/services',
  'https://salon.example.test/about',
  'https://salon.example.test/contact',
  'https://salon.example.test/prices',
];

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill('Password123!');
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
}

async function openKnowledgeTab(page: Page) {
  await page.goto('/dashboard?tab=crawler');
  await expect(page.getByRole('heading', { name: 'Add Knowledge to Chatbot' })).toBeVisible({ timeout: 15000 });
  const select = page.locator('form select').first();
  await expect.poll(async () => select.locator('option').count()).toBeGreaterThan(1);
}

async function mockSitemapAndCrawl(page: Page, urls: string[], crawledUrls: string[]) {
  await page.route('**/api/sitemap/discover', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        urls,
        skipped: 0,
        message: `Found ${urls.length} pages to import.`,
      }),
    });
  });

  await page.route('**/api/ingest/shopify/analyze', async (route) => {
    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Not a Shopify store' }),
    });
  });

  await page.route('**/api/ingest/crawl', async (route) => {
    const body = route.request().postDataJSON() as { url?: string; dryRun?: boolean };
    if (body?.url && body.dryRun !== true) {
      crawledUrls.push(body.url);
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        chunksCount: 1,
        wouldInsertCount: 1,
        alreadyCoveredCount: 0,
        insertedCount: 1,
      }),
    });
  });
}

test.describe('STYL-518 sitemap knowledge import', () => {
  let owner: TestUserSession;

  test.beforeAll(async () => {
    owner = await createTestNormalUser(ACME);
  });

  test.afterAll(async () => {
    if (owner) await owner.cleanup();
  });

  test('Update Knowledge crawls every ticked sitemap page while the list is showing', async ({ page }) => {
    test.setTimeout(60_000);
    const crawledUrls: string[] = [];
    await mockSitemapAndCrawl(page, PAGE_URLS, crawledUrls);

    await signIn(page, owner.user.email);
    await openKnowledgeTab(page);

    await page.getByPlaceholder('https://example.com/about, https://example.com/pricing').fill(HOME_URL);
    await page.getByRole('button', { name: /Discover Sitemap/ }).click();
    await expect(page.getByRole('heading', { name: 'Select Pages to Ingest' })).toBeVisible();

    for (const url of PAGE_URLS) {
      const checkbox = page.getByRole('checkbox', { name: url, exact: true });
      if (await checkbox.isChecked()) {
        await checkbox.uncheck();
      }
    }

    const ticked = [
      'https://salon.example.test/services',
      'https://salon.example.test/about',
      'https://salon.example.test/contact',
    ];
    for (const url of ticked) {
      await page.getByRole('checkbox', { name: url, exact: true }).check();
    }

    await expect(page.getByRole('heading', { name: 'Select Pages to Ingest' })).toBeVisible();
    await page.getByRole('button', { name: 'Update Knowledge' }).click();

    await expect.poll(() => crawledUrls.slice().sort()).toEqual([...ticked].sort());
    await expect(page.getByText(/Initialising scraper for 3 URLs/)).toBeVisible();
    for (const url of ticked) {
      await expect(page.getByText(new RegExp(`Crawling ${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))).toBeVisible();
    }
    expect(crawledUrls).not.toContain(HOME_URL);
  });

  test('sitemap selection banner count matches Add Selected to Queue', async ({ page }) => {
    test.setTimeout(60_000);
    const manyUrls = Array.from({ length: 25 }, (_, index) => `https://salon.example.test/page-${index + 1}`);
    await mockSitemapAndCrawl(page, manyUrls, []);

    await signIn(page, owner.user.email);
    await openKnowledgeTab(page);

    await page.getByPlaceholder('https://example.com/about, https://example.com/pricing').fill(HOME_URL);
    await page.getByRole('button', { name: /Discover Sitemap/ }).click();
    await expect(page.getByRole('heading', { name: 'Select Pages to Ingest' })).toBeVisible();

    await page.getByRole('button', { name: 'Select Up To 20' }).click();
    await expect(page.getByRole('button', { name: 'Add Selected to Queue (20)' })).toBeVisible();
    await expect(page.getByText(/Selected the first 20 pages/)).toBeVisible();

    await page.getByRole('checkbox', { name: manyUrls[20], exact: true }).check();
    await page.getByRole('checkbox', { name: manyUrls[21], exact: true }).check();
    await page.getByRole('checkbox', { name: manyUrls[22], exact: true }).check();
    await page.getByRole('checkbox', { name: manyUrls[23], exact: true }).check();
    await page.getByRole('checkbox', { name: manyUrls[24], exact: true }).check();

    const queueButton = page.getByRole('button', { name: /Add Selected to Queue \(\d+\)/ });
    await expect(queueButton).toHaveText('Add Selected to Queue (25)');
    await expect(page.getByText(/Selected 25 pages/)).toBeVisible();

    await queueButton.click();
    const urlBox = page.getByPlaceholder('https://example.com/about, https://example.com/pricing');
    for (const url of manyUrls) {
      await expect(urlBox).toHaveValue(new RegExp(url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
  });
});
