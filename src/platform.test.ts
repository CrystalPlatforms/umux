import { describe, expect, it } from 'vitest'
import { isMacOS } from './platform'

describe('isMacOS', () => {
  it('detects macOS from the WKWebView user agent', () => {
    const macUA =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15'
    expect(isMacOS(macUA)).toBe(true)
  })

  it('does not fire on Windows', () => {
    const winUA =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
    expect(isMacOS(winUA)).toBe(false)
  })

  it('does not fire on Linux', () => {
    const linuxUA =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
    expect(isMacOS(linuxUA)).toBe(false)
  })

  it('does not fire on iPadOS masquerading as Macintosh', () => {
    const ipadUA =
      'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1'
    expect(isMacOS(ipadUA)).toBe(false)
  })
})
