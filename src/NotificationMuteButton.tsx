// NotificationMuteButton — the notification mute toggle (Phase 14 / #15).
//
// Presentational component: it owns no state and makes no Tauri calls. The mute
// state and the invoke('set_notifications_muted') call live in WorkspaceShell
// (UI glue, verified manually by Adam). This component is the small, testable
// surface: it shows whether notifications are muted (AC3) and asks the parent to
// toggle on click (AC1).
//
// Accessibility: aria-pressed mirrors `muted` so the state is exposed to assistive
// tech; the aria-label says "Mute notifications" (action available) when currently
// audible and "Notifications muted" (current state) when silenced.

// #100: the bell is Tabler's — and the muted state renders IconBellOff
// directly (the old CSS strike-through trick is gone; the icon itself carries
// the state, which screen readers and the dimmed .mute-button style mirror).
import { IconBell, IconBellOff } from '@tabler/icons-react'

type Props = {
  muted: boolean
  onToggle: () => void
}

export function NotificationMuteButton({ muted, onToggle }: Props) {
  const label = muted ? 'Notifications muted' : 'Mute notifications'
  return (
    <button
      type="button"
      className="mute-button"
      aria-pressed={muted}
      aria-label={label}
      title={label}
      onClick={onToggle}
    >
      {muted ? <IconBellOff /> : <IconBell />}
    </button>
  )
}
