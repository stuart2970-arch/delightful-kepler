'use client'

import { useEffect } from 'react'

const MOBILE_DRAWER_QUERY = '(max-width: 767px)'
const MOBILE_DRAWER_ID = 'dashboard-mobile-drawer'

function isMobileViewport(): boolean {
  if (typeof window === 'undefined') return false
  const width = window.visualViewport?.width ?? window.innerWidth
  return width <= 767 || window.matchMedia(MOBILE_DRAWER_QUERY).matches
}

function isInsideMobileDrawer(target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false
  const drawer = document.getElementById(MOBILE_DRAWER_ID)
  return Boolean(drawer?.contains(target))
}

/**
 * While the dashboard mobile drawer is open, keep touch scrolling inside the drawer and
 * stop the document and main panel from moving (Android Chrome / iOS Safari).
 */
export function useMobileDrawerScrollLock(isOpen: boolean): void {
  useEffect(() => {
    if (!isOpen || !isMobileViewport()) return

    const html = document.documentElement
    const body = document.body
    const previousHtmlOverflow = html.style.overflow
    const previousBodyOverflow = body.style.overflow
    const previousBodyTouchAction = body.style.touchAction
    const previousBodyOverscroll = body.style.overscrollBehavior
    const scrollY = window.scrollY

    html.style.overflow = 'hidden'
    body.style.overflow = 'hidden'
    body.style.touchAction = 'none'
    body.style.position = 'fixed'
    body.style.top = `-${scrollY}px`
    body.style.left = '0'
    body.style.right = '0'
    body.style.width = '100%'

    const preventBackgroundTouchMove = (event: TouchEvent) => {
      if (isInsideMobileDrawer(event.target)) return
      event.preventDefault()
    }

    body.style.overscrollBehavior = 'none'

    document.addEventListener('touchmove', preventBackgroundTouchMove, { passive: false })

    return () => {
      document.removeEventListener('touchmove', preventBackgroundTouchMove)
      html.style.overflow = previousHtmlOverflow
      body.style.overflow = previousBodyOverflow
      body.style.touchAction = previousBodyTouchAction
      body.style.position = ''
      body.style.top = ''
      body.style.left = ''
      body.style.right = ''
      body.style.width = ''
      body.style.overscrollBehavior = previousBodyOverscroll
      window.scrollTo(0, scrollY)
    }
  }, [isOpen])
}

export const dashboardMobileDrawerDomId = MOBILE_DRAWER_ID