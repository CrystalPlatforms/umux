// WhatsNewDialog contract tests (#170).
//
// Presentational modal in the CloseConfirmDialog mold: the shell decides
// WHEN it shows (checkWhatsNew) and owns persistence; the dialog renders the
// notes, fires the three link buttons through the opener plugin (a system
// boundary — mocked), and reports dismissal via onClose (click or Escape).
//
// Assumptions encoded:
//  - Title names the version the user just landed on.
//  - Every note renders as its own bullet.
//  - [Website][GitHub][Changelog] open their canonical URLs via the opener
//    plugin — never window.open (same path as #72's port buttons).
//  - "Got it" and Escape both dismiss; the shell then stores the version.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const openUrlMock = vi.fn()

vi.mock('@tauri-apps/plugin-opener', () => ({
  // The real openUrl resolves — the dialog chains .catch on it.
  openUrl: (...args: unknown[]) => {
    openUrlMock(...args)
    return Promise.resolve()
  },
}))

import { WhatsNewDialog } from './WhatsNewDialog'
import { WHATS_NEW_LINKS } from './whatsNew'

afterEach(() => {
  openUrlMock.mockClear()
})

describe('WhatsNewDialog', () => {
  const notes = ['First new thing.', 'Second new thing.']

  it('names the version the user just landed on', () => {
    render(<WhatsNewDialog version="2.0.4" notes={notes} onClose={() => {}} />)
    expect(screen.getByText("What's new in umux 2.0.4")).toBeTruthy()
  })

  it('renders every note as its own bullet', () => {
    render(<WhatsNewDialog version="2.0.4" notes={notes} onClose={() => {}} />)
    expect(screen.getByText('First new thing.')).toBeTruthy()
    expect(screen.getByText('Second new thing.')).toBeTruthy()
  })

  it('opens the Website link through the opener plugin', () => {
    render(<WhatsNewDialog version="2.0.4" notes={notes} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Website' }))
    expect(openUrlMock).toHaveBeenCalledWith(WHATS_NEW_LINKS.website)
  })

  it('opens the GitHub link through the opener plugin', () => {
    render(<WhatsNewDialog version="2.0.4" notes={notes} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'GitHub' }))
    expect(openUrlMock).toHaveBeenCalledWith(WHATS_NEW_LINKS.github)
  })

  it('opens the Changelog link through the opener plugin', () => {
    render(<WhatsNewDialog version="2.0.4" notes={notes} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Changelog' }))
    expect(openUrlMock).toHaveBeenCalledWith(WHATS_NEW_LINKS.changelog)
  })

  it('dismisses via the Got-it button', () => {
    const onClose = vi.fn()
    render(<WhatsNewDialog version="2.0.4" notes={notes} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('dismisses via Escape', () => {
    const onClose = vi.fn()
    render(<WhatsNewDialog version="2.0.4" notes={notes} onClose={onClose} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
