import { expect, type Page } from '@playwright/test';

/** Wait until the dashboard client bundle has attached click handlers. */
export async function waitForDashboardHydration(page: Page) {
  await expect(page.getByTestId('dashboard-root')).toHaveAttribute('data-hydrated', 'true', {
    timeout: 20000,
  });
}
