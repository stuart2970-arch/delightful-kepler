import { test, expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { BUSINESS_CATEGORY_REQUIRED_MESSAGE } from '../src/lib/business-category-featured'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!

function adminClient() {
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

test.describe('Registration business category', () => {
  test('typing fewer than 3 characters does not list categories', async ({ page }) => {
    await page.goto('/register')
    const search = page.getByTestId('business-category-search')
    await search.fill('de')
    await expect(search).toHaveValue('de')
    await expect(page.getByRole('listbox', { name: 'Matching Google categories' })).toHaveCount(0)
    await expect(page.getByText('Type at least 3 characters. You need to choose a listed category.')).toBeVisible()
  })

  test('a new customer types 3 characters, picks a Google category, and it is stored', async ({ page }) => {
    const stamp = `${Date.now()}`
    const company = `North Dental ${stamp}`
    const email = `category-reg-${stamp}@test.styleflo.ai`
    const admin = adminClient()

    await page.goto('/register')
    await page.getByPlaceholder('e.g. StyleFlo Beauty Lounge').fill(company)
    await expect(page.getByText('Available')).toBeVisible({ timeout: 15000 })
    await page.getByPlaceholder('e.g. Sarah Jenkins').fill('Pat Tester')
    await page.getByPlaceholder('sarah@salon.com').fill(email)
    await page.getByPlaceholder('••••••••••••').fill('Password123!')
    await page.locator('#termsAccepted').check()

    const search = page.getByTestId('business-category-search')
    await search.fill('den')
    const dental = page.getByRole('listbox', { name: 'Matching Google categories' }).getByRole('option', { name: 'Dental clinic', exact: true })
    await expect(dental).toBeVisible()
    await search.press('Enter')
    await expect(page.getByTestId('business-category-selected')).toContainText('Dental clinic')

    await page.getByRole('button', { name: /Continue to Checkout/i }).click()

    try {
      await expect.poll(async () => {
        const { data } = await admin
          .from('tenants')
          .select('business_category_id, business_category_name')
          .eq('company_name', company)
          .maybeSingle()
        return data
      }, { timeout: 20000 }).toEqual({
        business_category_id: 'gcid:dental_clinic',
        business_category_name: 'Dental clinic',
      })
    } finally {
      const { data: tenant } = await admin.from('tenants').select('id').eq('company_name', company).maybeSingle()
      if (tenant?.id) {
        const { data: profiles } = await admin.from('profiles').select('id').eq('tenant_id', tenant.id)
        for (const profile of profiles || []) {
          await admin.auth.admin.deleteUser(profile.id)
        }
        await admin.from('tenants').delete().eq('id', tenant.id)
      }
    }
  })

  test('continuing without a chosen category stays on registration', async ({ page }) => {
    const stamp = `${Date.now()}`
    await page.goto('/register')
    await page.getByPlaceholder('e.g. StyleFlo Beauty Lounge').fill(`No Category ${stamp}`)
    await expect(page.getByText('Available')).toBeVisible({ timeout: 15000 })
    await page.getByPlaceholder('e.g. Sarah Jenkins').fill('Pat Tester')
    await page.getByPlaceholder('sarah@salon.com').fill(`no-category-${stamp}@test.styleflo.ai`)
    await page.getByPlaceholder('••••••••••••').fill('Password123!')
    await page.locator('#termsAccepted').check()
    await page.getByRole('button', { name: /Continue to Checkout/i }).click()
    await expect(page.getByText(BUSINESS_CATEGORY_REQUIRED_MESSAGE)).toBeVisible()
    await expect(page).toHaveURL(/\/register/)
  })
})
