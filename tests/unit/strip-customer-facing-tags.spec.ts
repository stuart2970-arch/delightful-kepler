import { test, expect } from '@playwright/test'
import { stripCustomerFacingTags } from '../../src/lib/chat/strip-customer-facing-tags'

test.describe('stripCustomerFacingTags (STYL-438)', () => {
  test('removes lead notification tags from customer-visible text', () => {
    const input = [
      'Thanks, we will call you.',
      '[LEAD_INTENT: sam@salon.test]',
      '[LEAD_HANDOFF]',
      '[LEAD_CALLBACK: 07700900123]',
      '[LEAD_CAPTURED: legacy@salon.test]',
    ].join(' ')

    const output = stripCustomerFacingTags(input, { trim: true })
    expect(output).toBe('Thanks, we will call you.')
    expect(output).not.toMatch(/LEAD_(INTENT|HANDOFF|CALLBACK|CAPTURED)/)
  })

  test('still strips calendar tool tags', () => {
    const input = 'Here are times. [TIME_SLOTS: {"2026-12-05":["09:00"]}]'
    const output = stripCustomerFacingTags(input, { trim: true })
    expect(output).toBe('Here are times.')
  })
})