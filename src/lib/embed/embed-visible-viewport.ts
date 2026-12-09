import type { EmbedVisualViewportBox } from '@/lib/ui/use-embed-visual-viewport-box'

export const STYLEFLO_EMBED_MOBILE_DRAWER_STATE = 'styleflo:embed-mobile-drawer-state'
export const STYLEFLO_PARENT_VISIBLE_VIEWPORT = 'STYLEFLO_PARENT_VISIBLE_VIEWPORT'
export const STYLEFLO_EMBED_PARENT_VIEWPORT_STORAGE_KEY = 'styleflo_embed_parent_visible_viewport'

export type ParentVisibleViewportPayload = {
  height: number
  /** Pixels of iframe content clipped above the parent’s visible viewport (0 when iframe top is on screen). */
  offsetTop: number
}

export function readStoredParentVisibleViewport(): ParentVisibleViewportPayload | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(STYLEFLO_EMBED_PARENT_VIEWPORT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as ParentVisibleViewportPayload
    if (
      typeof parsed.height !== 'number' ||
      parsed.height <= 0 ||
      typeof parsed.offsetTop !== 'number' ||
      parsed.offsetTop < 0
    ) {
      return null
    }
    return {
      height: Math.round(parsed.height),
      offsetTop: Math.round(parsed.offsetTop),
    }
  } catch {
    return null
  }
}

export function persistParentVisibleViewport(payload: ParentVisibleViewportPayload): void {
  if (typeof window === 'undefined') return
  try {
    sessionStorage.setItem(
      STYLEFLO_EMBED_PARENT_VIEWPORT_STORAGE_KEY,
      JSON.stringify({
        height: Math.round(payload.height),
        offsetTop: Math.round(payload.offsetTop),
      }),
    )
  } catch {
    // ignore
  }
}

/** Device screen height when the iframe layout viewport is taller (auto-resized embed). */
export function getDeviceScreenHeightEstimate(): number {
  if (typeof window === 'undefined') return 0
  const avail = window.screen?.availHeight ?? 0
  const height = window.screen?.height ?? 0
  return Math.max(avail, height, 0)
}

export function isTallEmbedLayoutFromMetrics(innerHeight: number, deviceScreenHeight: number): boolean {
  if (deviceScreenHeight <= 0) return false
  return innerHeight > deviceScreenHeight * 1.12
}

export function isTallEmbedLayoutViewport(): boolean {
  if (typeof window === 'undefined') return false
  return isTallEmbedLayoutFromMetrics(window.innerHeight, getDeviceScreenHeightEstimate())
}

/** Pure height cap math (used in unit tests and runtime). */
export function computeEmbedVisibleHeightCap(input: {
  parentHeight?: number | null
  visualViewportHeight?: number | null
  innerHeight: number
  deviceScreenHeight: number
}): number {
  if (input.parentHeight && input.parentHeight > 0) {
    return Math.round(input.parentHeight)
  }

  const inner = input.innerHeight
  const deviceH = input.deviceScreenHeight

  if (deviceH > 0 && inner > deviceH * 1.12) {
    return Math.round(deviceH)
  }

  const vvHeight = input.visualViewportHeight ?? 0
  if (vvHeight > 0) return Math.round(vvHeight)
  return Math.round(inner)
}

/**
 * Best-effort visible height for overlay UI inside a height-resized iframe on mobile.
 * Prefer parent-reported viewport; fall back to device screen when layout viewport is inflated.
 */
export function getEmbedVisibleHeightCap(): number {
  if (typeof window === 'undefined') return 0
  const parent = readStoredParentVisibleViewport()
  return computeEmbedVisibleHeightCap({
    parentHeight: parent?.height,
    visualViewportHeight: window.visualViewport?.height ?? 0,
    innerHeight: window.innerHeight,
    deviceScreenHeight: getDeviceScreenHeightEstimate(),
  })
}

export function getEmbedVisibleOffsetTop(): number {
  if (typeof window === 'undefined') return 0
  const parent = readStoredParentVisibleViewport()
  if (parent) return parent.offsetTop

  const vvTop = window.visualViewport?.offsetTop ?? 0
  if (isTallEmbedLayoutViewport() && vvTop > 0) return Math.round(vvTop)
  return 0
}

export function readEmbedVisibleViewportBox(): EmbedVisualViewportBox | null {
  if (typeof window === 'undefined') return null
  const height = getEmbedVisibleHeightCap()
  if (height <= 0) return null
  return {
    height,
    offsetTop: getEmbedVisibleOffsetTop(),
  }
}

export function dispatchEmbedMobileDrawerState(open: boolean): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent(STYLEFLO_EMBED_MOBILE_DRAWER_STATE, { detail: { open } }),
  )
}