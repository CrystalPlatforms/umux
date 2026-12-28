// SettingsDialog — the feature-toggle screen (v0.2 Phase 3 / #27).
//
// Tests behavior through the component's public interface (props + DOM). No
// mocks: the component is presentational — it owns NO state and makes NO
// Tauri calls. The settings object, the invoke('save_settings') flow, and the
// immediate-effect wiring live in WorkspaceShell (UI glue, verified manually
// by Adam).
//
// Assumptions encoded (stated before the first RED):
//  - Input:  props { settings: Settings, onChange: (patch) => void,
//            onClose: () => void }.
//  - Output: one role="switch" per feature (aria-checked mirrors the prop);
//            a click fires onChange with the NEXT value for that toggle only;
//            Escape / overlay click / header X fire onClose.
//  - NOT tested here: persistence and live effect (WorkspaceShell glue).

import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, screen, act, waitFor } from '@testing-library/react'
import {
  SettingsDialog,
  formatSessionClock,
  formatSessionCountdown,
  parseSessionDuration,
  type CoreSessionStatus,
} from './SettingsDialog'
import { defaultSettings } from './settings'
import type { UpdateState } from './updater'

describe('SettingsDialog', () => {
  // T1 (AC1 — the screen shows the toggles): one switch per USER-CONTROLLABLE
  //   feature renders, reflecting its settings value through aria-checked.
  //   Analytics is deliberately absent (always-on, no switch — HITL decision).
  it('renders one switch per user-controllable feature, and no analytics switch', () => {
    const { getByTestId, queryByTestId } = render(
      <SettingsDialog settings={defaultSettings} onChange={() => {}} onClose={() => {}} />,
    )

    const notifications = getByTestId('toggle-notifications')
    const agentStatus = getByTestId('toggle-agent-status')
    const sessionRestore = getByTestId('toggle-session-restore')

    expect(notifications).toHaveAttribute('aria-checked', 'true')
    expect(agentStatus).toHaveAttribute('aria-checked', 'true')
    expect(sessionRestore).toHaveAttribute('aria-checked', 'true')
    expect(getByTestId('toggle-ports-tooltip')).toHaveAttribute('aria-checked', 'true')
    expect(queryByTestId('toggle-analytics')).toBeNull()
  })

  // T2 (AC2/AC3 — flipping a switch reports the next value):
  //   Input:  settings with notifications ON; a click on its switch.
  //   Output: onChange fires once with { notificationsEnabled: false } —
  //           the parent applies the patch; the component itself stays dumb.
  it('reports a toggle flip as a patch with the next value', () => {
    const onChange = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog settings={defaultSettings} onChange={onChange} onClose={() => {}} />,
    )

    fireEvent.click(getByTestId('toggle-notifications'))

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({ notificationsEnabled: false })
  })

  // T2b (the same contract for the agent-status toggle, in the other
  //   direction — off -> on):
  it('reports an agent-status flip as a patch with the next value', () => {
    const onChange = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={{ ...defaultSettings, agentStatusEnabled: false }}
        onChange={onChange}
        onClose={() => {}}
      />,
    )

    fireEvent.click(getByTestId('toggle-agent-status'))

    expect(onChange).toHaveBeenCalledWith({ agentStatusEnabled: true })
  })

  // T2c (#43 — the ports-tooltip toggle follows the same contract, both
  //   directions: on -> off reports the patch, off reflects aria-checked).
  it('reports a ports-tooltip flip as a patch with the next value', () => {
    const onChange = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={{ ...defaultSettings, portsTooltipEnabled: true }}
        onChange={onChange}
        onClose={() => {}}
      />,
    )

    fireEvent.click(getByTestId('toggle-ports-tooltip'))

    expect(onChange).toHaveBeenCalledWith({ portsTooltipEnabled: false })
  })

  it('mirrors portsTooltipEnabled=false in the switch state', () => {
    const { getByTestId } = render(
      <SettingsDialog
        settings={{ ...defaultSettings, portsTooltipEnabled: false }}
        onChange={() => {}}
        onClose={() => {}}
      />,
    )

    expect(getByTestId('toggle-ports-tooltip')).toHaveAttribute('aria-checked', 'false')
  })

  // #80 / #81 (v1.6.0): the two sidebar-display switches. Branch labels are
  // ON by default (switch ON = visible); folder lines default OFF.
  it('renders the git-branch switch ON and folders switch OFF (#80, #81)', () => {
    const { getByTestId } = render(
      <SettingsDialog settings={defaultSettings} onChange={() => {}} onClose={() => {}} />,
    )

    expect(getByTestId('toggle-show-tab-branch')).toHaveAttribute('aria-checked', 'true')
    expect(getByTestId('toggle-show-tab-folders')).toHaveAttribute('aria-checked', 'false')
    expect(
      getByTestId('toggle-show-tab-branch').getAttribute('aria-label'),
    ).toMatch(/git branch on tab rows/i)
    expect(
      getByTestId('toggle-show-tab-folders').getAttribute('aria-label'),
    ).toMatch(/folder/i)
  })

  it('reports a flip of each new switch as a patch with the next value (#80, #81)', () => {
    const onChange = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog settings={defaultSettings} onChange={onChange} onClose={() => {}} />,
    )

    fireEvent.click(getByTestId('toggle-show-tab-branch'))
    fireEvent.click(getByTestId('toggle-show-tab-folders'))

    expect(onChange).toHaveBeenNthCalledWith(1, { showTabBranch: false })
    expect(onChange).toHaveBeenNthCalledWith(2, { showTabFolders: true })
  })

  it('mirrors a disabled git-branch switch through aria-checked (#80)', () => {
    const { getByTestId } = render(
      <SettingsDialog
        settings={{ ...defaultSettings, showTabBranch: false, showTabFolders: true }}
        onChange={() => {}}
        onClose={() => {}}
      />,
    )

    expect(getByTestId('toggle-show-tab-branch')).toHaveAttribute('aria-checked', 'false')
    expect(getByTestId('toggle-show-tab-folders')).toHaveAttribute('aria-checked', 'true')
  })

  // T3 (analytics is invisible to the user — always on, no switch; the HITL
  //   product decision): the dialog must not mention analytics at all.
  it('does not surface any analytics wording', () => {
    const { queryByText } = render(
      <SettingsDialog settings={defaultSettings} onChange={() => {}} onClose={() => {}} />,
    )

    expect(queryByText(/analytics/i)).toBeNull()
  })

  // --- #77 (v1.6.0): the "Default shell" section -----------------------------
  //
  // The picker is fed by the ShellDetector list (passed in via `shells` — the
  // WorkspaceShell glue runs the probes) plus ALWAYS an "Auto" entry (null =
  // today's backend fallback chain) and a custom-entry text field for any
  // command. Values are what pty_open later receives — verbatim.
  //
  // Fix round 2026-09-09: the control is the SAME dropdown the sidebar "+"
  // button uses (a press-styled button unfolding a .create-dropdown menu of
  // .menu-item rows), not a native <select> — and the dialog scrolls when
  // the window is small.

  const SHELLS = [
    { displayName: 'Bash', launchCommand: '/bin/bash' },
    { displayName: 'Fish', launchCommand: '/usr/bin/fish' },
  ]

  const menuItems = (getByTestId: (id: string) => HTMLElement): string[] =>
    Array.from(getByTestId('shell-picker-menu').querySelectorAll('[role="menuitem"]')).map(
      (o) => o.textContent,
    )

  it('shows the current selection on the picker button, custom field below (#77)', () => {
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        shells={SHELLS}
      />,
    )

    // A fresh install is Auto.
    expect(getByTestId('shell-picker')).toHaveTextContent('Auto')
    // The Custom… entry lives in the menu, not on the face of the dialog.
    expect(screen.queryByTestId('shell-custom-input')).toBeNull()
  })

  it('renders the Default shell section even with nothing detected (#77)', () => {
    const { getByTestId } = render(
      <SettingsDialog settings={defaultSettings} onChange={() => {}} onClose={() => {}} />,
    )

    expect(getByTestId('shell-picker')).toHaveTextContent('Auto')
    fireEvent.click(getByTestId('shell-picker'))
    expect(menuItems(getByTestId)).toEqual(['Auto', 'Custom…'])
  })

  it('opens the plus-style dropdown listing Auto and detected shells in order (#77)', () => {
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        shells={SHELLS}
      />,
    )

    expect(screen.queryByTestId('shell-picker-menu')).toBeNull()
    fireEvent.click(getByTestId('shell-picker'))
    expect(menuItems(getByTestId)).toEqual(['Auto', 'Bash', 'Fish', 'Custom…'])
  })

  // Fix round 2026-09-11 (HITL): the settings card scrolls (overflow-y: auto),
  // which used to clip the absolute dropdown exactly at the card wall when a
  // long entry (a WSL distro command) widened it. The menu must escape the
  // card: fixed-positioned from the button's box with inline top/left (the
  // same contract as the #78 tab dropdown), an on-screen maxWidth, and the
  // full label riding each row's title tooltip.
  it('positions the menu off the card clip and keeps long labels reachable', () => {
    const longName = '"C:\\Program Files\\WSL\\wsl.exe" -d Ubuntu-22.04'
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        shells={[...SHELLS, { displayName: longName, launchCommand: longName }]}
      />,
    )

    fireEvent.click(getByTestId('shell-picker'))
    const menu = getByTestId('shell-picker-menu')
    expect(menu).toHaveClass('settings-shell-dropdown')
    expect(menu.style.top).not.toBe('')
    expect(menu.style.left).not.toBe('')
    expect(menu.style.maxWidth).not.toBe('')
    const longRow = Array.from(menu.querySelectorAll('[role="menuitem"]')).find(
      (o) => o.textContent === longName,
    )!
    expect(longRow.getAttribute('title')).toBe(longName)
  })

  // Fix round 3 (HITL): the menu is never shrunk to fit the window. When it
  // would cross the window's bottom edge it opens ABOVE the button instead;
  // with room below it drops back under. jsdom has no layout, so the test
  // stubs the button's rect and the menu's offsetHeight.
  it('flips the menu above the button when there is no room below', () => {
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        shells={SHELLS}
      />,
    )
    const button = getByTestId('shell-picker')
    // Button low in the window: rect {top: 500, bottom: 520}; menu is 300 tall.
    button.getBoundingClientRect = () =>
      ({
        top: 500,
        bottom: 520,
        left: 40,
        right: 140,
        width: 100,
        height: 20,
        x: 40,
        y: 500,
        toJSON: () => {},
      }) as DOMRect
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      value: 300,
    })
    try {
      // 820 tall: below the button there is only 296px (820 - 524) — not
      // enough for 300; above there is 496px → the menu flips above.
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 820 })
      fireEvent.click(button)
      expect(getByTestId('shell-picker-menu').style.top).toBe('196px')

      // Reopen with room below (900 - 524 = 376 ≥ 300) → back under the button.
      fireEvent.click(button) // toggles the open menu closed
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
      fireEvent.click(button)
      expect(getByTestId('shell-picker-menu').style.top).toBe('524px')
    } finally {
      delete (HTMLElement.prototype as { offsetHeight?: unknown }).offsetHeight
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 })
    }
  })

  it('reports a picked shell as defaultShell=launchCommand, verbatim, and closes (#77)', async () => {
    const onChange = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={onChange}
        onClose={() => {}}
        shells={SHELLS}
      />,
    )

    fireEvent.click(getByTestId('shell-picker'))
    fireEvent.click(
      Array.from(getByTestId('shell-picker-menu').querySelectorAll('[role="menuitem"]')).find(
        (o) => o.textContent === 'Fish',
      )!,
    )

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({ defaultShell: '/usr/bin/fish' })
    // The v2.1.0 exit animation (popPresence) holds the closing menu mounted
    // for its .is-closing window — the release is what "closes" means here.
    await waitFor(() => expect(screen.queryByTestId('shell-picker-menu')).toBeNull())
  })

  it('reports the Auto pick as defaultShell=null (#77)', () => {
    const onChange = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={{ ...defaultSettings, defaultShell: '/bin/bash' }}
        onChange={onChange}
        onClose={() => {}}
        shells={SHELLS}
      />,
    )

    fireEvent.click(getByTestId('shell-picker'))
    fireEvent.click(
      Array.from(getByTestId('shell-picker-menu').querySelectorAll('[role="menuitem"]')).find(
        (o) => o.textContent === 'Auto',
      )!,
    )

    expect(onChange).toHaveBeenCalledWith({ defaultShell: null })
  })

  it('mirrors a saved shell on the button label (#77)', () => {
    const { getByTestId } = render(
      <SettingsDialog
        settings={{ ...defaultSettings, defaultShell: '/usr/bin/fish' }}
        onChange={() => {}}
        onClose={() => {}}
        shells={SHELLS}
      />,
    )

    expect(getByTestId('shell-picker')).toHaveTextContent('Fish')
  })

  it('offers a saved custom command in the menu and reflects it (#77)', () => {
    const { getByTestId } = render(
      <SettingsDialog
        settings={{ ...defaultSettings, defaultShell: 'wsl.exe ~' }}
        onChange={() => {}}
        onClose={() => {}}
        shells={SHELLS}
      />,
    )

    expect(getByTestId('shell-picker')).toHaveTextContent('wsl.exe ~')
    fireEvent.click(getByTestId('shell-picker'))
    expect(menuItems(getByTestId)).toEqual(['Auto', 'Bash', 'Fish', 'wsl.exe ~', 'Custom…'])
  })

  // The custom entry is a "Custom…" MENU ITEM (user request, fix round 2):
  // picking it opens a small dialog with the command field. Use applies the
  // command trimmed; Cancel (or Escape) closes without changing anything.
  it('opens the Custom dialog from the menu, prefilled with a saved command (#77)', () => {
    const { getByTestId } = render(
      <SettingsDialog
        settings={{ ...defaultSettings, defaultShell: 'wsl.exe ~' }}
        onChange={() => {}}
        onClose={() => {}}
        shells={SHELLS}
      />,
    )

    fireEvent.click(getByTestId('shell-picker'))
    fireEvent.click(getByTestId('shell-custom-item'))

    // The command in effect prefills the field — reopening it explains the
    // current selection instead of starting from scratch.
    expect(getByTestId('shell-custom-input')).toHaveValue('wsl.exe ~')
    expect(getByTestId('shell-custom-input')).toHaveFocus()
  })

  it('applies the custom entry verbatim, trimmed, and closes the dialog (#77)', async () => {
    const onChange = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={onChange}
        onClose={() => {}}
        shells={SHELLS}
      />,
    )

    fireEvent.click(getByTestId('shell-picker'))
    fireEvent.click(getByTestId('shell-custom-item'))
    fireEvent.change(getByTestId('shell-custom-input'), {
      target: { value: '  mysh --login  ' },
    })
    fireEvent.click(getByTestId('shell-custom-apply'))

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({ defaultShell: 'mysh --login' })
    // The exit animation holds the dialog mounted for its .is-closing window.
    await waitFor(() => expect(screen.queryByTestId('shell-custom-dialog')).toBeNull())
  })

  it('an empty custom command does nothing, Cancel closes without changing (#77)', async () => {
    const onChange = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={onChange}
        onClose={() => {}}
        shells={SHELLS}
      />,
    )

    fireEvent.click(getByTestId('shell-picker'))
    fireEvent.click(getByTestId('shell-custom-item'))
    fireEvent.change(getByTestId('shell-custom-input'), { target: { value: '   ' } })
    fireEvent.click(getByTestId('shell-custom-apply'))
    expect(onChange).not.toHaveBeenCalled()
    expect(getByTestId('shell-custom-dialog')).toBeInTheDocument()

    fireEvent.click(getByTestId('shell-custom-cancel'))
    expect(onChange).not.toHaveBeenCalled()
    // The exit animation holds the dialog mounted for its .is-closing window.
    await waitFor(() => expect(screen.queryByTestId('shell-custom-dialog')).toBeNull())
  })

  it('Escape inside the Custom dialog closes only the dialog (#77)', async () => {
    const onClose = vi.fn()
    const onChange = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={onChange}
        onClose={onClose}
        shells={SHELLS}
      />,
    )

    fireEvent.click(getByTestId('shell-picker'))
    fireEvent.click(getByTestId('shell-custom-item'))
    fireEvent.keyDown(window, { key: 'Escape' })

    // The exit animation holds the dialog mounted for its .is-closing window.
    await waitFor(() => expect(screen.queryByTestId('shell-custom-dialog')).toBeNull())
    expect(onChange).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  // T4 (dismissal — the same "back out" reflex as the rename/create inputs):
  //   Escape, a click on the backdrop, and the header X all fire onClose.
  it('closes on Escape, backdrop click, and the header X', () => {
    const onClose = vi.fn()

    const first = render(
      <SettingsDialog settings={defaultSettings} onChange={() => {}} onClose={onClose} />,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    first.unmount()

    const second = render(
      <SettingsDialog settings={defaultSettings} onChange={() => {}} onClose={onClose} />,
    )
    fireEvent.click(second.getByTestId('settings-dialog'))
    expect(onClose).toHaveBeenCalledTimes(2)

    fireEvent.click(second.getByRole('button', { name: /close settings/i }))
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  // T5 (the footnote's settings.json is a LINK): clicking the settings.json
  //   button reports upward (the parent runs the Tauri invoke — this
  //   component stays invoke-free), and the click must NOT close the dialog.
  it('clicking the settings.json link reports it upward without closing', () => {
    const onOpen = vi.fn()
    const onClose = vi.fn()
    const { getByRole } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={onClose}
        onOpenSettingsFile={onOpen}
      />,
    )

    fireEvent.click(getByRole('button', { name: 'settings.json' }))

    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })
})


// --- Import + Export dropdowns → wizards / file (#59 rework; #80 moved in,
// --- 2026-11-22; Export button + file export, 2026-11-22 PO round 2) --------
//
// The row carries TWO buttons now: "Import" unfolds from cmux / from umux
// Terminal; "Export" unfolds to umux Terminal (the wizard) / to file (.json)
// (a direct write to Downloads, reported upward). Both report upward — this
// dialog stays invoke-free. The cmux item stays absent on Windows (v1.2.0
// decision #4); every other item works on every platform. The wizard's own
// behavior lives in ImportWizardDialog.test.tsx.
describe('SettingsDialog import + export dropdowns (PO round 2, 2026-11-22)', () => {
  it('the "from cmux" item reports upward instead of importing inline', () => {
    const onImportWizard = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onImportWizard={onImportWizard}
      />,
    )

    fireEvent.click(getByTestId('import-toggle'))
    fireEvent.click(getByTestId('import-cmux'))

    expect(onImportWizard).toHaveBeenCalledTimes(1)
  })

  it('the Terminal items report their direction upward, one press each', () => {
    const onTransferWizard = vi.fn()
    const onExportFile = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onTransferWizard={onTransferWizard}
        onExportFile={onExportFile}
      />,
    )

    fireEvent.click(getByTestId('import-toggle'))
    const importTerminal = getByTestId('import-terminal')
    expect(importTerminal.textContent).toBe('from umux Terminal')
    fireEvent.click(importTerminal)
    expect(onTransferWizard).toHaveBeenCalledTimes(1)
    expect(onTransferWizard).toHaveBeenLastCalledWith('import')

    fireEvent.click(getByTestId('export-toggle'))
    const exportTerminal = getByTestId('export-terminal')
    expect(exportTerminal.textContent).toBe('to umux Terminal')
    fireEvent.click(exportTerminal)
    expect(onTransferWizard).toHaveBeenCalledTimes(2)
    expect(onTransferWizard).toHaveBeenLastCalledWith('export')

    fireEvent.click(getByTestId('export-toggle'))
    const exportFile = getByTestId('export-file')
    expect(exportFile.textContent).toBe('to file (.json)')
    fireEvent.click(exportFile)
    expect(onExportFile).toHaveBeenCalledTimes(1)
    expect(onTransferWizard).toHaveBeenCalledTimes(2) // file export never opens the wizard
  })

  it('hides the whole row on Windows when only cmux is wired', () => {
    Object.defineProperty(window.navigator, 'platform', {
      value: 'Win32',
      configurable: true,
    })
    try {
      const { queryByTestId } = render(
        <SettingsDialog
          settings={defaultSettings}
          onChange={() => {}}
          onClose={() => {}}
          onImportWizard={() => {}}
        />,
      )
      expect(queryByTestId('import-toggle')).toBeNull()
    } finally {
      delete (window.navigator as { platform?: string }).platform
    }
  })

  it('on Windows the row stays for the Terminal items — cmux stays hidden, export shows both', () => {
    Object.defineProperty(window.navigator, 'platform', {
      value: 'Win32',
      configurable: true,
    })
    try {
      const { getByTestId, queryByTestId } = render(
        <SettingsDialog
          settings={defaultSettings}
          onChange={() => {}}
          onClose={() => {}}
          onImportWizard={() => {}}
          onTransferWizard={() => {}}
          onExportFile={() => {}}
        />,
      )
      expect(getByTestId('import-toggle')).toBeTruthy()
      expect(getByTestId('export-toggle')).toBeTruthy()
      fireEvent.click(getByTestId('import-toggle'))
      expect(getByTestId('import-terminal')).toBeTruthy()
      expect(queryByTestId('import-cmux')).toBeNull()

      fireEvent.click(getByTestId('export-toggle'))
      expect(getByTestId('export-terminal')).toBeTruthy()
      expect(getByTestId('export-file')).toBeTruthy()
    } finally {
      delete (window.navigator as { platform?: string }).platform
    }
  })

  it('the file-export status line renders under the row; errors take the error style', () => {
    const info = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onExportFile={() => {}}
        exportStatus={{ kind: 'info', text: 'Exported to /home/adam/Downloads/umux-layouts.json' }}
      />,
    )
    expect(info.getByTestId('export-status').textContent).toContain('Exported to')
    info.unmount()

    const failure = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onExportFile={() => {}}
        exportStatus={{ kind: 'error', text: 'Downloads is not writable' }}
      />,
    )
    expect(failure.getByTestId('export-status').textContent).toContain(
      'Downloads is not writable',
    )
    expect(failure.getByTestId('export-status').className).toContain('settings-status--error')
  })
})

// --- Factory reset (#74) ------------------------------------------------------
//
// Assumptions encoded:
//  - The Reset row renders only when the parent passes onResetAll.
//  - Two deliberate clicks: the first ARMS (label changes, onResetAll NOT
//    called), the second FIRES. A stray press can never wipe the store.
//  - The invoke + relaunch live in WorkspaceShell — this component only
//    reports upward (same invoke-free contract as every other row).
describe('SettingsDialog factory reset (#74)', () => {
  it('hides the Reset section when no onResetAll is given', () => {
    const { queryByTestId } = render(
      <SettingsDialog settings={defaultSettings} onChange={() => {}} onClose={() => {}} />,
    )
    expect(queryByTestId('reset-open')).toBeNull()
    expect(queryByTestId('reset-button')).toBeNull()
  })

  // 2026-10-02 rework: the entry button OPENS the reset screen; the confirm
  // flow itself lives there, unchanged (arm on first click, fire on second).
  it('the entry button opens a dedicated reset screen with the confirm inside', () => {
    const onResetAll = vi.fn()
    const { getByTestId, queryByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onResetAll={onResetAll}
      />,
    )
    expect(queryByTestId('reset-button')).toBeNull()

    fireEvent.click(getByTestId('reset-open'))

    expect(getByTestId('settings-back')).toBeTruthy()
    expect(getByTestId('reset-row')).toBeTruthy()
    expect(getByTestId('reset-button')).toBeTruthy()
    // The reset screen REPLACES the settings page too.
    expect(queryByTestId('toggle-notifications')).toBeNull()

    fireEvent.click(getByTestId('settings-back'))
    expect(queryByTestId('reset-button')).toBeNull()
    expect(getByTestId('toggle-notifications')).toBeTruthy()
  })

  it('the first click only ARMS the button — onResetAll does not fire', () => {
    const onResetAll = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onResetAll={onResetAll}
      />,
    )

    fireEvent.click(getByTestId('reset-open'))
    const button = getByTestId('reset-button')
    expect(button.textContent).toMatch(/reset umux/i)
    fireEvent.click(button)

    expect(button.textContent).toMatch(/really reset everything/i)
    expect(onResetAll).not.toHaveBeenCalled()
  })

  it('the second click fires onResetAll exactly once', () => {
    const onResetAll = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onResetAll={onResetAll}
      />,
    )

    fireEvent.click(getByTestId('reset-open'))
    const button = getByTestId('reset-button')
    fireEvent.click(button) // arm
    fireEvent.click(button) // confirm

    expect(onResetAll).toHaveBeenCalledTimes(1)
  })

  // --- umux Storestation (#86, v1.7.0) -------------------------------------

  // The Storestation section only renders when the parent wires the toggle
  // (the same optional-prop contract as the updates row): absent handler =
  // absent entry button AND absent sub-view, so the OFF state's dialog is
  // byte-identical to v1.6.x's.
  it('hides the Storestation section when no toggle handler is wired', () => {
    const { queryByTestId } = render(
      <SettingsDialog settings={defaultSettings} onChange={() => {}} onClose={() => {}} />,
    )
    expect(queryByTestId('storestation-open')).toBeNull()
    expect(queryByTestId('toggle-storestation')).toBeNull()
  })

  // 2026-10-02 rework: the main settings page keeps only the entry BUTTON;
  // the switches live in the dedicated sub-view it opens. Opening shows the
  // Back button and the daemon toggle mirroring the persisted setting (OFF
  // by default).
  it('opens a dedicated Storestation view with the daemon toggle defaulting OFF', () => {
    const { getByTestId, queryByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onStorestationToggle={() => {}}
        storestationStatus={null}
      />,
    )
    expect(getByTestId('storestation-open')).toBeTruthy()
    expect(queryByTestId('toggle-storestation')).toBeNull()

    fireEvent.click(getByTestId('storestation-open'))

    expect(getByTestId('settings-back')).toBeTruthy()
    expect(getByTestId('toggle-storestation')).toHaveAttribute('aria-checked', 'false')
    expect(getByTestId('toggle-storestation').getAttribute('aria-label')).toMatch(
      /storestation/i,
    )
    // The sub-view REPLACES the settings page: not one main-page control
    // survives (2026-10-02 rework round 2, Adam).
    expect(queryByTestId('toggle-notifications')).toBeNull()
    expect(queryByTestId('reset-button')).toBeNull()
    expect(queryByTestId('update-check')).toBeNull()
    // …but the settings.json footnote is ALWAYS the last line (round 3).
    expect(document.querySelector('.settings-footnote')).toBeTruthy()
  })

  // Back and Escape both return ONE level (sub-view → main page) without
  // closing the dialog; on the main page Escape closes as before.
  it('back and Escape return from the Storestation view without closing', () => {
    const onClose = vi.fn()
    const { getByTestId, queryByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={onClose}
        onStorestationToggle={() => {}}
      />,
    )
    fireEvent.click(getByTestId('storestation-open'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(queryByTestId('settings-back')).toBeNull()

    fireEvent.click(getByTestId('storestation-open'))
    fireEvent.click(getByTestId('settings-back'))
    expect(onClose).not.toHaveBeenCalled()
    expect(queryByTestId('toggle-storestation')).toBeNull()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // The toggle reports UPWARD (invoke-free component): the click hands the
  // requested next state to the parent, which runs the spawn/stop flow.
  it('reports a daemon-toggle flip to the parent in both directions', () => {
    const onStorestationToggle = vi.fn()
    const { getByTestId, rerender } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onStorestationToggle={onStorestationToggle}
      />,
    )
    fireEvent.click(getByTestId('storestation-open'))
    fireEvent.click(getByTestId('toggle-storestation'))
    expect(onStorestationToggle).toHaveBeenCalledWith(true)

    // After the parent persisted ON, the switch mirrors it and a click
    // reports OFF (the stop direction).
    rerender(
      <SettingsDialog
        settings={{
          ...defaultSettings,
          storestation: { daemonEnabled: true, autostartEnabled: false },
        }}
        onChange={() => {}}
        onClose={() => {}}
        onStorestationToggle={onStorestationToggle}
      />,
    )
    expect(getByTestId('toggle-storestation')).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(getByTestId('toggle-storestation'))
    expect(onStorestationToggle).toHaveBeenLastCalledWith(false)
  })

  // The status line (sub-view only): running names the daemon's version and
  // session count; stopped says so; no status yet renders nothing.
  it('reflects the live daemon status', () => {
    const { getByTestId, queryByTestId, rerender } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onStorestationToggle={() => {}}
        storestationStatus={null}
      />,
    )
    fireEvent.click(getByTestId('storestation-open'))
    expect(queryByTestId('storestation-status')).toBeNull()

    rerender(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onStorestationToggle={() => {}}
        storestationStatus={{ enabled: true, running: true, version: '1.7.0', sessions: 2 }}
      />,
    )
    const status = getByTestId('storestation-status')
    expect(status.textContent).toMatch(/running/i)
    expect(status.textContent).toContain('1.7.0')
    expect(status.textContent).toContain('2')

    rerender(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onStorestationToggle={() => {}}
        storestationStatus={{ enabled: true, running: false }}
      />,
    )
    expect(getByTestId('storestation-status').textContent).toMatch(/stopped/i)
  })

  // #102 (v1.7.6 P2): the version gate's refusal renders as the Storestation
  // error card — a clear message INSTEAD of a crash. The card shows only
  // while the router carries a non-empty gateError; success or switching
  // Storestation off clears it (the backend owns the lifecycle).
  it('shows the version-gate error card when the daemon is incompatible (#102)', () => {
    const base = {
      settings: defaultSettings,
      onChange: () => {},
      onClose: () => {},
      onStorestationToggle: () => {},
    }
    const { getByTestId, queryByTestId, rerender } = render(
      <SettingsDialog
        {...base}
        storestationStatus={{ enabled: true, running: true, version: '2.0.0' }}
      />,
    )
    fireEvent.click(getByTestId('storestation-open'))
    // No gate error → no card.
    expect(queryByTestId('storestation-gate-error')).toBeNull()

    rerender(
      <SettingsDialog
        {...base}
        storestationStatus={{
          enabled: true,
          running: true,
          version: '2.0.0',
          gateError:
            'the running umux Storestation daemon is v2.0.0 — NEWER than this app (v1.7.6).',
        }}
      />,
    )
    const card = getByTestId('storestation-gate-error')
    expect(card.textContent).toContain('NEWER than this app')

    // An empty-string gateError counts as absent (null semantics).
    rerender(
      <SettingsDialog
        {...base}
        storestationStatus={{ enabled: true, running: false, gateError: '' }}
      />,
    )
    expect(queryByTestId('storestation-gate-error')).toBeNull()
  })

  // #89 (v1.7.0 phase 7 — story 108 complete): the sub-view shows ALL THREE
  // controls — daemon toggle, autostart toggle, live status. The autostart
  // toggle mirrors its persisted flag and reports flips upward like the
  // daemon one; without the parent's handler the row is absent (backward
  // compatible with the phase-4 section).
  it('shows all three Storestation controls and reports autostart flips (#89)', () => {
    const onStorestationToggle = vi.fn()
    const onStorestationAutostartToggle = vi.fn()
    const { getByTestId, rerender } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onStorestationToggle={onStorestationToggle}
        onStorestationAutostartToggle={onStorestationAutostartToggle}
        storestationStatus={{ enabled: true, running: false }}
      />,
    )
    fireEvent.click(getByTestId('storestation-open'))
    // Three controls present.
    expect(getByTestId('toggle-storestation')).toBeTruthy()
    expect(getByTestId('toggle-storestation-autostart')).toBeTruthy()
    expect(getByTestId('storestation-status')).toBeTruthy()
    // Autostart starts OFF (opt-in everywhere).
    expect(getByTestId('toggle-storestation-autostart')).toHaveAttribute('aria-checked', 'false')

    // The flip reports upward; the persisted ON state mirrors back.
    fireEvent.click(getByTestId('toggle-storestation-autostart'))
    expect(onStorestationAutostartToggle).toHaveBeenCalledWith(true)
    expect(onStorestationToggle).not.toHaveBeenCalled()

    rerender(
      <SettingsDialog
        settings={{
          ...defaultSettings,
          storestation: { daemonEnabled: false, autostartEnabled: true },
        }}
        onChange={() => {}}
        onClose={() => {}}
        onStorestationToggle={onStorestationToggle}
        onStorestationAutostartToggle={onStorestationAutostartToggle}
        storestationStatus={{ enabled: true, running: false }}
      />,
    )
    expect(getByTestId('toggle-storestation-autostart')).toHaveAttribute('aria-checked', 'true')
  })

  it('hides the autostart row when the parent has no handler (phase-4 shape intact)', () => {
    const { getByTestId, queryByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onStorestationToggle={() => {}}
      />,
    )
    expect(getByTestId('storestation-open')).toBeTruthy()

    fireEvent.click(getByTestId('storestation-open'))

    expect(getByTestId('toggle-storestation')).toBeTruthy()
    expect(queryByTestId('storestation-autostart-row')).toBeNull()
  })

  // --- umux Core (Always-On device, #94, v1.7.5 phase 2) -------------------
  //
  // Assumptions (state-before-RED): the Core switch has NO settings.json
  // entry — the daemon owns the flag — so the component's contract is
  // mirror-and-report: `coreStatus` IS the daemon's view (enabled/held/
  // instruction) plus the parent's `error` from a failed op; the click
  // reports upward; nothing renders from local state.

  // The same optional-prop contract as Storestation: no wired handler = no
  // section at all, the dialog is byte-identical to the pre-Core tree.
  it('hides the Core section when no toggle handler is wired', () => {
    const { queryByTestId } = render(
      <SettingsDialog settings={defaultSettings} onChange={() => {}} onClose={() => {}} />,
    )
    expect(queryByTestId('core-open')).toBeNull()
    expect(queryByTestId('toggle-core')).toBeNull()
  })

  // AC1: the switch is OFF by default and MIRRORS the daemon-reported
  // state — with a daemon reporting enabled, the freshly opened view shows
  // it ON. The entry button reads "Core (Always-On device)".
  it('opens the Core view; the switch mirrors the daemon-reported state, OFF by default', () => {
    const { getByTestId, queryByTestId, rerender } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={() => {}}
        coreStatus={{ enabled: false, held: false, instruction: null, error: null }}
      />,
    )
    expect(getByTestId('core-open').textContent).toMatch(/umux Core \(Always-On\)/)
    expect(queryByTestId('toggle-core')).toBeNull()

    fireEvent.click(getByTestId('core-open'))

    expect(getByTestId('settings-back')).toBeTruthy()
    expect(getByTestId('toggle-core').getAttribute('aria-label')).toMatch(
      /umux Core \(Always-On\)/,
    )
    expect(getByTestId('toggle-core')).toHaveAttribute('aria-checked', 'false')

    // The parent re-syncs the mirror from the daemon (its only source of
    // truth): an enabled daemon shows the switch ON.
    rerender(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={() => {}}
        coreStatus={{ enabled: true, held: true, instruction: null, error: null }}
      />,
    )
    expect(getByTestId('toggle-core')).toHaveAttribute('aria-checked', 'true')
  })

  // The view replaces the whole settings page; the footnote is ALWAYS the
  // last line inside it (2026-10-02 rework rule, carried to Core).
  it('the Core view replaces the main page and keeps the footnote last', () => {
    const { getByTestId, queryByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={() => {}}
        coreStatus={{ enabled: false, held: false, instruction: null, error: null }}
      />,
    )
    fireEvent.click(getByTestId('core-open'))

    expect(queryByTestId('toggle-notifications')).toBeNull()
    expect(queryByTestId('toggle-storestation')).toBeNull()
    expect(queryByTestId('reset-button')).toBeNull()
    expect(document.querySelector('.settings-footnote')).toBeTruthy()
    // One Back button — the Core view's own (Storestation's lives in ITS
    // view; they never render together).
    expect(document.querySelectorAll('[data-testid="settings-back"]').length).toBe(1)
  })

  // AC2 (component side of the pessimistic flow): the click reports the
  // requested next state upward — the parent spawns the daemon when absent
  // and sends core.set; the switch only ever MIRRORS the daemon's answer.
  it('reports a core-toggle flip to the parent in both directions', () => {
    const onCoreToggle = vi.fn()
    const { getByTestId, rerender } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={onCoreToggle}
        coreStatus={{ enabled: false, held: false, instruction: null, error: null }}
      />,
    )
    fireEvent.click(getByTestId('core-open'))
    fireEvent.click(getByTestId('toggle-core'))
    expect(onCoreToggle).toHaveBeenCalledWith(true)

    // After the daemon answered ON, a click reports the OFF direction.
    rerender(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={onCoreToggle}
        coreStatus={{ enabled: true, held: true, instruction: null, error: null }}
      />,
    )
    expect(getByTestId('toggle-core')).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(getByTestId('toggle-core'))
    expect(onCoreToggle).toHaveBeenLastCalledWith(false)
  })

  // AC3: a failed op leaves the persisted (daemon-reported) state UNTOUCHED
  // and surfaces the error — the switch keeps showing the daemon's truth,
  // the error renders in the view, and nothing hides silently.
  it('a failed op renders the error and leaves the mirrored state untouched', () => {
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={() => {}}
        coreStatus={{
          enabled: false,
          held: false,
          instruction: null,
          error: 'umux Storestation is not running.',
        }}
      />,
    )
    fireEvent.click(getByTestId('core-open'))

    const error = getByTestId('core-error')
    expect(error.textContent).toContain('umux Storestation is not running.')
    expect(getByTestId('toggle-core')).toHaveAttribute('aria-checked', 'false')
  })

  // AC4: the platform instruction renders when present (the battery caveat
  // on macOS) and the line is ABSENT when there is nothing to instruct
  // about — the screen hides nothing, and invents nothing.
  it('renders the platform instruction only when the daemon reports one', () => {
    const { getByTestId, queryByTestId, rerender } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={() => {}}
        coreStatus={{
          enabled: true,
          held: true,
          instruction: 'Running on battery power: macOS can still force sleep.',
          error: null,
        }}
      />,
    )
    fireEvent.click(getByTestId('core-open'))
    expect(getByTestId('core-instruction').textContent).toContain(
      'Running on battery power',
    )

    rerender(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={() => {}}
        coreStatus={{ enabled: true, held: true, instruction: null, error: null }}
      />,
    )
    expect(queryByTestId('core-instruction')).toBeNull()
  })

  // The daemon status line: a running daemon names itself and says whether
  // the sleep block is held; a stopped daemon says so.
  it('reflects the daemon status in the Core view', () => {
    const { getByTestId, rerender } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={() => {}}
        coreStatus={{ enabled: true, held: true, instruction: null, error: null }}
        storestationStatus={{ enabled: true, running: true, version: '1.7.0' }}
      />,
    )
    fireEvent.click(getByTestId('core-open'))
    const status = getByTestId('core-status')
    expect(status.textContent).toMatch(/running/i)
    expect(status.textContent).toContain('1.7.0')
    expect(status.textContent).toMatch(/sleep prevention held\./i)

    rerender(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={() => {}}
        coreStatus={{ enabled: true, held: false, instruction: null, error: null }}
        storestationStatus={{ enabled: true, running: false }}
      />,
    )
    expect(getByTestId('core-status').textContent).toMatch(/daemon stopped\./i)
  })

  // Escape returns ONE level (Core view → main page) without closing the
  // dialog — the one dismissal reflex per level, same as Storestation.
  it('Escape returns from the Core view to the main page without closing', () => {
    const onClose = vi.fn()
    const { getByTestId, queryByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={onClose}
        onCoreToggle={() => {}}
        coreStatus={{ enabled: false, held: false, instruction: null, error: null }}
      />,
    )
    fireEvent.click(getByTestId('core-open'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(queryByTestId('toggle-core')).toBeNull()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // --- The Windows lid caveat (issue #95 follow-up, 2026-10-04) ------------
  //
  // Assumptions (state-before-RED): on Windows the HELD instruction IS the
  // lid caveat — a long how-to that drowns the Settings screen — so the
  // screen renders a SHORT note plus a help button, and the full step list
  // lives one level deeper. Every OTHER instruction still renders in full:
  // Windows refusals (held:false) and non-Windows caveats (the macOS
  // battery note) hide nothing.

  const setPlatform = (value: string) => {
    Object.defineProperty(window.navigator, 'platform', { value, configurable: true })
  }
  const restorePlatform = () => {
    // The jsdom value is a prototype getter; deleting the own property
    // restores it.
    delete (window.navigator as { platform?: string }).platform
  }
  const LID_INSTRUCTION =
    'umux Core is keeping this machine awake while idle. If this device has a closing lid: the lid-close action still follows your Windows power plan — to stay awake with the lid closed, set it to "Do nothing" in Power Options (Control Panel → "Choose what closing the lid does").'

  // On Windows the held instruction is the lid caveat: SHORT note + button,
  // never the raw paragraph; the button opens the step-by-step view.
  it('on Windows, a held lid caveat renders short with a help view, not the raw string', () => {
    setPlatform('Win32')
    try {
      const { getByTestId, queryByTestId } = render(
        <SettingsDialog
          settings={defaultSettings}
          onChange={() => {}}
          onClose={() => {}}
          onCoreToggle={() => {}}
          coreStatus={{ enabled: true, held: true, instruction: LID_INSTRUCTION, error: null }}
        />,
      )
      fireEvent.click(getByTestId('core-open'))

      // The raw how-to paragraph is GONE from the screen; a short note and
      // the button take its place.
      expect(queryByTestId('core-instruction')).toBeNull()
      expect(getByTestId('core-lid-note').textContent).toMatch(/power plan/i)
      expect(getByTestId('core-lid-note').textContent).not.toContain('Control Panel')

      // The help view: one level deeper, with the actual steps; Back
      // returns to the Core view (the switch is there again).
      fireEvent.click(getByTestId('core-lid-help'))
      const help = getByTestId('core-lid-help-view')
      expect(help.textContent).toContain('Choose what closing the lid does')
      expect(help.textContent).toContain('Do nothing')
      fireEvent.click(getByTestId('settings-back'))
      expect(queryByTestId('core-lid-help-view')).toBeNull()
      expect(queryByTestId('toggle-core')).not.toBeNull()
    } finally {
      restorePlatform()
    }
  })

  // A Windows refusal (held:false) is an error, not a how-to — it still
  // renders in full, with no help button to dilute it.
  it('on Windows, a not-held instruction still renders in full (refusals hide nothing)', () => {
    setPlatform('Win32')
    try {
      const { getByTestId, queryByTestId } = render(
        <SettingsDialog
          settings={defaultSettings}
          onChange={() => {}}
          onClose={() => {}}
          onCoreToggle={() => {}}
          coreStatus={{
            enabled: true,
            held: false,
            instruction: 'Windows refused the Always-On hold (SetThreadExecutionState failed).',
            error: null,
          }}
        />,
      )
      fireEvent.click(getByTestId('core-open'))
      expect(getByTestId('core-instruction').textContent).toContain('refused')
      expect(queryByTestId('core-lid-help')).toBeNull()
    } finally {
      restorePlatform()
    }
  })

  // Off Windows (the macOS battery caveat in this test) the instruction
  // renders in full as before — the Windows help flow is Windows-only.
  it('off Windows, the instruction renders in full with no help button', () => {
    setPlatform('MacIntel')
    try {
      const { getByTestId, queryByTestId } = render(
        <SettingsDialog
          settings={defaultSettings}
          onChange={() => {}}
          onClose={() => {}}
          onCoreToggle={() => {}}
          coreStatus={{
            enabled: true,
            held: true,
            instruction: 'Running on battery power: macOS can still force sleep.',
            error: null,
          }}
        />,
      )
      fireEvent.click(getByTestId('core-open'))
      expect(getByTestId('core-instruction').textContent).toContain('Running on battery power')
      expect(queryByTestId('core-lid-help')).toBeNull()
    } finally {
      restorePlatform()
    }
  })
})

// App version label (#107 / story 16): the updater row names the INSTALLED
// version in both settled states — read through the app's own version API by
// the parent and passed through (never hardcoded here).
describe('SettingsDialog app version label (#107)', () => {
  const updatesFor = (state: UpdateState) => ({
    state,
    onCheck: () => {},
    onInstall: () => {},
  })
  const renderWith = (props: {
    appVersion?: string
    state: UpdateState
  }) =>
    render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        appVersion={props.appVersion}
        updates={updatesFor(props.state)}
      />,
    )

  it('renders the installed version beside the up-to-date status', () => {
    renderWith({ appVersion: '1.7.6', state: { kind: 'up-to-date' } })
    expect(screen.getByText('umux is up to date (1.7.6).')).toBeTruthy()
  })

  it('renders the installed version beside the update-available status', () => {
    renderWith({
      appVersion: '1.7.6',
      state: { kind: 'available', version: '1.8.0' },
    })
    expect(
      screen.getByText('umux 1.8.0 is available (installed: 1.7.6).'),
    ).toBeTruthy()
  })

  it('renders the old wording when no version resolved yet', () => {
    renderWith({ state: { kind: 'up-to-date' } })
    expect(screen.getByText('umux is up to date.')).toBeTruthy()
  })

  it('renders the available state without the version when none resolved', () => {
    renderWith({ state: { kind: 'available', version: '1.8.0' } })
    expect(screen.getByText('umux 1.8.0 is available.')).toBeTruthy()
  })
})

// --- umux Core Session (#114, phase 4) --------------------------------------
//
// Assumptions (state-before-RED): the section MIRRORS the daemon's
// `core.session` object (the shape the status contract pins) and reports
// start/extend/stop UPWARD — the parent drives the SAME daemon ops the CLI
// does. The length dialog only parses the `<n>{s|m|h}` grammar locally and
// offers the default ("90m"); the 24 h cap stays the daemon's refusal, which
// arrives as `coreStatus.error` and renders visibly. The end state renders
// from the DAEMON's ended record (lastEndedAt), never from local guessing;
// the countdown computes from the ABSOLUTE endsAt and asks the parent to
// re-probe at the deadline. Platform split (#113, macOS-only Core Session
// since the 2026-11-15 hotfix): on macOS there is NO Core switch — the
// section IS Core Session (BETA); Windows/Linux keep the Core switch ONLY
// (the daemon refuses sessions there — no session controls anywhere).
describe('SettingsDialog Core Session (#114)', () => {
  const setPlatform = (value: string) => {
    Object.defineProperty(window.navigator, 'platform', { value, configurable: true })
  }
  const restorePlatform = () => {
    // The jsdom value is a prototype getter; deleting the own property
    // restores it.
    delete (window.navigator as { platform?: string }).platform
  }

  const sessionProps = () => ({
    onSessionStart: vi.fn(),
    onSessionExtend: vi.fn(),
    onSessionStop: vi.fn(),
    onSessionExpiry: vi.fn(),
  })

  type CoreStatus = {
    enabled: boolean
    held: boolean
    instruction: string | null
    session?: CoreSessionStatus | null
    error: string | null
  }

  const activeSession = (endsAt: number): CoreSessionStatus => ({
    active: true,
    endsAt,
    remainingSecs: null,
    lastEndedAt: null,
    lastEndReason: null,
  })

  // Renders the dialog and OPENS the Core/Core Session view (every test
  // below works inside that sub-view).
  const renderCoreView = (opts: {
    platform?: string
    handlers?: ReturnType<typeof sessionProps>
    coreStatus?: CoreStatus
  }) => {
    if (opts.platform != null) setPlatform(opts.platform)
    const utils = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onCoreToggle={() => {}}
        coreStatus={
          opts.coreStatus ?? {
            enabled: false,
            held: false,
            instruction: null,
            error: null,
          }
        }
        {...(opts.handlers ?? sessionProps())}
      />,
    )
    fireEvent.click(utils.getByTestId('core-open'))
    return utils
  }

  // macOS: no Core switch — the entry button and the section are Core
  // Session, with the BETA badge and the Insomnia info line.
  it('on macOS there is no Core switch — the section is Core Session (BETA) with the Insomnia line', () => {
    setPlatform('MacIntel')
    try {
      const utils = render(
        <SettingsDialog
          settings={defaultSettings}
          onChange={() => {}}
          onClose={() => {}}
          onCoreToggle={() => {}}
          coreStatus={{ enabled: false, held: false, instruction: null, error: null }}
          {...sessionProps()}
        />,
      )
      expect(utils.getByTestId('core-open').textContent).toBe('umux Core Session')
      fireEvent.click(utils.getByTestId('core-open'))
      expect(utils.queryByTestId('toggle-core')).toBeNull()
      expect(utils.getByTestId('core-session-beta').textContent).toBe('BETA')
      expect(utils.getByTestId('core-session-insomnia').textContent).toContain('Insomnia')
      expect(utils.getByTestId('toggle-core-session')).toBeTruthy()
    } finally {
      restorePlatform()
    }
  })

  // Windows/Linux (2026-11-15 hotfix): the shipped Core switch stays and
  // there are NO session controls anywhere — Core Session is macOS-only,
  // refused by the daemon off the Mac (the macOS switch-with-dialog above).
  it('on Windows/Linux the Core switch stays and no session controls exist', () => {
    const { getByTestId, queryByTestId } = renderCoreView({})
    expect(getByTestId('toggle-core')).toBeTruthy()
    expect(queryByTestId('toggle-core-session')).toBeNull()
    expect(queryByTestId('core-session-row')).toBeNull()
    expect(queryByTestId('core-session-start')).toBeNull()
    expect(queryByTestId('core-session-extend')).toBeNull()
    expect(queryByTestId('core-session-stop')).toBeNull()
  })

  // The macOS switch ON opens the length dialog with the default offered;
  // applying reports start with SECONDS (the CLI grammar parsed locally).
  it('the macOS switch opens the length dialog with the default offered; applying reports start', async () => {
    setPlatform('MacIntel')
    try {
      const handlers = sessionProps()
      const { getByTestId, queryByTestId } = renderCoreView({ platform: 'MacIntel', handlers })
      fireEvent.click(getByTestId('toggle-core-session'))
      const input = getByTestId('core-session-duration') as HTMLInputElement
      expect(input.value).toBe('90m')
      fireEvent.change(input, { target: { value: '2h' } })
      fireEvent.click(getByTestId('core-session-apply'))
      expect(handlers.onSessionStart).toHaveBeenCalledTimes(1)
      expect(handlers.onSessionStart).toHaveBeenCalledWith(7200)
      // The exit animation holds the dialog mounted for its .is-closing window.
      await waitFor(() => expect(queryByTestId('core-session-dialog')).toBeNull())
    } finally {
      restorePlatform()
    }
  })

  // An unparseable length stays in the dialog with a visible error and
  // starts NOTHING (never a silent no-op, never a bad op).
  it('an unparseable length shows a visible dialog error and starts nothing', () => {
    setPlatform('MacIntel')
    try {
      const handlers = sessionProps()
      const { getByTestId } = renderCoreView({ platform: 'MacIntel', handlers })
      fireEvent.click(getByTestId('toggle-core-session'))
      fireEvent.change(getByTestId('core-session-duration'), { target: { value: 'abc' } })
      fireEvent.click(getByTestId('core-session-apply'))
      expect(handlers.onSessionStart).not.toHaveBeenCalled()
      expect(getByTestId('core-session-dialog-error').textContent).toContain('45s')
      expect(getByTestId('core-session-dialog')).toBeTruthy()
    } finally {
      restorePlatform()
    }
  })

  // Cancel backs out without starting anything (the one-reflex rule: Escape
  // closes ONLY the dialog).
  it('cancel and Escape back out of the length dialog without starting a session', async () => {
    setPlatform('MacIntel')
    try {
      const handlers = sessionProps()
      const { getByTestId, queryByTestId } = renderCoreView({ platform: 'MacIntel', handlers })
      fireEvent.click(getByTestId('toggle-core-session'))
      fireEvent.click(getByTestId('core-session-cancel'))
      // The exit animation holds the dialog mounted for its .is-closing
      // window — the release must land BEFORE the reopen below (the same
      // element flips back to its enter state instead of stacking).
      await waitFor(() => expect(queryByTestId('core-session-dialog')).toBeNull())
      expect(handlers.onSessionStart).not.toHaveBeenCalled()

      fireEvent.click(getByTestId('toggle-core-session'))
      fireEvent.keyDown(window, { key: 'Escape' })
      await waitFor(() => expect(queryByTestId('core-session-dialog')).toBeNull())
      expect(handlers.onSessionStart).not.toHaveBeenCalled()
      // The Core view itself survived — Escape was the dialog's key only.
      expect(getByTestId('toggle-core-session')).toBeTruthy()
    } finally {
      restorePlatform()
    }
  })

  // Toggling the macOS switch OFF reports the stop of the live session.
  it('toggling the macOS switch OFF reports stop of the live session', () => {
    setPlatform('MacIntel')
    try {
      const handlers = sessionProps()
      const endsAt = Math.floor(Date.now() / 1000) + 600
      const { getByTestId } = renderCoreView({
        platform: 'MacIntel',
        handlers,
        coreStatus: {
          enabled: false,
          held: true,
          instruction: null,
          session: activeSession(endsAt),
          error: null,
        },
      })
      expect(getByTestId('toggle-core-session')).toHaveAttribute('aria-checked', 'true')
      fireEvent.click(getByTestId('toggle-core-session'))
      expect(handlers.onSessionStop).toHaveBeenCalledTimes(1)
    } finally {
      restorePlatform()
    }
  })

  // The countdown renders from the ABSOLUTE endsAt, ticks once a second,
  // and asks the parent to re-probe exactly ONCE at the deadline — the end
  // state comes back from the daemon's settled mirror, not local guessing.
  it('the countdown renders from endsAt, ticks, and re-probes once at the deadline', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-10-25T12:00:00'))
      const handlers = sessionProps()
      const endsAt = Math.floor(Date.now() / 1000) + 90
      const { getByTestId } = renderCoreView({
        handlers,
        coreStatus: {
          enabled: false,
          held: true,
          instruction: null,
          session: activeSession(endsAt),
          error: null,
        },
      })
      expect(getByTestId('core-session-countdown').textContent).toContain('1m 30s')
      expect(getByTestId('core-session-countdown').textContent).toContain('until')
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(getByTestId('core-session-countdown').textContent).toContain('1m 29s')
      act(() => {
        vi.advanceTimersByTime(90_000)
      })
      expect(handlers.onSessionExpiry).toHaveBeenCalledTimes(1)
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(handlers.onSessionExpiry).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  // After expiry/stop the daemon's ended record is the end state: the time
  // it names is the daemon's own lastEndedAt (formatted HH:MM).
  it('after expiry/stop the ended state renders with the daemon-recorded time', () => {
    const endedAt = 1761400000
    const { getByTestId, queryByTestId } = renderCoreView({
      coreStatus: {
        enabled: false,
        held: false,
        instruction: null,
        session: {
          active: false,
          endsAt: null,
          remainingSecs: null,
          lastEndedAt: endedAt,
          lastEndReason: 'expired',
        },
        error: null,
      },
    })
    expect(queryByTestId('core-session-countdown')).toBeNull()
    expect(getByTestId('core-session-ended').textContent).toBe(
      `Session ended at ${formatSessionClock(endedAt)}.`,
    )
  })

  // A refusal (Core ON, the cap — daemon-answered) is VISIBLE: the parent's
  // error lands in the section's error line, never silence.
  it('a refusal surfaces as the visible error, never silence', () => {
    setPlatform('MacIntel')
    try {
      const { getByTestId } = renderCoreView({
        platform: 'MacIntel',
        coreStatus: {
          enabled: false,
          held: false,
          instruction: null,
          error:
            'umux Core (Always-On) is retired on macOS — `core-session start` (beta) replaced it as the way to keep this machine awake.',
        },
      })
      expect(getByTestId('core-error').textContent).toContain('core-session start')
    } finally {
      restorePlatform()
    }
  })
})

// The pure session helpers (#114): the CLI's duration grammar, the compact
// countdown, and the HH:MM clock the end state shows.
describe('Core Session helpers (#114)', () => {
  it('parseSessionDuration speaks the CLI grammar', () => {
    expect(parseSessionDuration('90m')).toBe(5400)
    expect(parseSessionDuration('45')).toBe(45)
    expect(parseSessionDuration('45s')).toBe(45)
    expect(parseSessionDuration('2h')).toBe(7200)
    expect(parseSessionDuration(' 90m ')).toBe(5400)
    expect(parseSessionDuration('0')).toBeNull()
    expect(parseSessionDuration('90x')).toBeNull()
    expect(parseSessionDuration('m')).toBeNull()
    expect(parseSessionDuration('')).toBeNull()
    expect(parseSessionDuration('abc')).toBeNull()
  })

  it('formatSessionCountdown renders h/m/s compactly and clamps at zero', () => {
    expect(formatSessionCountdown(3725)).toBe('1h 02m 05s')
    expect(formatSessionCountdown(65)).toBe('1m 05s')
    expect(formatSessionCountdown(45)).toBe('45s')
    expect(formatSessionCountdown(0)).toBe('0s')
    expect(formatSessionCountdown(-5)).toBe('0s')
  })

  it('formatSessionClock renders a zero-padded local HH:MM', () => {
    const d = new Date()
    d.setHours(10, 5, 0, 0)
    expect(formatSessionClock(Math.floor(d.getTime() / 1000))).toBe('10:05')
    d.setHours(23, 59, 0, 0)
    expect(formatSessionClock(Math.floor(d.getTime() / 1000))).toBe('23:59')
  })
})

// Launch mode (#78, v1.9.0 F1): the "Plain umux opens the Terminal" switch.
// The key is the SAME defaultLaunchMode the store already carries and the
// CLI already writes; the switch mirrors it through aria-checked and flips
// it through the usual onChange round-trip — nothing else.
describe('SettingsDialog: launch-mode switch (#78, v1.9.0)', () => {
  it('renders the saved defaultLaunchMode through aria-checked', () => {
    const gui = render(
      <SettingsDialog
        settings={{ ...defaultSettings, defaultLaunchMode: 'gui' }}
        onChange={() => {}}
        onClose={() => {}}
      />,
    )
    expect(gui.getByTestId('toggle-launch-mode')).toHaveAttribute('aria-checked', 'false')
    gui.unmount()

    const tui = render(
      <SettingsDialog
        settings={{ ...defaultSettings, defaultLaunchMode: 'tui' }}
        onChange={() => {}}
        onClose={() => {}}
      />,
    )
    expect(tui.getByTestId('toggle-launch-mode')).toHaveAttribute('aria-checked', 'true')
    tui.unmount()
  })

  it('flipping the switch reports the launch-mode patch and nothing else', () => {
    // The component stays dumb: with the saved value "gui", a click reports
    // 'tui' — the PARENT applies the patch by re-rendering with new props.
    const onChange = vi.fn()
    const first = render(
      <SettingsDialog
        settings={{ ...defaultSettings, defaultLaunchMode: 'gui' }}
        onChange={onChange}
        onClose={() => {}}
      />,
    )
    fireEvent.click(first.getByTestId('toggle-launch-mode'))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({ defaultLaunchMode: 'tui' })
    first.unmount()

    // The applied state ("tui") round-trips back down: the next click
    // reports 'gui'.
    const second = render(
      <SettingsDialog
        settings={{ ...defaultSettings, defaultLaunchMode: 'tui' }}
        onChange={onChange}
        onClose={() => {}}
      />,
    )
    fireEvent.click(second.getByTestId('toggle-launch-mode'))
    expect(onChange).toHaveBeenLastCalledWith({ defaultLaunchMode: 'gui' })
    second.unmount()
  })
})

// Desktop ↔ Terminal transfer (#80, v1.9.0 F1) → REWORKED 2026-11-22 (PO):
// the standalone row is GONE — the two actions live in the Import dropdown
// ("from Terminal" / "to Terminal"), each opening the SAME wizard the cmux
// import uses. The dialog therefore renders no transfer row, no transfer
// buttons and no transfer status line ever; the old onTransfer/transferStatus
// props are replaced by onTransferWizard(direction).
describe('SettingsDialog: the Desktop-Terminal row is gone (#80 moved into Import, 2026-11-22)', () => {
  it('no transfer row, buttons or status line render — even fully wired', () => {
    const { queryByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onImportWizard={() => {}}
        onTransferWizard={() => {}}
      />,
    )
    expect(queryByTestId('transfer-row')).toBeNull()
    expect(queryByTestId('transfer-export')).toBeNull()
    expect(queryByTestId('transfer-import')).toBeNull()
    expect(queryByTestId('transfer-status')).toBeNull()
  })
})

// --- v2.1.0 (#139): the Accent color section ----------------------------------
//
// The picker is a radiogroup: the eight palette swatches, the native
// <input type="color"> Custom entry (issue 163's uncontrolled contract —
// reset after every pick so re-picking fires again) and Default (clears to
// the stylesheet's blue). A pick reports the usual onChange patch; the
// shell applies the root variables. The live preview swatch mirrors what
// the CURRENT accent paints, on-accent ink included.
import { COLOR_PALETTE } from './workspaces'
import { DEFAULT_ACCENT } from './accent'

describe('SettingsDialog: Accent color section (#139, v2.1.0)', () => {
  const renderAccent = (accent: string = defaultSettings.accent) => {
    const onChange = vi.fn()
    const view = render(
      <SettingsDialog
        settings={{ ...defaultSettings, accent }}
        onChange={onChange}
        onClose={() => {}}
      />,
    )
    // v2.1.0 PO round (#166): the picker moved OFF the main settings page
    // onto its own screen — the entry button opens it (the view swap fully
    // replaces the page, Storestation/Core/Livebar-style). Testids unchanged.
    fireEvent.click(view.getByTestId('accent-open'))
    return { ...view, onChange }
  }

  // The dedicated screen's navigation contract (the reset-open pattern):
  // the entry button opens it, it REPLACES the settings page, Back returns.
  it('the entry button opens the dedicated screen; Back returns to main', () => {
    const { getByTestId, queryByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
      />,
    )
    expect(queryByTestId('accent-section')).toBeNull()

    fireEvent.click(getByTestId('accent-open'))

    expect(getByTestId('settings-back')).toBeTruthy()
    expect(getByTestId('accent-section')).toBeTruthy()
    // The accent screen REPLACES the settings page.
    expect(queryByTestId('toggle-notifications')).toBeNull()

    fireEvent.click(getByTestId('settings-back'))
    expect(queryByTestId('accent-section')).toBeNull()
    expect(getByTestId('toggle-notifications')).toBeTruthy()
  })

  it('renders the section as a radiogroup with the eight palette swatches', () => {
    const { getByTestId, getByRole } = renderAccent()
    expect(getByTestId('accent-section')).toBeTruthy()
    const group = getByRole('radiogroup', { name: 'Accent color' })
    for (const c of COLOR_PALETTE) {
      const swatch = getByTestId(`accent-${c.hex}`)
      expect(swatch).toBeTruthy()
      expect(swatch.getAttribute('aria-label')).toBe(`Accent ${c.name}`)
      expect(group.contains(swatch)).toBe(true)
    }
  })

  it('renders the Custom picker input and the Default swatch beside the palette', () => {
    const { getByTestId } = renderAccent()
    const custom = getByTestId('accent-custom') as HTMLInputElement
    expect(custom.getAttribute('type')).toBe('color')
    expect(custom.getAttribute('aria-label')).toBe('Accent Custom')
    expect(custom.defaultValue).toBe(DEFAULT_ACCENT) // the uncontrolled seed
    expect(getByTestId('accent-default').getAttribute('aria-label')).toBe('Accent Default')
  })

  it('the picked palette swatch mirrors settings.accent through aria-pressed', () => {
    const { getByTestId } = renderAccent(COLOR_PALETTE[5].hex) // red
    expect(getByTestId(`accent-${COLOR_PALETTE[5].hex}`).getAttribute('aria-pressed')).toBe('true')
    expect(getByTestId('accent-default').getAttribute('aria-pressed')).toBe('false')
    for (const c of COLOR_PALETTE.filter((x) => x.hex !== COLOR_PALETTE[5].hex)) {
      expect(getByTestId(`accent-${c.hex}`).getAttribute('aria-pressed')).toBe('false')
    }
  })

  it("a non-palette custom accent marks the Custom input picked and nothing else", () => {
    const { getByTestId } = renderAccent('#123456')
    const custom = getByTestId('accent-custom')
    expect(custom.className).toContain('is-picked')
    for (const c of COLOR_PALETTE) {
      expect(getByTestId(`accent-${c.hex}`).getAttribute('aria-pressed')).toBe('false')
    }
    expect(getByTestId('accent-default').getAttribute('aria-pressed')).toBe('false')
  })

  it('the default accent marks ONLY Default picked', () => {
    const { getByTestId } = renderAccent('default')
    expect(getByTestId('accent-default').getAttribute('aria-pressed')).toBe('true')
    const custom = getByTestId('accent-custom')
    expect(custom.className).not.toContain('is-picked')
    for (const c of COLOR_PALETTE) {
      expect(getByTestId(`accent-${c.hex}`).getAttribute('aria-pressed')).toBe('false')
    }
  })

  it('a palette pick reports onChange({ accent: hex })', () => {
    const { getByTestId, onChange } = renderAccent()
    fireEvent.click(getByTestId(`accent-${COLOR_PALETTE[1].hex}`))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({ accent: COLOR_PALETTE[1].hex })
  })

  it("the Default pick reports onChange({ accent: 'default' })", () => {
    const { getByTestId, onChange } = renderAccent('#123456')
    fireEvent.click(getByTestId('accent-default'))
    expect(onChange).toHaveBeenCalledWith({ accent: 'default' })
  })

  it('the Custom input reports the picked hex and RESETS to the seed (re-pick fires again)', () => {
    const { getByTestId, onChange } = renderAccent()
    const custom = getByTestId('accent-custom') as HTMLInputElement
    fireEvent.change(custom, { target: { value: '#336699' } })
    expect(onChange).toHaveBeenCalledWith({ accent: '#336699' })
    expect(custom.value).toBe(DEFAULT_ACCENT) // reset after every pick
  })

  it('the live preview paints the current accent with its on-accent ink', () => {
    const { getByTestId, rerender } = renderAccent()
    const preview = getByTestId('accent-preview') as HTMLElement
    // jsdom serializes the inline style into rgb(...) components.
    expect(preview.style.background).toBe('rgb(106, 160, 255)') // default → the stylesheet's blue
    expect(preview.style.color).toBe('rgb(11, 16, 32)') // onAccentFor(DEFAULT_ACCENT)

    rerender(
      <SettingsDialog
        settings={{ ...defaultSettings, accent: '#336699' }}
        onChange={() => {}}
        onClose={() => {}}
      />,
    )
    expect(preview.style.background).toBe('rgb(51, 102, 153)')
    // #336699 is dark → near-white ink (onAccentFor('#336699') === '#ffffff').
    expect(preview.style.color).toBe('rgb(255, 255, 255)')
  })
})

// --- v2.1.0 (#65): the "from herdr" import entry ------------------------------
//
// Beside "from cmux" under the Import dropdown, the SAME contract (reports
// upward instead of importing inline) and the SAME Windows gating (herdr's
// file layout is not observed there — the recorded cmux precedent). The
// item sits BETWEEN "from cmux" and "from umux Terminal".

describe('SettingsDialog: the "from herdr" import entry (#65, v2.1.0)', () => {
  it('the item reports upward instead of importing inline', () => {
    const onHerdrWizard = vi.fn()
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onImportWizard={() => {}}
        onHerdrWizard={onHerdrWizard}
      />,
    )
    fireEvent.click(getByTestId('import-toggle'))
    const item = getByTestId('import-herdr')
    expect(item.textContent).toBe('from herdr')
    fireEvent.click(item)
    expect(onHerdrWizard).toHaveBeenCalledTimes(1)
    // The dropdown closed itself; the wizard opens from the shell.
    expect(getByTestId('import-toggle').getAttribute('aria-expanded')).toBe('false')
  })

  it('sits between "from cmux" and the Terminal entry in the menu order', () => {
    const { getByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onImportWizard={() => {}}
        onHerdrWizard={() => {}}
        onTransferWizard={() => {}}
      />,
    )
    fireEvent.click(getByTestId('import-toggle'))
    const menu = getByTestId('import-cmux').closest('[role="menu"]') as HTMLElement
    const ids = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(
      (el) => el.getAttribute('data-testid'),
    )
    expect(ids).toEqual(['import-cmux', 'import-herdr', 'import-terminal'])
  })

  it('renders nothing herdr-shaped when no handler is wired (cmux-only builds unchanged)', () => {
    const { getByTestId, queryByTestId } = render(
      <SettingsDialog
        settings={defaultSettings}
        onChange={() => {}}
        onClose={() => {}}
        onImportWizard={() => {}}
      />,
    )
    fireEvent.click(getByTestId('import-toggle'))
    expect(queryByTestId('import-herdr')).toBeNull()
    expect(getByTestId('import-cmux')).toBeTruthy() // cmux untouched
  })

  it('on Windows the item stays hidden like cmux — the same one-line gate', () => {
    Object.defineProperty(window.navigator, 'platform', {
      value: 'Win32',
      configurable: true,
    })
    try {
      const { getByTestId, queryByTestId } = render(
        <SettingsDialog
          settings={defaultSettings}
          onChange={() => {}}
          onClose={() => {}}
          onImportWizard={() => {}}
          onHerdrWizard={() => {}}
          onTransferWizard={() => {}}
        />,
      )
      fireEvent.click(getByTestId('import-toggle'))
      expect(queryByTestId('import-herdr')).toBeNull()
      expect(queryByTestId('import-cmux')).toBeNull()
      expect(getByTestId('import-terminal')).toBeTruthy() // the row keeps its Terminal item
    } finally {
      delete (window.navigator as { platform?: string }).platform
    }
  })

  it('on Windows a cmux+herdr-only wiring hides the whole Import button', () => {
    Object.defineProperty(window.navigator, 'platform', {
      value: 'Win32',
      configurable: true,
    })
    try {
      const { queryByTestId } = render(
        <SettingsDialog
          settings={defaultSettings}
          onChange={() => {}}
          onClose={() => {}}
          onImportWizard={() => {}}
          onHerdrWizard={() => {}}
        />,
      )
      expect(queryByTestId('import-toggle')).toBeNull()
    } finally {
      delete (window.navigator as { platform?: string }).platform
    }
  })
})

// --- v2.2.0 (#176): the Shortcuts view — the shortcut editor ------------------
//
// The dedicated screen behind the main page's keyboard entry: one row per
// REGISTRY action grouped by the registry's group field, the EFFECTIVE
// chord per row, a Change button opening the capture ("Press the new
// shortcut… — Esc to cancel"), per-row Reset (dead at default) and Reset
// all. Behavior pinned here (the editor half of the PRD's completeness
// check; the palette half lives in CommandPaletteDialog.test.tsx):
//  - the view lists EVERY registry action, grouped, initially all defaults;
//  - a legal capture applies through applySettingByKey (the patch carries
//    the whole map) and the row shows the new chord once the parent applies;
//  - an illegal shape is refused naming the rule and the capture STAYS;
//  - a conflict is refused naming the other action, nothing applied;
//  - Escape cancels the capture only (the view's Escape is BACK, one level
//    per press — the capture is the innermost layer);
//  - Reset and Reset-all go through the same patch contract.
import { REGISTRY, DEFAULT_BINDINGS } from './actionRegistry'

describe('SettingsDialog: Shortcuts view (#176, v2.2.0)', () => {
  const renderShortcuts = (
    settings = defaultSettings,
  ) => {
    const onChange = vi.fn()
    const view = render(
      <SettingsDialog settings={settings} onChange={onChange} onClose={() => {}} />,
    )
    fireEvent.click(view.getByTestId('shortcuts-open'))
    return { ...view, onChange }
  }

  it('the entry button opens the dedicated screen; Back returns to main', () => {
    const { getByTestId, queryByTestId } = render(
      <SettingsDialog settings={defaultSettings} onChange={() => {}} onClose={() => {}} />,
    )
    expect(queryByTestId('shortcuts-section')).toBeNull()

    fireEvent.click(getByTestId('shortcuts-open'))

    expect(getByTestId('settings-back')).toBeTruthy()
    expect(getByTestId('shortcuts-section')).toBeTruthy()
    // The screen REPLACES the settings page (the accent/livebar pattern).
    expect(queryByTestId('toggle-notifications')).toBeNull()

    fireEvent.click(getByTestId('settings-back'))
    expect(queryByTestId('shortcuts-section')).toBeNull()
    expect(getByTestId('toggle-notifications')).toBeTruthy()
  })

  it('lists EVERY registry action grouped by the registry groups (completeness)', () => {
    const { getByTestId } = renderShortcuts()
    for (const entry of REGISTRY) {
      expect(getByTestId(`shortcut-row-${entry.id}`)).toBeTruthy()
    }
    const headers = Array.from(
      document.querySelectorAll('.shortcut-group__header'),
    ).map((el) => el.textContent)
    expect(headers).toEqual(['Workspace', 'Panels', 'Navigation', 'App'])
    // Rows appear grouped, in registry order within each group.
    const rowIds = Array.from(document.querySelectorAll('.shortcut-row')).map(
      (el) => el.getAttribute('data-testid'),
    )
    expect(rowIds).toEqual(REGISTRY.map((e) => `shortcut-row-${e.id}`))
  })

  it('initially shows every DEFAULT binding (the effective table with no overrides)', () => {
    const { getByTestId } = renderShortcuts()
    for (const [id, chord] of Object.entries(DEFAULT_BINDINGS)) {
      expect(getByTestId(`shortcut-chord-${id}`).textContent).toBe(chord)
    }
  })

  it('shows the SAVED overrides as the effective chords, Reset armed only for them', () => {
    const { getByTestId } = renderShortcuts({
      ...defaultSettings,
      shortcuts: { 'split-vertical': 'Ctrl+Shift+Q' },
    })
    expect(getByTestId('shortcut-chord-split-vertical').textContent).toBe('Ctrl+Shift+Q')
    expect(getByTestId('shortcut-chord-split-horizontal').textContent).toBe('Ctrl+Shift+H')
    expect(getByTestId('shortcut-reset-split-vertical').hasAttribute('disabled')).toBe(false)
    expect(getByTestId('shortcut-reset-split-horizontal').hasAttribute('disabled')).toBe(true)
  })

  it('Change opens the capture ("Press the new shortcut…"), replacing the chord chip', () => {
    const { getByTestId, queryByTestId } = renderShortcuts()
    fireEvent.click(getByTestId('shortcut-change-split-vertical'))
    const capture = getByTestId('shortcut-capture')
    expect(capture.getAttribute('placeholder')).toMatch(/Press the new shortcut/i)
    expect(capture.getAttribute('placeholder')).toMatch(/Esc to cancel/i)
    // The row is in capture mode: its chip and Change button are gone.
    expect(queryByTestId('shortcut-chord-split-vertical')).toBeNull()
    expect(queryByTestId('shortcut-change-split-vertical')).toBeNull()
    // Other rows keep theirs.
    expect(getByTestId('shortcut-chord-split-horizontal')).toBeTruthy()
  })

  it('a legal capture applies through applySettingByKey: patch carries the WHOLE map', () => {
    const current = { ...defaultSettings, shortcuts: { 'new-tab': 'Ctrl+Shift+R' } }
    const { getByTestId, onChange } = renderShortcuts(current)
    fireEvent.click(getByTestId('shortcut-change-split-vertical'))
    fireEvent.keyDown(getByTestId('shortcut-capture'), {
      key: 'q',
      ctrlKey: true,
      shiftKey: true,
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({
      shortcuts: { 'new-tab': 'Ctrl+Shift+R', 'split-vertical': 'Ctrl+Shift+Q' },
    })
  })

  it('after the parent applies, the row shows the NEW chord (the parent-recompute)', () => {
    const { getByTestId, rerender } = renderShortcuts()
    fireEvent.click(getByTestId('shortcut-change-split-vertical'))
    fireEvent.keyDown(getByTestId('shortcut-capture'), {
      key: 'q',
      ctrlKey: true,
      shiftKey: true,
    })
    rerender(
      <SettingsDialog
        settings={{ ...defaultSettings, shortcuts: { 'split-vertical': 'Ctrl+Shift+Q' } }}
        onChange={() => {}}
        onClose={() => {}}
      />,
    )
    expect(getByTestId('shortcut-chord-split-vertical').textContent).toBe('Ctrl+Shift+Q')
  })

  it('an illegal shape is REFUSED naming the rule, and the capture STAYS open', () => {
    const { getByTestId, queryByTestId, onChange } = renderShortcuts()
    fireEvent.click(getByTestId('shortcut-change-split-vertical'))
    // Plain Ctrl+S — the terminal's key.
    fireEvent.keyDown(getByTestId('shortcut-capture'), {
      key: 's',
      ctrlKey: true,
      shiftKey: false,
    })
    const error = getByTestId('shortcut-capture-error')
    expect(error.textContent).toContain('Not a bindable shortcut')
    expect(error.textContent).toContain('Ctrl+Shift+<letter>')
    expect(onChange).not.toHaveBeenCalled()
    // The capture is still open (the user picks a free chord, cancels or resets).
    expect(queryByTestId('shortcut-capture')).toBeTruthy()
  })

  it('a bare key is refused the same way', () => {
    const { getByTestId, onChange } = renderShortcuts()
    fireEvent.click(getByTestId('shortcut-change-new-workspace'))
    fireEvent.keyDown(getByTestId('shortcut-capture'), { key: 'k' })
    expect(onChange).not.toHaveBeenCalled()
    expect(getByTestId('shortcut-capture-error').textContent).toContain('Not a bindable shortcut')
  })

  it('a conflicting chord is REFUSED naming the other action and NOT applied', () => {
    const { getByTestId, onChange } = renderShortcuts()
    // Ctrl+Shift+N is new-workspace's default — taken.
    fireEvent.click(getByTestId('shortcut-change-split-vertical'))
    fireEvent.keyDown(getByTestId('shortcut-capture'), {
      key: 'n',
      ctrlKey: true,
      shiftKey: true,
    })
    const error = getByTestId('shortcut-capture-error')
    expect(error.textContent).toContain('already bound to new-workspace')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('a conflict against a SAVED override names that action too', () => {
    const { getByTestId, onChange } = renderShortcuts({
      ...defaultSettings,
      shortcuts: { 'close-panel': 'Ctrl+Shift+Q' },
    })
    fireEvent.click(getByTestId('shortcut-change-jump-to-unread'))
    fireEvent.keyDown(getByTestId('shortcut-capture'), {
      key: 'q',
      ctrlKey: true,
      shiftKey: true,
    })
    expect(getByTestId('shortcut-capture-error').textContent).toContain('already bound to close-panel')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('Escape during capture cancels ONLY the capture (the view stays)', () => {
    const { getByTestId, queryByTestId, onChange } = renderShortcuts()
    fireEvent.click(getByTestId('shortcut-change-split-vertical'))
    fireEvent.keyDown(getByTestId('shortcut-capture'), { key: 'Escape' })
    // One level per press: the capture ended, the shortcuts view and the
    // dialog itself are untouched.
    expect(getByTestId('shortcuts-section')).toBeTruthy()
    expect(onChange).not.toHaveBeenCalled()
    // The capture input is on its way out (popPresence hold) — either still
    // mounted with .is-closing or already unmounted, never interactable.
    const capture = queryByTestId('shortcut-capture')
    if (capture != null) expect(capture.className).toContain('is-closing')
  })

  it('a refused capture followed by a legal one recovers: error clears, patch applies', () => {
    const { getByTestId, onChange } = renderShortcuts()
    fireEvent.click(getByTestId('shortcut-change-split-vertical'))
    fireEvent.keyDown(getByTestId('shortcut-capture'), { key: 's', ctrlKey: true })
    expect(getByTestId('shortcut-capture-error')).toBeTruthy()
    fireEvent.keyDown(getByTestId('shortcut-capture'), {
      key: 'q',
      ctrlKey: true,
      shiftKey: true,
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({
      shortcuts: { 'split-vertical': 'Ctrl+Shift+Q' },
    })
  })

  it('Reset removes exactly that override through the same contract', () => {
    const current = {
      ...defaultSettings,
      shortcuts: { 'split-vertical': 'Ctrl+Shift+Q', 'new-tab': 'Ctrl+Shift+R' },
    }
    const { getByTestId, onChange } = renderShortcuts(current)
    fireEvent.click(getByTestId('shortcut-reset-split-vertical'))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({
      shortcuts: { 'new-tab': 'Ctrl+Shift+R' },
    })
  })

  it('Reset all clears the whole map in one patch', () => {
    const { getByTestId, onChange } = renderShortcuts({
      ...defaultSettings,
      shortcuts: { 'split-vertical': 'Ctrl+Shift+Q' },
    })
    expect(getByTestId('shortcut-reset-all').hasAttribute('disabled')).toBe(false)
    fireEvent.click(getByTestId('shortcut-reset-all'))
    expect(onChange).toHaveBeenCalledWith({ shortcuts: {} })
  })

  it('Reset all is dead when every action is on its default', () => {
    const { getByTestId, onChange } = renderShortcuts()
    expect(getByTestId('shortcut-reset-all').hasAttribute('disabled')).toBe(true)
    fireEvent.click(getByTestId('shortcut-reset-all'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('a rebinding survives a dialog close/reopen (the parent-held settings)', () => {
    const { getByTestId } = renderShortcuts({
      ...defaultSettings,
      shortcuts: { 'split-vertical': 'Ctrl+Shift+Q' },
    })
    // The unit-level persistence (the settings reload round-trip) is pinned
    // in settings.test.ts; here: a fresh dialog mounts reading the SAME map.
    expect(getByTestId('shortcut-chord-split-vertical').textContent).toBe('Ctrl+Shift+Q')
  })
})
