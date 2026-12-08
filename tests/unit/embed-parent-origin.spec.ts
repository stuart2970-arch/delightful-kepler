import { test, expect } from '@playwright/test'
import {
  isAllowedEmbedParentOriginForResize,
  normalizeEmbedOrigin,
} from '../../src/lib/embed/embed-parent-origin'

test.describe('embed parent origin for iframe resize', () => {
  test('allowlist includes StyleFlo parent hosts and dev ports', () => {
    expect(isAllowedEmbedParentOriginForResize('https://styleflo.ai')).toBe(true)
    expect(isAllowedEmbedParentOriginForResize('https://www.styleflo.ai')).toBe(true)
    expect(isAllowedEmbedParentOriginForResize('https://staging.styleflo.ai')).toBe(true)
    expect(isAllowedEmbedParentOriginForResize('http://127.0.0.1:3002')).toBe(true)
    expect(isAllowedEmbedParentOriginForResize('https://evil.example')).toBe(false)
  })

  test('normalizeEmbedOrigin rejects junk', () => {
    expect(normalizeEmbedOrigin('')).toBeNull()
    expect(normalizeEmbedOrigin('not-a-url')).toBeNull()
    expect(normalizeEmbedOrigin('https://styleflo.ai/app')).toBe('https://styleflo.ai')
  })
})