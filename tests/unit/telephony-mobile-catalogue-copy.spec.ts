import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

test.describe('Telephony mobile SMS catalogue copy', () => {
  test('TelephonyView builds SMS range text from catalogue fields', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/dashboard-views/TelephonyView.tsx'),
      'utf8',
    )
    expect(source).toContain('mobileSmsRangeText')
    expect(source).toContain('included_sms')
    expect(source).toContain('max_sms')
    expect(source).not.toContain('50–250 SMS')
  })

  test('GET /api/billing/prices exposes mobile SMS tiers 100 and 500', async ({ request }) => {
    const res = await request.get('/api/billing/prices')
    expect(res.status()).toBe(200)
    const json = await res.json()
    const mobile = (json.addons || []).find((row: { id?: string }) => row.id === 'mobile_addon')
    expect(mobile).toBeDefined()
    expect(mobile.included_sms).toBe(100)
    expect(mobile.max_sms).toBe(500)
  })
})