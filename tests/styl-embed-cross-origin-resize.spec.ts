import { test, expect } from '@playwright/test'
import { startCrossOriginEmbedHost, type CrossOriginEmbedHost } from './helpers/cross-origin-embed-host-server'
import { STYLEFLO_EMBED_PARENT_ORIGIN_KEY } from '../src/lib/embed/embed-parent-origin'

const appOrigin = (process.env.APP_URL || 'http://localhost:3001').replace(/\/$/, '')

test.describe('Cross-origin embed iframe resize (STYL-197 regression)', () => {
  let host: CrossOriginEmbedHost

  test.beforeAll(async () => {
    host = await startCrossOriginEmbedHost()
  })

  test.afterAll(async () => {
    await host?.close()
  })

  test('parent on another origin still receives resize after an in-frame navigation (postMessage target)', async ({
    page,
  }) => {
    await page.goto(`${host.origin}/`)
    const child = await page.frame({ url: /\/login/ })
    expect(child).toBeTruthy()

    await child!.evaluate(
      ({ storageKey, parentOrigin }) => {
        sessionStorage.setItem(storageKey, parentOrigin)
        sessionStorage.setItem('styleflo_embed_mode', 'styleflo')
      },
      { storageKey: STYLEFLO_EMBED_PARENT_ORIGIN_KEY, parentOrigin: host.origin },
    )

    await child!.evaluate(() => {
      document.body.style.minHeight = '920px'
      window.dispatchEvent(new Event('styleflo:iframe-resize-request'))
    })

    await expect
      .poll(async () => page.evaluate(() => (window as Window & { __iframeHeight?: number }).__iframeHeight ?? 0), {
        timeout: 15000,
      })
      .toBeGreaterThan(650)

    const messagesBeforeNav = await page.evaluate(
      () => (window as Window & { __embedHeights?: number[] }).__embedHeights?.length ?? 0,
    )

    await child!.goto(`${appOrigin}/login?embed=styleflo&_nav=1`, { waitUntil: 'domcontentloaded' })

    await child!.evaluate(() => {
      document.body.style.minHeight = '380px'
      window.dispatchEvent(new Event('styleflo:iframe-resize-request'))
    })

    await expect
      .poll(
        async () =>
          page.evaluate(() => (window as Window & { __embedHeights?: number[] }).__embedHeights?.length ?? 0),
        { timeout: 15000 },
      )
      .toBeGreaterThan(messagesBeforeNav)
  })
})