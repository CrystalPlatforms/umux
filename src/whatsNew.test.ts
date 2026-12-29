// whatsNew — pure core tests (#170).
//
// The after-update "What's new" modal decision logic: given the app version
// now and the version the user last saw, decide whether the one-time modal
// shows and what notes it carries. No Tauri, no storage here — the shell
// glue owns localStorage (see WorkspaceShell).
//
// Assumptions encoded:
//  - No stored version (fresh install, or the upgrade that introduces the
//    card) SHOWS the modal once — for those users this is the update.
//  - Same version as last seen → already seen, never shows again.
//  - Any other stored version (older or newer — a downgrade still reads as
//    "the app changed") shows the modal once, with the CURRENT version's
//    notes.
//  - A version without a notes entry skips the modal entirely (dev builds,
//    forgotten notes) — never an empty "What's new" card.

import { describe, it, expect } from 'vitest'
import { checkWhatsNew } from './whatsNew'

describe('checkWhatsNew', () => {
  it('shows on a first launch of a noted version — no stored version reads as changed', () => {
    // The migration case: every user upgrading from before the card existed
    // has no stored version; for them this IS the update that introduces it.
    // A fresh install greets once too, doubling as a welcome card.
    const result = checkWhatsNew('2.0.4', null)
    expect(result.show).toBe(true)
    expect(result.version).toBe('2.0.4')
    expect(result.notes).not.toBeNull()
  })

  it('hides when the version matches the last-seen one (seen once, stays seen)', () => {
    const result = checkWhatsNew('2.0.4', '2.0.4')
    expect(result.show).toBe(false)
  })

  it('shows after an update, carrying the CURRENT version notes', () => {
    const result = checkWhatsNew('2.0.4', '2.0.3')
    expect(result.show).toBe(true)
    expect(result.version).toBe('2.0.4')
    expect(result.notes).not.toBeNull()
    expect(result.notes!.length).toBeGreaterThan(0)
  })

  it('hides for a version with no notes entry (dev builds, bare releases)', () => {
    const result = checkWhatsNew('9.9.9', '2.0.3')
    expect(result.show).toBe(false)
  })

  it('treats a downgrade the same as an update — the app changed either way', () => {
    const result = checkWhatsNew('2.0.3', '2.0.4')
    expect(result.show).toBe(true)
    expect(result.version).toBe('2.0.3')
  })

  // v2.3.0's entry (the PO contract: every version ships notes — a release
  // without them is a HITL fail). The card must show for updaters, carry
  // user-facing bullets for the version's actual features (menus on every
  // platform; the pinned-tab rebuild), and stay quiet once seen.
  describe("the '2.3.0' entry (native menus + pinned tabs)", () => {
    it('shows for an updater from 2.2.0 with the 2.3.0 notes', () => {
      const result = checkWhatsNew('2.3.0', '2.2.0')
      expect(result.show).toBe(true)
      expect(result.version).toBe('2.3.0')
      expect(result.notes).not.toBeNull()
      expect(result.notes!.length).toBeGreaterThanOrEqual(2)
    })

    it('the bullets name the version’s features — the menus and pinned tabs', () => {
      const { notes } = checkWhatsNew('2.3.0', '2.2.0')
      const text = (notes ?? []).join(' ').toLowerCase()
      expect(text).toMatch(/menu/)
      expect(text).toMatch(/pinned/)
    })

    it('stays quiet once 2.3.0 has been seen', () => {
      expect(checkWhatsNew('2.3.0', '2.3.0').show).toBe(false)
    })

    it('greets a first launch on 2.3.0 once', () => {
      const result = checkWhatsNew('2.3.0', null)
      expect(result.show).toBe(true)
      expect(result.notes).not.toBeNull()
    })

    it('the older entries are untouched — 2.2.0 and 2.0.4 still resolve', () => {
      expect(checkWhatsNew('2.2.0', '2.0.4').notes!.length).toBe(2)
      expect(checkWhatsNew('2.0.4', '2.0.3').notes!.length).toBe(2)
    })
  })
})
