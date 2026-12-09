import { test, expect } from '@playwright/test'
import {
  computeEmbedVisibleHeightCap,
  isTallEmbedLayoutFromMetrics,
} from '../../src/lib/embed/embed-visible-viewport'

test.describe('embed visible viewport helpers', () => {
  test('tall layout viewport uses device screen cap', () => {
    expect(isTallEmbedLayoutFromMetrics(2400, 844)).toBe(true)
    expect(
      computeEmbedVisibleHeightCap({
        innerHeight: 2400,
        deviceScreenHeight: 844,
        visualViewportHeight: 2400,
      }),
    ).toBe(844)
  })

  test('stored parent viewport overrides screen fallback', () => {
    expect(
      computeEmbedVisibleHeightCap({
        parentHeight: 700,
        innerHeight: 2400,
        deviceScreenHeight: 844,
        visualViewportHeight: 2400,
      }),
    ).toBe(700)
  })
})