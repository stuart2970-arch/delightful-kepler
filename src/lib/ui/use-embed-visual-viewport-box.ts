'use client'

import { useEffect, useState } from 'react'
import { isFramed, isStylefloEmbed } from '@/lib/env/embed-context'

export type EmbedVisualViewportBox = {
  height: number
  offsetTop: number
}

function readVisualViewportBox(): EmbedVisualViewportBox | null {
  if (typeof window === 'undefined') return null
  const vv = window.visualViewport
  if (vv) {
    return { height: Math.round(vv.height), offsetTop: Math.round(vv.offsetTop) }
  }
  return { height: window.innerHeight, offsetTop: 0 }
}

/**
 * While embedded in a height-resized iframe, CSS viewport units (vh/svh) can match the
 * iframe layout height instead of the phone's visible area. Pin overlay UI to visualViewport.
 */
function isEmbeddedFrame(): boolean {
  if (typeof window === 'undefined') return false
  return isFramed() || isStylefloEmbed()
}

export function useEmbedVisualViewportBox(menuOpen: boolean): EmbedVisualViewportBox | null {
  const [box, setBox] = useState<EmbedVisualViewportBox | null>(null)

  useEffect(() => {
    if (!menuOpen || !isEmbeddedFrame()) {
      setBox(null)
      return undefined
    }

    const update = () => {
      setBox(readVisualViewportBox())
    }

    update()
    const vv = window.visualViewport
    vv?.addEventListener('resize', update)
    vv?.addEventListener('scroll', update)
    window.addEventListener('resize', update)

    return () => {
      vv?.removeEventListener('resize', update)
      vv?.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [menuOpen])

  return box
}