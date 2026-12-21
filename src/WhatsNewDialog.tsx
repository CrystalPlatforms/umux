// WhatsNewDialog — the one-time "What's new" card umux shows after an update
// relaunch (#170).
//
// Presentational, in the CloseConfirmDialog mold: the shell decides WHEN it
// shows (checkWhatsNew + the stored last-seen version) and owns persistence;
// the dialog renders the notes and reports dismissal. Escape closes, like
// every other modal in the app.
//
// The three link buttons ride the opener plugin — the same system-browser
// path the sidebar ports tooltip uses (#72) — never window.open, which the
// webview would answer with a bare user-gesture error or nothing.

import { useEffect } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { WHATS_NEW_LINKS } from './whatsNew'

export function WhatsNewDialog({
  version,
  notes,
  onClose,
}: {
  version: string
  notes: string[]
  onClose: () => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`What's new in umux ${version}`}
      data-testid="whats-new-dialog"
      onClick={onClose}
    >
      <div className="modal-card whats-new-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-card__header">
          <span className="modal-card__title">What's new in umux {version}</span>
        </div>
        <ul className="whats-new-notes">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
        <div className="whats-new-links">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void openUrl(WHATS_NEW_LINKS.website).catch((err: unknown) => console.error('open website failed:', err))}
          >
            Website
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void openUrl(WHATS_NEW_LINKS.github).catch((err: unknown) => console.error('open GitHub failed:', err))}
          >
            GitHub
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void openUrl(WHATS_NEW_LINKS.changelog).catch((err: unknown) => console.error('open changelog failed:', err))}
          >
            Changelog
          </button>
        </div>
        <div className="modal-card__actions">
          <button
            type="button"
            className="btn-primary"
            data-testid="whats-new-got-it"
            autoFocus
            onClick={onClose}
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  )
}
