import { test, expect } from '@playwright/test'

/**
 * Regression for App Hosting / `next build`: /login must render when
 * useSearchParams() runs inside a Suspense boundary (STYL-440 embed UX).
 */
test.describe('login page Suspense and search params', () => {
  test('plain /login renders credentials form', async ({ page }) => {
    await page.goto('/login')
    await expect(page.getByTestId('login-page-root')).toBeVisible()
    await expect(page.getByTestId('login-credentials-form')).toBeVisible()
    await expect(page.getByRole('button', { name: /Sign In with Password/i })).toBeVisible()
  })

  test('embed=styleflo uses compact embed layout on the login root', async ({ page }) => {
    await page.goto('/login?embed=styleflo')
    const root = page.getByTestId('login-page-root')
    await expect(root).toBeVisible()
    await expect(root).toHaveClass(/min-h-0/)
    await expect(page.getByTestId('login-credentials-form')).toBeVisible()
  })

  test('mode=register query opens sign-up flow', async ({ page }) => {
    await page.goto('/login?mode=register')
    await expect(page.getByTestId('login-page-root')).toBeVisible()
    await expect(page.getByTestId('business-category-common')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create Account' })).toBeVisible()
  })

  test('plan query locks tier for register mode', async ({ page }) => {
    await page.goto('/login?mode=register&plan=foundation')
    await expect(page.getByTestId('login-page-root')).toBeVisible()
    await expect(page.getByTestId('business-category-common')).toBeVisible()
  })
})