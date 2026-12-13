// devTitle — the dev window must be unmistakable (#143 hunt, 2026-12-13).
//
// The dev window and the installed app render IDENTICAL chrome ("umux"), and
// the whole day's HITL verdicts kept landing on the wrong window — the log
// proved the last verdicts came from the INSTALLED app's old binary. The dev
// window therefore carries a title that cannot be mistaken for it.

import { describe, expect, it } from 'vitest'
import { devWindowTitle } from './devTitle'

describe('devTitle', () => {
  it('names the dev window explicitly in dev builds', () => {
    expect(devWindowTitle(true)).toContain('DEV')
  })

  it('returns nothing for production builds (title stays as configured)', () => {
    expect(devWindowTitle(false)).toBeNull()
  })
})
