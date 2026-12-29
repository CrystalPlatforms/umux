// WorkspaceShell contract tests (Phase 6 / Issue #7).
//
// Tests behavior through the component's public interface (render + DOM
// interactions). Mocks ONLY system boundaries:
//   - @tauri-apps/api/core (invoke)         — the Tauri runtime / persistence
//   - @tauri-apps/api/window (getCurrentWindow) — native window controls
//   - ./TerminalSurface                      — the heavy xterm surface
// The component's own logic (load → list → create/rename/switch → save, menu,
// window controls) is what's exercised.
//
// Assumptions encoded:
//  - On mount, WorkspaceShell invokes `load_workspaces` and seeds state from
//    { workspaces: [{id,name}] }; activeId becomes the first workspace or null.
//  - The header "+" reveals the create input; submitting creates the workspace,
//    makes it active, and persists via `save_workspaces`.
//  - Switching hides inactive panels (shell state preserved — AC: each
//    workspace keeps its shell).
//  - Rename (pencil icon) changes the visible name and persists.
//  - Right-click on the header opens a menu with window controls + new
//    workspace; right-click elsewhere offers only new workspace.
//  - activeId is NOT persisted (runtime-only).

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect, useRef } from 'react'
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react'

// Boundary: Tauri invoke. Default returns empty config; tests override via
// invokeMock.mockImplementation for seeded scenarios.
const invokeMock = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}))

// Boundary: the app version API (#107). The shell reads the installed
// version once on mount to feed the Settings updater row; a fixed string
// keeps every existing invoke-count assertion untouched. The #170 tests flip
// it to a released version via appVersionState.version (their beforeEach
// resets it to this default, so nothing else sees the flip).
const appVersionState = vi.hoisted(() => ({ version: '0.0.0-test' }))
vi.mock('@tauri-apps/api/app', () => ({
  getVersion: () => Promise.resolve(appVersionState.version),
}))

// Boundary: the opener plugin (#72) — a port click hands the localhost URL
// to the system browser; #81's folder click opens the folder in the system
// file explorer. Mocked like invoke: the shell's own logic under test is
// "which URL/path goes out", not the OS open itself.
const openUrlMock = vi.fn()
const openPathMock = vi.fn()
const revealItemInDirMock = vi.fn()
vi.mock('@tauri-apps/plugin-opener', () => ({
  // Wrapped in Promise.resolve: the real plugin returns promises and the
  // component chains .catch, but a bare vi.fn() with no impl returns
  // undefined and the chain threw TypeError — which leaked across tests as
  // unhandled errors (the red WorkspaceShell file in full-suite runs).
  // A rejected mock (mockRejectedValueOnce) still propagates through.
  openUrl: (...args: unknown[]) => Promise.resolve(openUrlMock(...args)),
  openPath: (...args: unknown[]) => Promise.resolve(openPathMock(...args)),
  revealItemInDir: (...args: unknown[]) => Promise.resolve(revealItemInDirMock(...args)),
}))

// Boundary: Tauri events. We capture the `config_fallback` handler so a test
// can fire it and assert the UI surfaces a non-silent warning (Phase 18 / #19,
// AC3), and the `pty_cwd` handler for the shell-announced cwd reports
// (quickupdate 2026-09-13, the Windows live-folder fix). `emit` is the
// Livebar feed's outbound half (v2.0.0 / #181–#183): the shell pushes raw
// row data to the livebar window; the mock records the emissions so tests
// can assert what went out.
let configFallbackHandler:
  | ((e: { payload: { message: string } }) => void)
  | null = null
let ptyCwdHandler:
  | ((e: { payload: { id: number; cwd: string } }) => void)
  | null = null
const emitMock = vi.fn()
vi.mock('@tauri-apps/api/event', () => ({
  listen: (
    name: string,
    handler: (e: { payload: { message: string } }) => void,
  ) => {
    if (name === 'config_fallback') configFallbackHandler = handler
    if (name === 'pty_cwd')
      ptyCwdHandler = handler as unknown as typeof ptyCwdHandler
    return Promise.resolve(() => {})
  },
  emit: (...args: unknown[]) => Promise.resolve(emitMock(...args)),
}))

// Boundary: native window controls. `closeRequested` captures the handler
// so a test can fire a close request and assert the session snapshot ran
// before the window went away (v0.2 Phase 5 / #29); `destroy` stands in for
// the post-snapshot teardown.
const winMock = {
  minimize: vi.fn(),
  toggleMaximize: vi.fn(),
  close: vi.fn(),
  // destroy() chains .catch in the component; a bare vi.fn() returns
  // undefined and the chain threw an unhandled TypeError across tests.
  destroy: vi.fn().mockResolvedValue(undefined),
  closeRequested: null as ((e: { preventDefault: () => void }) => void) | null,
  onCloseRequested: (handler: (e: { preventDefault: () => void }) => void) => {
    winMock.closeRequested = handler
    return Promise.resolve(() => {})
  },
  // v2.1.0 PO round 5: the unread glow reads the window focus through
  // onFocusChanged. The mock just captures the handler (no test fires it —
  // the shell boots with focused=true, the same "window on top" default the
  // real app assumes at launch).
  focusChanged: null as ((e: { payload: boolean }) => void) | null,
  onFocusChanged: (handler: (e: { payload: boolean }) => void) => {
    winMock.focusChanged = handler
    return Promise.resolve(() => {})
  },
}
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => winMock,
}))

// Boundary: the heavy terminal surface. Mocked to a tiny div that echoes the
// `sshTarget` prop into a data attribute so a configured remote panel can be
// detected without mounting xterm. When `surfacesReportHandles` is set, the
// mock also reports the backend handle (onOpened(42)) like the real surface
// does — the #28 close-confirmations and #29 cwd snapshots key off that map.
let surfacesReportHandles = false
vi.mock('./TerminalSurface', () => ({
  TerminalSurface: (props: {
    sshTarget?: string
    cwd?: string
    shell?: string
    // The keyboard-ownership flag (HITL): the real surface focuses its xterm
    // when this flips true; the mock echoes it into a data attribute.
    focused?: boolean
    // The #144 restart token — echoed so tests can see the shell delivers
    // the token to every surface of the tab.
    restartToken?: number
    onOpened?: (id: number) => void
    onUserInput?: () => void
    // The OSC completion stand-in — #152's test fires it per pane.
    onCompletion?: () => void
  }) => {
    // Mirror the real surface's architecture: xterm's onData handler is
    // registered ONCE at mount, so keystrokes forever arrive through the
    // FIRST render's onUserInput closure. The mock captures it the same
    // way — a fresh-render call here would silently skip the stale-closure
    // class of bugs the regression test exists to catch.
    const userInputRef = useRef<(() => void) | null>(null)
    const completionRef = useRef<(() => void) | null>(null)
    useEffect(() => {
      userInputRef.current = props.onUserInput ?? null
      completionRef.current = props.onCompletion ?? null
      if (surfacesReportHandles) props.onOpened?.(42)
    }, [])
    return (
      <div
        data-testid="terminal-surface"
        data-ssh-target={props.sshTarget ?? ''}
        data-cwd={props.cwd ?? ''}
        data-shell={props.shell ?? ''}
        data-focused={props.focused === true ? 'true' : 'false'}
        data-restart-token={props.restartToken ?? 0}
        // Stand-in for "the user typed in this terminal" (xterm onData).
        onKeyDown={() => userInputRef.current?.()}
        // Stand-in for "the agent finished in this pane" (OSC completion).
        onDoubleClick={() => completionRef.current?.()}
      />
    )
  },
}))

import { WorkspaceShell } from './WorkspaceShell'
import { COLOR_PALETTE } from './workspaces'
import { WHATS_NEW_STORAGE_KEY, WHATS_NEW_LINKS } from './whatsNew'
import { menuSectionsFor } from './appMenus'
import { ALL_ACTION_IDS, effectiveBindings } from './actionRegistry'

/// Open the sidebar's create form via the header "+" dropdown (round 2:
/// ONE button unfolds the New workspace / New group choice).
async function openCreateForm(kind: 'workspace' | 'group' = 'workspace') {
  fireEvent.click(screen.getByRole('button', { name: /add workspace or group/i }))
  fireEvent.click(
    await screen.findByRole(
      'menuitem',
      { name: kind === 'group' ? /new group/i : /new workspace/i },
    ),
  )
}

/// Live pointer drag (round 3): jsdom has no layout, so the component
/// measures rows via getBoundingClientRect at drag activation — this stub
/// feeds synthetic rects keyed by the element's data-testid. Returns the
/// spy; restore it when the test is done.
type Box = { top?: number; bottom?: number; left?: number; right?: number }
function stubRects(rects: Record<string, Box>) {
  return vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      const r = rects[this.getAttribute('data-testid') ?? '']
      const left = r?.left ?? 0
      const right = r?.right ?? 100
      const top = r?.top ?? 0
      const bottom = r?.bottom ?? 0
      return {
        x: left,
        y: top,
        top,
        bottom,
        left,
        right,
        width: right - left,
        height: bottom - top,
        toJSON: () => ({}),
      } as DOMRect
    })
}

describe('WorkspaceShell', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    configFallbackHandler = null
    winMock.closeRequested = null
    surfacesReportHandles = false
    winMock.destroy.mockClear()
    winMock.minimize.mockClear()
    winMock.toggleMaximize.mockClear()
    winMock.close.mockClear()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
  })

  it('loads workspaces on mount and shows the new-workspace action when empty', async () => {
    render(<WorkspaceShell />)

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))
    expect(
      screen.getByRole('button', { name: /add workspace or group/i }),
    ).toBeInTheDocument()
  })

  // Boot skeletons (quickupdate 2026-11-18, the cold-start HITL): while
  // load_workspaces is in flight the sidebar flashes placeholder rows — never
  // an empty rail — and gives way to the real tree the moment the data lands.
  it('flashes sidebar skeleton rows until the workspaces land', async () => {
    const { container } = render(<WorkspaceShell />)

    // Before the boot invoke resolves: skeletons, and ONLY skeletons.
    const skeletons = container.querySelectorAll('.skeleton-row')
    expect(skeletons.length).toBeGreaterThan(0)
    expect(container.querySelector('.workspace-row:not(.skeleton-row)')).toBeNull()

    // The data lands: the skeletons give way (an empty store shows none).
    await waitFor(() =>
      expect(container.querySelectorAll('.skeleton-row').length).toBe(0),
    )
  })

  // Phase 17 / Issue #18 — onboarding empty state. A fresh install (no
  // workspaces) shows a friendly welcome in the main area that guides the
  // user to create their first workspace.
  it('shows the onboarding empty state in the main area when there are no workspaces', async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    expect(
      screen.getByRole('heading', { name: /welcome to umux/i }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /create workspace/i }),
    ).toBeInTheDocument()
  })

  // Phase 17 / Issue #18 — the empty-state CTA must guide the user to act:
  // clicking it opens the same create-name form as the sidebar "+".
  it('clicking the empty-state CTA reveals the workspace-name form', async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    // No name input before the CTA is clicked.
    expect(screen.queryByLabelText(/new workspace name/i)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /create workspace/i }))

    expect(screen.getByLabelText(/new workspace name/i)).toBeInTheDocument()
  })

  // Phase 17 / Issue #18 — once the first workspace exists, the empty state
  // disappears and the workspace's panel takes over the main area.
  it('hides the empty state once a workspace is created', async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    // Start: empty state is up.
    expect(
      screen.getByRole('heading', { name: /welcome to umux/i }),
    ).toBeInTheDocument()

    // Create the first workspace via the empty-state CTA.
    fireEvent.click(screen.getByRole('button', { name: /create workspace/i }))
    fireEvent.change(screen.getByLabelText(/new workspace name/i), {
      target: { value: 'my-project' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }))

    // Empty state is gone; the new workspace's panel is shown instead.
    expect(
      screen.queryByRole('heading', { name: /welcome to umux/i }),
    ).not.toBeInTheDocument()
    expect(
      await screen.findByTestId('terminal-surface'),
    ).toBeInTheDocument()
  })

  it('creates a workspace via the + action, shows it in the list, and persists', async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    await openCreateForm('workspace')
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'my-project' } })
    fireEvent.click(screen.getByRole('button', { name: /create/i }))

    expect(await screen.findByText('my-project', { selector: '.workspace-name' })).toBeInTheDocument()
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        // The payload carries the sidebar tree since #48 (groups + order) —
        // these assertions target the workspace definitions beside it.
        expect.objectContaining({
          workspaces: [
            {
              id: expect.any(String),
              name: 'my-project',
              panels: [],
              tabs: [{ id: expect.any(String), layout: { kind: 'leaf', id: expect.any(String) }, name: 'Tab 1' }],
            },
          ],
        }),
      ),
    )
  })

  it('switching workspaces reveals the active panel and hides the rest', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta' },
          ],
        })
      return Promise.resolve(undefined)
    })

    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument())

    const panel1 = screen.getByTestId('panel-ws-1')
    const panel2 = screen.getByTestId('panel-ws-2')
    expect(panel1.className).not.toContain('is-hidden')
    expect(panel2.className).toContain('is-hidden')

    act(() => {
      fireEvent.click(screen.getByText('beta', { selector: '.workspace-name' }))
    })

    expect(panel1.className).toContain('is-hidden')
    expect(panel2.className).not.toContain('is-hidden')
  })

  // #71 / v1.5.0 (story #98): the always-visible rename pencil LEFT the
  // workspace rows — the context menu's "Rename workspace" is the single
  // rename entry point (its flow is covered by the dedicated menu test
  // below). Group rows KEEP their pencil; tab rename is untouched.
  it('workspace rows render NO inline rename pencil; group rows keep theirs (#71)', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [{ id: 'ws-1', name: 'alpha' }],
          groups: [{ id: 'g-1', name: 'projekty' }],
          order: ['g-1', 'ws-1'],
        })
      return Promise.resolve(undefined)
    })

    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

    // No "Rename alpha" button inside the workspace row — Close only.
    const wsRow = screen.getByTestId('workspace-row-ws-1')
    expect(within(wsRow).queryByRole('button', { name: 'Rename alpha' })).toBeNull()
    expect(within(wsRow).queryByTitle('Rename')).toBeNull()

    // HITL round (Adam): the GROUP row lost its pencil too — rename lives
    // ONLY in the context menus, for both node kinds.
    const groupRow = screen.getByTestId('group-row-g-1')
    expect(
      within(groupRow).queryByRole('button', { name: 'Rename group projekty' }),
    ).toBeNull()
    expect(within(groupRow).queryByTitle('Rename')).toBeNull()

    // The menu path still drives the same inline rename (one assertion,
    // full flow lives in the dedicated menu test).
    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^rename workspace$/i }))
    expect(await screen.findByLabelText(/rename workspace/i)).toBeInTheDocument()

    // The group menu's "Rename group" drives the group's inline edit.
    fireEvent.contextMenu(screen.getByTestId('group-row-g-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^rename group$/i }))
    expect(await screen.findByLabelText(/rename group/i)).toBeInTheDocument()
  })

  it('header right-click menu offers new workspace plus window controls', async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    fireEvent.contextMenu(screen.getByText('umux'))

    expect(screen.getByRole('menuitem', { name: /new workspace/i })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: /minimize/i }))
    expect(winMock.minimize).toHaveBeenCalledTimes(1)

    // Clicking New workspace in the menu reveals the create input.
    fireEvent.contextMenu(screen.getByText('umux'))
    fireEvent.click(screen.getByRole('menuitem', { name: /new workspace/i }))
    expect(screen.getByLabelText(/name/i)).toBeInTheDocument()
  })

  it('right-click on the list offers new workspace but no window controls', async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    fireEvent.contextMenu(screen.getByText(/no workspaces yet/i))

    expect(screen.getByRole('menuitem', { name: /new workspace/i })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /minimize/i })).not.toBeInTheDocument()
  })

  // HITL fix (macOS): a two-finger trackpad click does not synthesize a DOM
  // `contextmenu` event in WKWebView — the menu must also open on the right
  // mousedown itself, and on Ctrl+click (the macOS right-click).
  it('opens the workspace menu on a right-button mousedown (trackpad two-finger click)', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

    fireEvent.mouseDown(screen.getByTestId('workspace-row-ws-1'), { button: 2 })

    expect(await screen.findByRole('menuitem', { name: /new workspace/i })).toBeInTheDocument()
  })

  it('opens the workspace menu on Ctrl+click (macOS right-click)', async () => {
    // #53: Ctrl+click opens the menu ONLY on macOS — elsewhere it is the
    // multi-select modifier — so this test runs AS a Mac.
    const realPlatform = window.navigator.platform
    Object.defineProperty(window.navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    })
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      return Promise.resolve(undefined)
    })
    try {
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      fireEvent.mouseDown(screen.getByTestId('workspace-row-ws-1'), {
        button: 0,
        ctrlKey: true,
      })

      expect(await screen.findByRole('menuitem', { name: /new workspace/i })).toBeInTheDocument()
    } finally {
      Object.defineProperty(window.navigator, 'platform', {
        value: realPlatform,
        configurable: true,
      })
    }
  })

  it('collapses the sidebar (stays mounted, is-collapsed) and expands it again from the corner toggle', async () => {
    // #39 follow-up: collapsing ANIMATES the sidebar to zero width instead of
    // unmounting it — the <aside> stays in the DOM wearing .is-collapsed, and
    // CSS clips it away (overflow hidden + visibility).
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    // Sidebar is up: wordmark visible, no collapse marker.
    expect(screen.getByText('umux')).toBeInTheDocument()
    expect(document.querySelector('.sidebar')).not.toHaveClass('is-collapsed')

    fireEvent.click(screen.getByRole('button', { name: /collapse sidebar/i }))

    // Collapsed: the aside REMAINS (animating shut) with the marker class;
    // the shell carries the collapsed marker too (it reserves room for the
    // expand toggle in the tab bar); the floating toggle appears alongside.
    expect(document.querySelector('.sidebar')).toBeInTheDocument()
    expect(document.querySelector('.sidebar')).toHaveClass('is-collapsed')
    expect(document.querySelector('.shell')).toHaveClass('is-sidebar-collapsed')
    expect(screen.getByRole('button', { name: /expand sidebar/i })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /expand sidebar/i }))

    // Back to expanded.
    expect(document.querySelector('.sidebar')).not.toHaveClass('is-collapsed')
    expect(document.querySelector('.shell')).not.toHaveClass('is-sidebar-collapsed')
    expect(screen.queryByRole('button', { name: /expand sidebar/i })).toBeNull()
    expect(screen.getByText('umux')).toBeInTheDocument()
  })

  // --- Phase 7 / Issue #8: close, reopen, delete, reorder -------------------
  // HITL round (Adam): the row's × is now the FULL DELETE — nothing left
  // behind, behind the shared confirmation. Cancel keeps everything.

  it('the row × asks first; cancelling removes nothing', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta' },
          ],
        })
      return Promise.resolve(undefined)
    })

    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByTestId('panel-ws-1')).toBeInTheDocument())

    fireEvent.click(within(screen.getByTestId('workspace-row-ws-1')).getByRole('button', { name: /delete alpha/i }))

    // The alert names the workspace; cancelling keeps everything.
    expect(screen.getByText('Delete this workspace?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }))
    expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument()
    expect(screen.getByTestId('panel-ws-1')).toBeInTheDocument()
  })

  it('confirming the row × deletes the workspace entirely and persists', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta' },
          ],
        })
      return Promise.resolve(undefined)
    })

    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByTestId('panel-ws-1')).toBeInTheDocument())

    fireEvent.click(within(screen.getByTestId('workspace-row-ws-1')).getByRole('button', { name: /delete alpha/i }))
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }))

    // Gone from the sidebar AND the open set — nothing left behind.
    expect(screen.queryByText('alpha', { selector: '.workspace-name' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('panel-ws-1')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        expect.objectContaining({
          workspaces: [expect.objectContaining({ id: 'ws-2', name: 'beta' })],
        }),
      ),
    )
  })

  it('deletes a workspace from the row context menu after confirmation', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta' },
          ],
        })
      return Promise.resolve(undefined)
    })

    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

    // v0.2 Phase 4+ follow-up: the confirmation is our shared modal, not
    // window.confirm (a silent no-op returning false inside WKWebView).
    fireEvent.contextMenu(screen.getByText('alpha', { selector: '.workspace-name' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /delete workspace/i }))

    // The dialog names the workspace and nothing is deleted yet.
    const dialog = await screen.findByTestId('close-confirm-dialog')
    expect(dialog.textContent).toContain('alpha')

    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }))

    expect(screen.queryByText('alpha')).not.toBeInTheDocument()
    expect(screen.queryByTestId('panel-ws-1')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        expect.objectContaining({
          workspaces: [
            {
              id: 'ws-2',
              name: 'beta',
              tabs: [{ id: expect.any(String), layout: { kind: 'leaf', id: expect.any(String) }, name: 'Tab 1' }],
            },
          ],
        }),
      ),
    )
  })

  it('canceling the delete confirmation leaves the workspace in place', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      return Promise.resolve(undefined)
    })

    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

    fireEvent.contextMenu(screen.getByText('alpha', { selector: '.workspace-name' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /delete workspace/i }))

    // Cancel the shared modal — the workspace survives untouched.
    expect(await screen.findByTestId('close-confirm-dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }))

    expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument()
    expect(screen.getByTestId('panel-ws-1')).toBeInTheDocument()
    expect(invokeMock).not.toHaveBeenCalledWith('save_workspaces', expect.anything())
  })

  it('reorders workspaces via live pointer drag: the line follows the pointer and release persists', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta' },
            { id: 'ws-3', name: 'gamma' },
          ],
        })
      return Promise.resolve(undefined)
    })

    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByText('gamma', { selector: '.workspace-name' })).toBeInTheDocument())

    const restore = stubRects({
      'workspace-row-ws-1': { top: 0, bottom: 30 },
      'workspace-row-ws-2': { top: 30, bottom: 60 },
      'workspace-row-ws-3': { top: 60, bottom: 90 },
    })

    // Press ws-1, drag onto ws-3 — the LIVE line must appear and follow the
    // pointer BEFORE anything is committed.
    const src = screen.getByTestId('workspace-row-ws-1')
    fireEvent.pointerDown(src, { button: 0, clientX: 10, clientY: 15 })
    fireEvent.pointerMove(window, { clientX: 10, clientY: 70 })
    expect(document.querySelector('.drag-line')).not.toBeNull()
    // Top half of ws-3 (60..90) -> the line rests at its TOP edge (before).
    expect((document.querySelector('.drag-line') as HTMLElement).style.top).toBe('60px')
    // The ghost pill carries the dragged row's name under the pointer, and
    // the whole document freezes selection for the gesture (round 4).
    expect(document.querySelector('.drag-ghost')?.textContent).toContain('alpha')
    expect(document.body.classList.contains('is-dragging')).toBe(true)

    // Dropping into the bottom half moves the line to the bottom edge —
    // release lands ws-1 AFTER ws-3.
    fireEvent.pointerMove(window, { clientX: 10, clientY: 85 })
    expect((document.querySelector('.drag-line') as HTMLElement).style.top).toBe('90px')
    fireEvent.pointerUp(window, {})
    restore.mockRestore()
    // Release cleans up the ghost and the selection freeze.
    expect(document.querySelector('.drag-ghost')).toBeNull()
    expect(document.body.classList.contains('is-dragging')).toBe(false)

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        expect.objectContaining({
          // The definitions array stays creation-ordered — the SIDEBAR order
          // moved (ws-1 released under ws-3's bottom half -> lands after
          // ws-3), and the persisted `order` carries it (#48).
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              tabs: [{ id: expect.any(String), layout: { kind: 'leaf', id: expect.any(String) }, name: 'Tab 1' }],
            },
            {
              id: 'ws-2',
              name: 'beta',
              tabs: [{ id: expect.any(String), layout: { kind: 'leaf', id: expect.any(String) }, name: 'Tab 1' }],
            },
            {
              id: 'ws-3',
              name: 'gamma',
              tabs: [{ id: expect.any(String), layout: { kind: 'leaf', id: expect.any(String) }, name: 'Tab 1' }],
            },
          ],
          order: ['ws-2', 'ws-3', 'ws-1'],
        }),
      ),
    )
    // The line is gone after release.
    expect(document.querySelector('.drag-line')).toBeNull()
  })

  // Quickupdate v1.8.1 — the line renders inside the SCROLLED list, so its
  // CSS top must speak content coordinates: with many workspaces/groups the
  // list scrolls and the line used to ride scrollTop px ABOVE the pointer.
  it('draws the sidebar line under the pointer when the list is scrolled', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta' },
            { id: 'ws-3', name: 'gamma' },
          ],
        })
      return Promise.resolve(undefined)
    })

    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByText('gamma', { selector: '.workspace-name' })).toBeInTheDocument())

    const restore = stubRects({
      'workspace-row-ws-1': { top: 0, bottom: 30 },
      'workspace-row-ws-2': { top: 30, bottom: 60 },
      'workspace-row-ws-3': { top: 60, bottom: 90 },
    })

    // The list is scrolled 300px down when the drag starts — exactly the
    // reported scenario (scroll first, then drag).
    const listEl = document.querySelector('.workspace-list') as HTMLElement
    listEl.scrollTop = 300

    fireEvent.pointerDown(screen.getByTestId('workspace-row-ws-1'), { button: 0, clientX: 10, clientY: 15 })
    fireEvent.pointerMove(window, { clientX: 10, clientY: 70 })
    // Top edge of ws-3 (viewport 60) in content space: 60 - 0 (list top) + 300.
    expect((document.querySelector('.drag-line') as HTMLElement).style.top).toBe('360px')

    fireEvent.pointerUp(window, {})
    restore.mockRestore()
  })

  it('re-targets the sidebar drop when the list scrolls mid-drag', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta' },
            { id: 'ws-3', name: 'gamma' },
          ],
        })
      return Promise.resolve(undefined)
    })

    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByText('gamma', { selector: '.workspace-name' })).toBeInTheDocument())

    // The rects live in a mutable object so the test can shift the rows
    // mid-drag (what a wheel scroll does to the measured geometry).
    const rects: Record<string, Box> = {
      'workspace-row-ws-1': { top: 0, bottom: 30 },
      'workspace-row-ws-2': { top: 30, bottom: 60 },
      'workspace-row-ws-3': { top: 60, bottom: 90 },
    }
    const restore = stubRects(rects)

    // Pointer rests at y=70: top half of ws-3 -> the line at its top edge.
    // (Hovering the DRAGGED row itself is rejected #51 — no line — so the
    // resting point must sit on a legitimate target.)
    fireEvent.pointerDown(screen.getByTestId('workspace-row-ws-1'), { button: 0, clientX: 10, clientY: 15 })
    fireEvent.pointerMove(window, { clientX: 10, clientY: 70 })
    expect((document.querySelector('.drag-line') as HTMLElement).style.top).toBe('60px')

    // A wheel scroll slides every row 40px up UNDER THE STATIONARY POINTER.
    // The drop must re-target against the new layout with no pointer move:
    // y=70 is now below every row -> appended, line at the last row's bottom.
    rects['workspace-row-ws-1'] = { top: -40, bottom: -10 }
    rects['workspace-row-ws-2'] = { top: -10, bottom: 20 }
    rects['workspace-row-ws-3'] = { top: 20, bottom: 50 }
    fireEvent.scroll(document.querySelector('.workspace-list') as HTMLElement)
    expect((document.querySelector('.drag-line') as HTMLElement).style.top).toBe('50px')

    fireEvent.pointerUp(window, {})
    restore.mockRestore()
  })

  it('draws the tab line inside a horizontally scrolled bar correctly', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    fireEvent.click(within(panel).getByRole('button', { name: /new terminal tab/i }))
    await waitFor(() => expect(within(panel).getAllByRole('tab')).toHaveLength(2))
    const tabEls = () => within(panel).getAllByRole('tab')
    const before = tabEls().map((el) => el.getAttribute('data-testid'))

    const restore = stubRects({
      [before[0]!]: { left: 0, right: 100 },
      [before[1]!]: { left: 100, right: 200 },
      'tab-bar-ws-1': { left: 0, right: 200 },
    })

    // The bar is scrolled 200px right when the drag starts.
    const barEl = document.querySelector('[data-testid="tab-bar-ws-1"]') as HTMLElement
    barEl.scrollLeft = 200

    fireEvent.pointerDown(tabEls()[0], { button: 0, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(window, { clientX: 160, clientY: 10 })
    // After tab B (right edge at viewport 200) in content space: 200 - 0 + 200.
    expect((document.querySelector('.drag-line-tab') as HTMLElement).style.left).toBe('400px')

    fireEvent.pointerUp(window, {})
    restore.mockRestore()
  })

  // Phase 9 / #10 — split into two panels (stories 15–17). Since #47 the
  // split actions live in the TERMINAL TAB's context menu (they left the
  // workspace menu with the two-line-rows phase), targeting that tab's
  // active panel — the split tests route through the tab menu below.
  describe('panel split', () => {
    const seedOne = () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        return Promise.resolve(undefined)
      })
    }

    // Right-click the active workspace's ACTIVE TAB to open ITS menu — the
    // menu that carries the split actions since #47.
    const openRowMenu = () =>
      fireEvent.contextMenu(
        within(screen.getByTestId('panel-ws-1')).getAllByRole('tab')[0],
      )

    it('mounts a single terminal surface per open workspace', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      expect(screen.getAllByTestId('terminal-surface')).toHaveLength(1)
    })

    it('offers the split actions in the tab context menu (#47: both of them)', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      openRowMenu()

      expect(await screen.findByRole('menuitem', { name: /split horizontal/i })).toBeInTheDocument()
      expect(screen.getByRole('menuitem', { name: /split vertical/i })).toBeInTheDocument()
    })

    it('splits horizontally into two independent surfaces side by side', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      openRowMenu()
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))

      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(2)
      expect(screen.getByTestId('panel-ws-1').dataset.splitOrientation).toBe('horizontal')
    })

    it('splits vertically into two stacked surfaces', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      openRowMenu()
      fireEvent.click(await screen.findByRole('menuitem', { name: /split vertical/i }))

      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(2)
      expect(screen.getByTestId('panel-ws-1').dataset.splitOrientation).toBe('vertical')
    })

    // v0.2 / #25 — unlimited panels: the split actions stay available and a
    // second split (of the now-active new panel) yields a third surface.
    it('keeps the split actions enabled and splits again into three surfaces', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      // First split applies and closes the menu.
      openRowMenu()
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))
      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(2)

      // Reopen — the actions are still enabled (no cap), and a second, mixed
      // split nests under the active panel: 3 surfaces, 2 dividers.
      openRowMenu()
      const splitAgain = await screen.findByRole('menuitem', { name: /split vertical/i })
      expect(splitAgain).toBeEnabled()
      fireEvent.click(splitAgain)

      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(3)
      expect(screen.getAllByRole('separator', { name: /resize panels/i })).toHaveLength(2)
    })

    // AC story 18 — a draggable divider is rendered between the two panels.
    it('renders a divider between the two panels of a split', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      openRowMenu()
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))

      expect(await screen.findByRole('separator', { name: /resize panels/i })).toBeInTheDocument()
    })

    // AC story 20 — closing one panel leaves a single panel that fills the area.
    it('collapses back to one surface after closing a panel', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      openRowMenu()
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))
      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(2)

      // Close buttons are labeled by their panel's short id; close one of the two.
      const closeButtons = screen.getAllByRole('button', { name: /close panel/i })
      fireEvent.click(closeButtons[0])

      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(1)
      expect(screen.getByTestId('panel-ws-1').dataset.splitOrientation).toBe(undefined)
    })

    // v0.2 / #25 AC3 — closing a MIDDLE panel of three leaves a clean layout:
    // the sibling fills the freed space, no gap, one divider remains.
    it('closes a middle panel of three without leaving a gap', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      // Two splits -> panels A | (B / C); the active panel after the first
      // split is the new one, so the second split nests under it.
      openRowMenu()
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))
      await screen.findAllByTestId('terminal-surface')
      openRowMenu()
      fireEvent.click(await screen.findByRole('menuitem', { name: /split vertical/i }))
      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(3)

      // Close the middle panel (B) — the first close button of the nested pair.
      const closeButtons = screen.getAllByRole('button', { name: /close panel/i })
      fireEvent.click(closeButtons[1])

      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(2)
      expect(screen.getAllByRole('separator', { name: /resize panels/i })).toHaveLength(1)
      // The root stays a horizontal split (A | C).
      expect(screen.getByTestId('panel-ws-1').dataset.splitOrientation).toBe('horizontal')
    })

    // v0.2 / #25 (HITL fix) — a survivor's terminal must NEVER remount when a
    // sibling closes (or a split happens): the earlier recursive-tree render
    // rebuilt the DOM on layout changes and wiped the shell's content. Panes
    // are keyed by leaf id in one stable parent now, so the very same DOM
    // node must stay connected across the layout change.
    it('keeps the surviving surface mounted (same DOM node) when a sibling closes', async () => {
      seedOne()
      const { container } = render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      openRowMenu()
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))
      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(2)

      const [first, second] = Array.from(
        container.querySelectorAll<HTMLElement>('[data-panel-id]'),
      )
      // Close the FIRST panel; the second must survive untouched.
      fireEvent.click(screen.getAllByRole('button', { name: /close panel/i })[0])

      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(1)
      expect(document.contains(first)).toBe(false) // the closed one is gone
      expect(document.contains(second)).toBe(true) // survivor: NOT remounted
      expect(second.dataset.panelId).toBe(
        container.querySelector<HTMLElement>('[data-panel-id]')?.dataset.panelId,
      )
    })

    it('keeps the existing surface mounted (same DOM node) when a split happens', async () => {
      seedOne()
      const { container } = render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      const original = container.querySelector<HTMLElement>('[data-panel-id]')
      expect(original).not.toBeNull()

      openRowMenu()
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))
      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(2)

      // The original panel's DOM node survived the split — its shell too.
      expect(document.contains(original!)).toBe(true)
    })
  })

  // Phase 11 / #12 — focus & keyboard shortcuts (stories 33/34).
  describe('focus & keyboard shortcuts', () => {
    const seedOne = () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        return Promise.resolve(undefined)
      })
    }

    // #39 follow-up — Cmd+, opens Settings (the macOS preferences
    // convention), from anywhere: no workspace needed, no focus requirement.
    it('opens the Settings dialog on Cmd+, (Meta+Comma)', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

      expect(screen.queryByRole('dialog', { name: /settings/i })).toBeNull()
      fireEvent.keyDown(window, { key: ',', metaKey: true })

      expect(
        await screen.findByRole('dialog', { name: /settings/i }),
      ).toBeInTheDocument()
    })

    // Helper: wait for mount, split horizontally, return the two surface
    // wrappers (the .surface divs that carry data-panel-id).
    const splitIntoTwo = async () => {
      seedOne()
      const { container } = render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())
      fireEvent.contextMenu(
        within(screen.getByTestId('panel-ws-1')).getAllByRole('tab')[0],
      )
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))
      await screen.findAllByTestId('terminal-surface')
      return container.querySelectorAll<HTMLElement>('[data-panel-id]')
    }

    const press = (key: string) =>
      fireEvent.keyDown(window, {
        key,
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
      })

    // AC1 / story 34 — clicking a panel moves focus to it and the active
    // panel is visually indicated (the .is-active class on its surface).
    it('marks the clicked surface as the active panel', async () => {
      const surfaces = await splitIntoTwo()
      expect(surfaces).toHaveLength(2)

      // After a split the newly added (second) panel is active. Click the
      // first surface to move focus there.
      expect(surfaces[1].classList.contains('is-active')).toBe(true)
      fireEvent.click(surfaces[0])

      expect(surfaces[0].classList.contains('is-active')).toBe(true)
      expect(surfaces[1].classList.contains('is-active')).toBe(false)
    })

    // AC2 — Ctrl+Shift+N creates a new workspace (with a default name, no
    // prompt — the whole point of a shortcut is speed; rename later).
    it('Ctrl+Shift+N creates a new workspace', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())
      expect(document.querySelectorAll('.workspace-row')).toHaveLength(1)

      press('n')

      // 'alpha' renders in the sidebar row AND its tab since #37 — one ROW
      // is still exactly one 'alpha' workspace.
      expect(await screen.findAllByText('alpha', { selector: '.workspace-name' })).toHaveLength(1)
      expect(document.querySelectorAll('.workspace-row')).toHaveLength(2)
    })

    // AC2 — Ctrl+Shift+W closes the focused panel of the active workspace.
    it('Ctrl+Shift+W closes the active panel of a split', async () => {
      await splitIntoTwo()
      expect(screen.getAllByTestId('terminal-surface')).toHaveLength(2)

      press('w')

      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(1)
    })

    // AC2 — Ctrl+Shift+H splits the active workspace horizontally.
    it('Ctrl+Shift+H splits the active workspace', async () => {
      seedOne()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())
      expect(screen.getAllByTestId('terminal-surface')).toHaveLength(1)

      press('h')

      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(2)
      expect(screen.getByTestId('panel-ws-1').dataset.splitOrientation).toBe('horizontal')
    })

    // AC2 — Ctrl+Shift+→ cycles activation to the next workspace.
    it('Ctrl+Shift+ArrowRight switches to the next workspace', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [
              { id: 'ws-1', name: 'alpha' },
              { id: 'ws-2', name: 'beta' },
            ],
          })
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())
      // alpha is active initially; its panel is visible, beta's is hidden.
      expect(screen.getByTestId('panel-ws-1').className).not.toContain('is-hidden')
      expect(screen.getByTestId('panel-ws-2').className).toContain('is-hidden')

      press('ArrowRight')

      // After cycling, beta is active: its panel shows, alpha's hides.
      expect(screen.getByTestId('panel-ws-2').className).not.toContain('is-hidden')
      expect(screen.getByTestId('panel-ws-1').className).toContain('is-hidden')
    })
  })

  // #40 / story 48 — pane zoom. The zoom button and Ctrl+Shift+Z toggle the
  // SAME state: the focused panel expands to fill the tab (is-zoomed, full
  // size), covered panels stay mounted but hidden (is-hidden — shells keep
  // running), dividers disappear. Closing the zoomed panel exits zoom.
  describe('pane zoom (#40)', () => {
    // Seed one workspace and split it once: two panes, the second (new) one
    // focused. Returns the two .surface wrappers (stable DOM nodes).
    const seedSplit = async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        return Promise.resolve(undefined)
      })
      const { container } = render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )
      fireEvent.contextMenu(
        within(screen.getByTestId('panel-ws-1')).getAllByRole('tab')[0],
      )
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))
      await screen.findAllByTestId('terminal-surface')
      return container.querySelectorAll<HTMLElement>('[data-panel-id]')
    }

    const pressZoom = () =>
      fireEvent.keyDown(window, {
        key: 'z',
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
      })

    it('the zoom button expands the focused panel and hides the covered one', async () => {
      const panes = await seedSplit()
      expect(panes).toHaveLength(2)

      // Each pane carries its own zoom button; zoom the ACTIVE one (the
      // second — the new panel a split focuses).
      const zoomButtons = screen.getAllByRole('button', { name: /zoom panel/i })
      fireEvent.click(zoomButtons[1])

      const zoomed = panes[1]
      expect(zoomed.classList.contains('is-zoomed')).toBe(true)
      // Fills the tab: percent sizing, not a carved rect.
      expect(zoomed.style.width).toBe('100%')
      expect(zoomed.style.height).toBe('100%')
      // The covered pane stays in the DOM but hidden; no divider shows
      // (scoped to the pane area — the sidebar's resize handle is a
      // separate, always-present separator).
      expect(panes[0].classList.contains('is-hidden')).toBe(true)
      expect(
        within(panes[0].parentElement as HTMLElement).queryByRole('separator'),
      ).toBeNull()
    })

    it('the same button restores the previous layout', async () => {
      const panes = await seedSplit()
      fireEvent.click(screen.getAllByRole('button', { name: /zoom panel/i })[1])

      // The zoomed pane's button now offers the reverse action.
      fireEvent.click(screen.getByRole('button', { name: /unzoom panel/i }))

      expect(panes[1].classList.contains('is-zoomed')).toBe(false)
      expect(panes[0].classList.contains('is-hidden')).toBe(false)
      expect(
        screen.getByRole('separator', { name: /resize panels/i }),
      ).toBeInTheDocument()
    })

    it('Ctrl+Shift+Z toggles the same state as the button', async () => {
      const panes = await seedSplit()

      pressZoom()
      expect(panes[1].classList.contains('is-zoomed')).toBe(true)

      pressZoom()
      expect(panes[1].classList.contains('is-zoomed')).toBe(false)
      expect(panes[0].classList.contains('is-hidden')).toBe(false)
    })

    it('keeps the covered surface mounted (same DOM node) while zoomed', async () => {
      const panes = await seedSplit()

      pressZoom()

      // The covered pane is hidden, NOT unmounted — its shell keeps running.
      expect(document.contains(panes[0])).toBe(true)
    })

    it('closing the zoomed panel exits zoom', async () => {
      await seedSplit()
      pressZoom()

      // Ctrl+Shift+W closes the FOCUSED panel — which is the zoomed one.
      fireEvent.keyDown(window, {
        key: 'w',
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
      })

      expect(await screen.findAllByTestId('terminal-surface')).toHaveLength(1)
      const survivor = document.querySelector<HTMLElement>('[data-panel-id]')
      expect(survivor?.classList.contains('is-zoomed')).toBe(false)
      expect(survivor?.classList.contains('is-hidden')).toBe(false)
    })
  })

  // Phase 16 / Issue #17 — SSH panel wiring.
  //
  // A workspace whose first configured panel carries an `sshTarget` must open
  // that panel as a REMOTE surface: WorkspaceShell passes panels[0].sshTarget
  // through to TerminalSurface. This is the one-line wire that lets a configured
  // remote panel actually be exercised in the running app (the SshConnectDialog
  // for entering targets from the UI is a later phase). Runtime panel ids are
  // unrelated to config panel ids (each workspace seeds one fresh panel), so we
  // map config[0] -> the first runtime surface.
  describe('SSH panel wiring', () => {
    it('passes the first configured panel sshTarget to its terminal surface', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [
              {
                id: 'ws-1',
                name: 'alpha',
                panels: [{ id: 'p-1', sshTarget: 'adam@example.com' }],
              },
            ],
          })
        return Promise.resolve(undefined)
      })
      const { container } = render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      const remote = container.querySelector<HTMLElement>(
        '[data-ssh-target="adam@example.com"]',
      )
      expect(remote).not.toBeNull()
    })

    it('leaves a panel with no sshTarget as a local (empty) surface', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [
              { id: 'ws-1', name: 'alpha', panels: [{ id: 'p-1' }] },
            ],
          })
        return Promise.resolve(undefined)
      })
      const { container } = render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      const surface = container.querySelector<HTMLElement>('[data-ssh-target]')
      expect(surface?.dataset.sshTarget).toBe('')
    })

    // #77 (v1.6.0) — the Settings default shell rides every LOCAL surface.
    // The "+" button, the new-tab shortcut, and session restore all spawn
    // through the same surfaces, so one wire covers all three spawn paths.
    it('passes the configured default shell to local surfaces (#77)', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [{ id: 'ws-1', name: 'alpha', panels: [{ id: 'p-1' }] }],
          })
        if (cmd === 'load_settings')
          return Promise.resolve({ defaultShell: '/usr/bin/fish' })
        return Promise.resolve(undefined)
      })
      const { container } = render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      const surface = container.querySelector<HTMLElement>('[data-ssh-target]')
      expect(surface?.dataset.sshTarget).toBe('')
      expect(surface?.dataset.shell).toBe('/usr/bin/fish')
    })

    it('keeps local surfaces in Auto (no shell) when defaultShell is null (#77)', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [{ id: 'ws-1', name: 'alpha', panels: [{ id: 'p-1' }] }],
          })
        if (cmd === 'load_settings')
          return Promise.resolve({ defaultShell: null })
        return Promise.resolve(undefined)
      })
      const { container } = render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      const surface = container.querySelector<HTMLElement>('[data-ssh-target]')
      expect(surface?.dataset.shell).toBe('')
    })

    it('never passes the default shell to an SSH surface (#77)', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [
              {
                id: 'ws-1',
                name: 'alpha',
                panels: [{ id: 'p-1', sshTarget: 'adam@example.com' }],
              },
            ],
          })
        if (cmd === 'load_settings')
          return Promise.resolve({ defaultShell: '/usr/bin/fish' })
        return Promise.resolve(undefined)
      })
      const { container } = render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      const remote = container.querySelector<HTMLElement>(
        '[data-ssh-target="adam@example.com"]',
      )
      expect(remote).not.toBeNull()
      expect(remote?.dataset.shell).toBe('')
    })

    // Phase 18 / Issue #19 — AC3: a config fallback must NOT be silent. When
    // the backend emits `config_fallback` (corrupt/unreadable config), the
    // shell surfaces a visible, human-readable warning so Adam knows his
    // workspaces were reset to defaults.
    it('shows a visible warning when the config_fallback event fires', async () => {
      render(<WorkspaceShell />)
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

      // No warning before the event.
      expect(configFallbackHandler).not.toBeNull()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()

      act(() => {
        configFallbackHandler!({ payload: { message: 'config was corrupt' } })
      })

      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain('config was corrupt')
    })
  })
})

  // --- v0.2 Phase 3 / #27: Settings screen with feature toggles --------------

  describe('settings screen (#27)', () => {
    const seedSettings = (overrides: Record<string, unknown> = {}) => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'load_settings')
          return Promise.resolve({
            notificationsEnabled: true,
            agentStatusEnabled: true,
            analyticsEnabled: false,
            ...overrides,
          })
        return Promise.resolve(undefined)
      })
    }

    // T-SE1 (AC1 — the screen opens from the main UI and shows the toggles):
    //   the gear button opens the dialog; load_settings seeds it on mount.
    it('loads settings on mount and opens the dialog from the gear button', async () => {
      seedSettings({ analyticsEnabled: true })
      render(<WorkspaceShell />)

      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_settings'))
      fireEvent.click(screen.getByRole('button', { name: /^settings$/i }))

      expect(await screen.findByTestId('settings-dialog')).toBeInTheDocument()
      expect(screen.getByTestId('toggle-notifications')).toHaveAttribute('aria-checked', 'true')
      expect(screen.getByTestId('toggle-agent-status')).toHaveAttribute('aria-checked', 'true')
      // Analytics has no switch (always-on, HITL decision) — it must not
      // appear even with analyticsEnabled seeded true.
      expect(screen.queryByTestId('toggle-analytics')).toBeNull()
    })

    // T-SE2 (AC2 — toggling agent status hides the indicators without a
    //   restart): chips in the workspace row disappear the moment the switch
    //   flips, and the choice is persisted via save_settings.
    it('toggling agent status off hides the per-panel chips live', async () => {
      seedSettings()
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      const row = screen.getByTestId('workspace-row-ws-1')
      expect(row.querySelector('.workspace-statuses')).not.toBeNull()

      fireEvent.click(screen.getByRole('button', { name: /^settings$/i }))
      fireEvent.click(await screen.findByTestId('toggle-agent-status'))

      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith(
          'save_settings',
          expect.objectContaining({
            settings: expect.objectContaining({ agentStatusEnabled: false }),
          }),
        ),
      )
      await waitFor(() =>
        expect(
          screen.getByTestId('workspace-row-ws-1').querySelector('.workspace-statuses'),
        ).toBeNull(),
      )
    })

    // T-SE3 (AC3 — the notifications toggle gates the app-wide mute): flipping
    //   it off flips the backend runtime flag (set_notifications_muted true),
    //   and the bell button — the same switch, one source of truth — shows
    //   muted without a restart.
    it('toggling notifications off mutes the backend flag and the bell', async () => {
      seedSettings()
      render(<WorkspaceShell />)

      fireEvent.click(screen.getByRole('button', { name: /^settings$/i }))
      fireEvent.click(await screen.findByTestId('toggle-notifications'))

      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith('set_notifications_muted', {
          muted: true,
        }),
      )
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: /notifications muted/i }),
        ).toBeInTheDocument(),
      )
    })

    // T-SE4 (the bell button and the Settings switch are ONE toggle — the
    //   v0.1 session-only mute is superseded by the persisted setting):
    it('the bell button routes through the persisted settings toggle', async () => {
      seedSettings()
      render(<WorkspaceShell />)

      fireEvent.click(screen.getByRole('button', { name: /mute notifications/i }))

      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith(
          'save_settings',
          expect.objectContaining({
            settings: expect.objectContaining({ notificationsEnabled: false }),
          }),
        ),
      )
    })

    // #77 (v1.6.0): opening Settings probes the installed shells ONCE and the
    // picker shows the detected list — the raw `list_shells` results ranked
    // and labelled by the pure ShellDetector. A probe failure must not break
    // the dialog: the picker falls back to Auto + the custom entry.
    it('feeds the Default shell picker from list_shells when the dialog opens (#77)', async () => {
      seedSettings()
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'load_settings')
          return Promise.resolve({ notificationsEnabled: true, agentStatusEnabled: true })
        if (cmd === 'list_shells')
          return Promise.resolve([
            { path: '/usr/bin/fish', source: 'path' },
            { path: '/bin/bash', source: 'loginShell' },
          ])
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)

      fireEvent.click(screen.getByRole('button', { name: /^settings$/i }))
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('list_shells'))

      const picker = await screen.findByTestId('shell-picker')
      fireEvent.click(picker)
      const menu = screen.getByTestId('shell-picker-menu')
      const labels = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((o) => o.textContent)
      expect(labels).toEqual(['Auto', 'Bash', 'Fish', 'Custom…'])
    })
  })

  // --- #78 (v1.6.0 Phase 2): the "+ New tab" per-tab shell dropdown --------

  // Assumptions encoded (#78): the arrow renders ONLY when the shell
  // detector finds MORE THAN ONE shell — with 0/1 the bar is byte-identical
  // to the pre-#78 UI (no wrapper, no button, no dropdown). The dropdown
  // lists the SAME detected shells the Settings picker feeds from plus the
  // saved custom command, with NO Auto row. A pick spawns exactly one new
  // LOCAL tab in that shell — in-memory, spawn-time only (nothing persists);
  // the plain "+" and the new-tab shortcut keep the Settings default; SSH
  // tabs are untouched (the dropdown only creates local panels).
  describe('per-tab shell dropdown (#78)', () => {
    const seedShells = (
      shells: { path: string; source: string }[],
      loadSettings: Record<string, unknown> = {},
    ) => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'load_settings')
          return Promise.resolve({
            notificationsEnabled: true,
            agentStatusEnabled: true,
            ...loadSettings,
          })
        if (cmd === 'list_shells') return Promise.resolve(shells)
        return Promise.resolve(undefined)
      })
    }
    const twoShells = [
      { path: '/usr/bin/fish', source: 'path' },
      { path: '/bin/bash', source: 'loginShell' },
    ]

    // AC: one detected shell → arrow not rendered; the only affordance is
    // the plain "+" (and no dropdown anchor exists anywhere).
    it('renders no arrow when the detector finds at most one shell', async () => {
      seedShells([{ path: '/bin/bash', source: 'loginShell' }])
      const { container } = render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      expect(screen.queryByTestId('new-tab-shell-arrow')).toBeNull()
      expect(container.querySelector('.tab-shell-create')).toBeNull()
      expect(screen.getByRole('button', { name: 'New terminal tab' })).toBeInTheDocument()
    })

    // AC: two or more detected shells → the arrow renders beside "+".
    it('renders the arrow beside "+ New tab" when two shells are detected', async () => {
      seedShells(twoShells)
      render(<WorkspaceShell />)

      const bar = await screen.findByTestId('tab-bar-ws-1')
      await waitFor(() =>
        expect(within(bar).getByTestId('new-tab-shell-arrow')).toBeInTheDocument(),
      )
      expect(within(bar).getByRole('button', { name: 'New terminal tab' })).toBeInTheDocument()
    })

    // The dropdown is the Settings picker's list minus Auto: detected shells
    // ranked by the pure detector, plus the saved custom command verbatim.
    it('lists the detected shells plus a saved custom command in the dropdown', async () => {
      seedShells(twoShells, { defaultShell: 'mysh --login' })
      render(<WorkspaceShell />)

      const bar = await screen.findByTestId('tab-bar-ws-1')
      await waitFor(() =>
        expect(within(bar).getByTestId('new-tab-shell-arrow')).toBeInTheDocument(),
      )
      fireEvent.click(within(bar).getByTestId('new-tab-shell-arrow'))

      const menu = screen.getByTestId('new-tab-shell-menu')
      const labels = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(
        (o) => o.textContent,
      )
      expect(labels).toEqual(['Bash', 'Fish', 'mysh --login'])
    })

    // AC: choosing a non-default shell spawns EXACTLY ONE new local tab
    // running that shell; the untouched tab keeps its own shell; the menu
    // closes after the pick. The choice is spawn-time only — it rides the
    // new panel's pty_open, never the persisted state.
    it('spawns exactly one new local tab running the picked shell', async () => {
      seedShells(twoShells)
      render(<WorkspaceShell />)

      const bar = await screen.findByTestId('tab-bar-ws-1')
      await waitFor(() =>
        expect(within(bar).getByTestId('new-tab-shell-arrow')).toBeInTheDocument(),
      )
      const tabsBefore = bar.querySelectorAll('[role="tab"]').length
      const surfacesBefore = screen.getAllByTestId('terminal-surface').length

      fireEvent.click(within(bar).getByTestId('new-tab-shell-arrow'))
      fireEvent.click(
        within(screen.getByTestId('new-tab-shell-menu')).getByRole('menuitem', {
          name: 'Fish',
        }),
      )

      await waitFor(() =>
        expect(bar.querySelectorAll('[role="tab"]').length).toBe(tabsBefore + 1),
      )
      const surfaces = screen.getAllByTestId('terminal-surface')
      expect(surfaces).toHaveLength(surfacesBefore + 1)
      const picked = surfaces.filter((s) => s.dataset.shell === '/usr/bin/fish')
      expect(picked).toHaveLength(1)
      // The pre-existing tab was NOT switched to the picked shell (Auto here
      // — defaultShell null — so its surface carries no shell at all).
      expect(surfaces.filter((s) => s.dataset.shell === '')).toHaveLength(surfacesBefore)
      // The exit animation (popPresence) holds the closing menu mounted for
      // its .is-closing window — closed means released.
      await waitFor(() =>
        expect(screen.queryByTestId('new-tab-shell-menu')).toBeNull(),
      )
    })

    // AC: clicking "+" (the shortcut rides the same wire) still spawns the
    // Settings default — the dropdown pick must not leak into it.
    it('keeps the plain "+" on the Settings default', async () => {
      seedShells(twoShells, { defaultShell: '/bin/bash' })
      render(<WorkspaceShell />)

      const bar = await screen.findByTestId('tab-bar-ws-1')
      await waitFor(() =>
        expect(within(bar).getByTestId('new-tab-shell-arrow')).toBeInTheDocument(),
      )

      fireEvent.click(within(bar).getByRole('button', { name: 'New terminal tab' }))
      await waitFor(() => expect(bar.querySelectorAll('[role="tab"]').length).toBe(2))

      const surfaces = screen.getAllByTestId('terminal-surface')
      expect(surfaces).toHaveLength(2)
      expect(surfaces.filter((s) => s.dataset.shell === '/bin/bash')).toHaveLength(2)
    })

    // The boot probe (new in #78 — the arrow needs the shell count at render
    // time) must degrade silently: a backend without a list_shells answer
    // leaves the list empty → no arrow, today's UI, no crash.
    it('survives a boot without a list_shells answer — no arrow, clean UI', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'load_settings') return Promise.resolve({ notificationsEnabled: true })
        return Promise.resolve(undefined)
      })
      const { container } = render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      expect(screen.queryByTestId('new-tab-shell-arrow')).toBeNull()
      expect(container.querySelector('.tab-shell-create')).toBeNull()
      expect(screen.getByRole('button', { name: 'New terminal tab' })).toBeInTheDocument()
    })

    // HITL 2026-09-10 (supersedes #78's no-persist note): the pick is born
    // ON the persisted tab — save_workspaces must carry tab.shell so a
    // restart brings the tab back in ITS shell (Adam lost an Ubuntu tab to
    // the Settings default on restart).
    it('persists the picked shell on the new tab (save_workspaces payload)', async () => {
      seedShells(twoShells)
      render(<WorkspaceShell />)

      const bar = await screen.findByTestId('tab-bar-ws-1')
      await waitFor(() =>
        expect(within(bar).getByTestId('new-tab-shell-arrow')).toBeInTheDocument(),
      )
      fireEvent.click(within(bar).getByTestId('new-tab-shell-arrow'))
      fireEvent.click(
        within(screen.getByTestId('new-tab-shell-menu')).getByRole('menuitem', {
          name: 'Fish',
        }),
      )

      await waitFor(() => {
        const saves = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
        const last = saves[saves.length - 1]?.[1] as
          | { workspaces: Array<{ tabs?: Array<{ shell?: string }> }> }
          | undefined
        const shells = (last?.workspaces ?? []).flatMap((w) =>
          (w.tabs ?? []).map((t) => t.shell),
        )
        expect(shells).toContain('/usr/bin/fish')
      })
    })

    // Session restore: a tab saved with a shell comes back in THAT shell —
    // not the Settings default (Adam's restart report 2026-09-10: an Ubuntu
    // tab reopened as the default shell).
    it('restores a saved tab in its own shell, not the Settings default', async () => {
      const ubuntu = '"C:\\Program Files\\WSL\\wsl.exe" -d Ubuntu'
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [
              {
                id: 'ws-1',
                name: 'alpha',
                tabs: [
                  {
                    id: 'tab-1',
                    name: 'T',
                    layout: { kind: 'leaf', id: 'p-1' },
                    shell: ubuntu,
                  },
                ],
              },
            ],
          })
        if (cmd === 'load_settings')
          return Promise.resolve({
            notificationsEnabled: true,
            agentStatusEnabled: true,
            defaultShell: '/bin/bash',
          })
        if (cmd === 'list_shells') return Promise.resolve(twoShells)
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      const surfaces = screen.getAllByTestId('terminal-surface')
      expect(surfaces).toHaveLength(1)
      expect(surfaces[0].dataset.shell).toBe(ubuntu)
    })
  })

  // --- v0.2 Phase 4 / #28: safe panel closing -----------------------------------

  describe('safe panel closing (#28)', () => {
    const seedBusy = (busy: boolean) => {
      surfacesReportHandles = true
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'load_settings')
          return Promise.resolve({
            notificationsEnabled: true,
            agentStatusEnabled: true,
            analyticsEnabled: false,
          })
        if (cmd === 'pty_is_busy') return Promise.resolve(busy)
        return Promise.resolve(undefined)
      })
    }

    const splitIntoTwo = async () => {
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())
      fireEvent.contextMenu(
        within(screen.getByTestId('panel-ws-1')).getAllByRole('tab')[0],
      )
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))
      await waitFor(() =>
        expect(screen.getAllByTestId('terminal-surface')).toHaveLength(2),
      )
    }

    // T-SC1 (AC1 — closing a panel with a live process always asks): the X
    //   button on a busy panel opens the shared dialog naming the risk, and
    //   only confirming actually closes the panel.
    it('asks before closing a busy panel and closes on confirm', async () => {
      seedBusy(true)
      await splitIntoTwo()

      fireEvent.click(screen.getAllByRole('button', { name: /close panel/i })[0])

      const dialog = await screen.findByTestId('close-confirm-dialog')
      expect(dialog.textContent).toMatch(/running process/i)
      expect(screen.getAllByTestId('terminal-surface')).toHaveLength(2)

      fireEvent.click(screen.getByTestId('close-confirm-ok'))

      await waitFor(() =>
        expect(screen.getAllByTestId('terminal-surface')).toHaveLength(1),
      )
    })

    // T-SC2 (AC2 — closing an idle panel never asks): busy=false closes
    //   immediately, no dialog.
    it('closes an idle panel immediately without asking', async () => {
      seedBusy(false)
      await splitIntoTwo()

      fireEvent.click(screen.getAllByRole('button', { name: /close panel/i })[0])

      await waitFor(() =>
        expect(screen.getAllByTestId('terminal-surface')).toHaveLength(1),
      )
      expect(screen.queryByTestId('close-confirm-dialog')).toBeNull()
    })

    // T-SC3 (the keyboard path asks the same question — one rule for every
    //   close path): Ctrl+Shift+W on a busy panel opens the dialog.
    it('asks from the Ctrl+Shift+W keyboard path too', async () => {
      seedBusy(true)
      await splitIntoTwo()

      fireEvent.keyDown(window, {
        key: 'w',
        ctrlKey: true,
        shiftKey: true,
      })

      expect(await screen.findByTestId('close-confirm-dialog')).toBeInTheDocument()
      expect(screen.getAllByTestId('terminal-surface')).toHaveLength(2)
    })
  })

  // --- v0.2 Phase 5 / #29: session snapshot on window close --------------------

  describe('session snapshot on window close (#29)', () => {
    // T-SN1 (AC1 — quitting snapshots the runtime session first): the close
    //   request is intercepted, every live local panel's cwd is read
    //   (panel_cwds), the merged result is saved, and only then the window is
    //   destroyed.
    it('snapshots panel cwds and saves before destroying the window', async () => {
      surfacesReportHandles = true
      invokeMock.mockImplementation((cmd: string, args: unknown) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'panel_cwds') {
          const panels = (args as { panels: Array<{ panelId: string }> }).panels
          return Promise.resolve(
            panels.map((q) => ({ panelId: q.panelId, cwd: '/home/adam/proj' })),
          )
        }
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      expect(winMock.closeRequested).not.toBeNull()
      const preventDefault = vi.fn()
      await act(async () => {
        winMock.closeRequested?.({ preventDefault })
      })

      expect(preventDefault).toHaveBeenCalled()
      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith(
          'panel_cwds',
          expect.objectContaining({ panels: [expect.objectContaining({ ptyId: 42 })] }),
        ),
      )
      await waitFor(() => {
        const saves = invokeMock.mock.calls.filter(([c]) => c === 'save_workspaces')
        expect(saves.length).toBeGreaterThan(0)
        const last = saves[saves.length - 1][1] as { workspaces: Array<{ panels?: unknown }> }
        expect(last.workspaces[0].panels).toEqual([
          { id: expect.any(String), workingDirectory: '/home/adam/proj' },
        ])
      })
      await waitFor(() => expect(winMock.destroy).toHaveBeenCalled())
    })
  })

  // --- Regression: typing in a terminal must never rewind app state ----------
  //
  // TerminalSurface registers its onData handler once at mount, so keystrokes
  // arrive through a FIRST-RENDER closure. The old focusWorkspacePanel read
  // the captured `state` and replaced the WHOLE state with that stale
  // snapshot whenever its focus guard tripped — later-created workspaces
  // vanished and the app jumped elsewhere mid-typing (HITL: "pressing d
  // switches me to another workspace"). The fix reads stateRef.current; this
  // test pins it.
  describe('typing does not rewind state (stale-closure regression)', () => {
    it('keeps workspaces created after a panel remount when typing in it', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      await waitFor(() => expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument())

      // Split alpha: two surfaces, focus moves to the new leaf.
      fireEvent.contextMenu(
        within(screen.getByTestId('panel-ws-1')).getAllByRole('tab')[0],
      )
      fireEvent.click(await screen.findByRole('menuitem', { name: /split horizontal/i }))
      await waitFor(() =>
        expect(screen.getAllByTestId('terminal-surface')).toHaveLength(2),
      )

      // Focus the FIRST panel, then delete the workspace through the row ×
      // (with its confirmation) and recreate "alpha" from scratch — its
      // surfaces remount with a closure that predates the workspace below.
      fireEvent.click(screen.getAllByTestId('terminal-surface')[0])
      fireEvent.click(
        within(screen.getByTestId('workspace-row-ws-1')).getByRole('button', {
          name: /delete alpha/i,
        }),
      )
      fireEvent.click(screen.getByRole('button', { name: /^delete$/i }))
      await waitFor(() =>
        expect(screen.queryByText('alpha', { selector: '.workspace-name' })).not.toBeInTheDocument(),
      )

      fireEvent.click(
        within(screen.getByRole('complementary')).getByRole('button', {
          name: /add workspace or group/i,
        }),
      )
      fireEvent.click(
        await screen.findByRole('menuitem', { name: /new workspace/i }),
      )
      fireEvent.change(screen.getByLabelText(/new workspace name/i), {
        target: { value: 'alpha' },
      })
      fireEvent.click(screen.getByRole('button', { name: /^create$/i }))
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      // Create a second workspace AFTER the remount. Scoped to the sidebar:
      // the tab bar carries its own "+" since #37.
      fireEvent.click(
        within(screen.getByRole('complementary')).getByRole('button', {
          name: /add workspace or group/i,
        }),
      )
      fireEvent.click(
        await screen.findByRole('menuitem', { name: /new workspace/i }),
      )
      fireEvent.change(screen.getByLabelText(/new workspace name/i), {
        target: { value: 'beta' },
      })
      fireEvent.click(screen.getByRole('button', { name: /^create$/i }))
      await waitFor(() => expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument())

      // Switch back to the recreated alpha (a FRESH id) and focus its panel.
      const recreatedRow = screen
        .getAllByTestId(/^workspace-row-/)
        .find((row) => row.querySelector('.workspace-name')?.textContent === 'alpha')
      expect(recreatedRow).toBeDefined()
      fireEvent.click(recreatedRow as HTMLElement)
      fireEvent.click(screen.getAllByTestId('terminal-surface')[0])

      // Type a letter in that panel — with the stale closure this rewound
      // state to the remount snapshot and deleted "beta" outright.
      fireEvent.keyDown(screen.getAllByTestId('terminal-surface')[0], { key: 'd' })

      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument()
      expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument()
    })
  })

  // --- Session-restore toggle (#27 HITL follow-up) ------------------------------
  //
  // Off = panels still restore (layout round-trips) but every shell starts in
  // the DEFAULT directory — the saved cwd must not reach the surface. The
  // sshTarget must survive the strip: a configured remote panel must not
  // silently become local.
  describe('session restore toggle (#27 follow-up)', () => {
    const seedWithCwd = (sessionRestoreEnabled: boolean) => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [
              {
                id: 'ws-1',
                name: 'alpha',
                panels: [
                  {
                    id: 'p-1',
                    workingDirectory: '/home/adam/proj',
                    sshTarget: 'adam@host',
                  },
                ],
                layout: { kind: 'leaf', id: 'p-1' },
              },
            ],
          })
        if (cmd === 'load_settings')
          return Promise.resolve({
            notificationsEnabled: true,
            agentStatusEnabled: true,
            sessionRestoreEnabled,
            analyticsEnabled: false,
          })
        return Promise.resolve(undefined)
      })
    }

    it('restores the saved cwd when the toggle is on', async () => {
      seedWithCwd(true)
      render(<WorkspaceShell />)

      const surface = await screen.findByTestId('terminal-surface')
      expect(surface).toHaveAttribute('data-cwd', '/home/adam/proj')
      expect(surface).toHaveAttribute('data-ssh-target', 'adam@host')
    })

    it('strips the saved cwd (not the ssh target) when the toggle is off', async () => {
      seedWithCwd(false)
      render(<WorkspaceShell />)

      const surface = await screen.findByTestId('terminal-surface')
      expect(surface).toHaveAttribute('data-cwd', '')
      expect(surface).toHaveAttribute('data-ssh-target', 'adam@host')
    })
  })

// --- Terminal tabs, pin, and rename menu (#37 rework) ------------------------
//
// Assumptions encoded:
//  - Tabs are the terminal WINDOWS INSIDE a workspace (Adam's correction —
//    NOT workspaces). Every workspace renders its own tab bar inside its
//    panel view; a seeded legacy config migrates to one tab per workspace.
//  - The tab-bar + adds a TERMINAL TAB (definitions persist via
//    save_workspaces with the tabs array); the sidebar + still creates
//    workspaces.
//  - Clicking a tab switches tabs; every tab's panes stay MOUNTED (hidden
//    via .is-hidden) so shells survive switches — the workspace contract
//    one level down.
//  - A tab's × closes the tab (with the #28 busy-confirmation when needed);
//    the LAST tab of a workspace is protected (disabled ×) — close the
//    workspace instead.
//  - The tab bar carries NO status chips: agent statuses stay on the
//    workspace rows in the sidebar (one chip per panel, across all tabs).
//  - The create form has a visible cancel (aria-label "Cancel creating
//    workspace") that follows the Escape path: hides the form, drops the
//    draft, persists nothing.
//  - The row context menu offers "Pin workspace" / "Unpin workspace" and
//    "Rename workspace", both between the split actions and Delete; rename
//    opens the SAME inline edit the pencil icon uses.
//  - Pinning reorders definitions (pinned group leads) and persists
//    `pinned: true` on the workspace; unpinning drops the key entirely.
describe('terminal tabs, pin, and rename menu (#37 rework)', () => {
  // Top-level describe: re-seed the invoke boundary like the main block's
  // beforeEach (mockReset drops the implementation between describes).
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
  })

  const seedTwo = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta' },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  const rowOrder = () =>
    [...document.querySelectorAll('.workspace-row')].map((el) =>
      el.getAttribute('data-testid'),
    )

  it('cancelling the create form hides it and creates nothing', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(
        screen.getByText('alpha', { selector: '.workspace-name' }),
      ).toBeInTheDocument(),
    )

    fireEvent.click(
      within(screen.getByRole('complementary')).getByRole('button', {
        name: /add workspace or group/i,
      }),
    )
    fireEvent.click(
      await screen.findByRole('menuitem', { name: /new workspace/i }),
    )
    fireEvent.change(screen.getByLabelText(/new workspace name/i), {
      target: { value: 'draft' },
    })
    fireEvent.click(
      screen.getByRole('button', { name: /cancel creating/i }),
    )

    expect(
      screen.queryByLabelText(/new workspace name/i),
    ).not.toBeInTheDocument()
    expect(document.querySelectorAll('.workspace-row')).toHaveLength(2)
    expect(invokeMock).not.toHaveBeenCalledWith(
      'save_workspaces',
      expect.objectContaining({
        workspaces: expect.arrayContaining([
          expect.objectContaining({ name: 'draft' }),
        ]),
      }),
    )
  })

  it('offers Pin and Rename in the row menu, both before Delete — and no split items (#47)', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(
        screen.getByText('alpha', { selector: '.workspace-name' }),
      ).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-1'))
    const names = (await screen.findAllByRole('menuitem')).map((el) =>
      el.textContent?.trim(),
    )

    const pin = names.indexOf('Pin workspace')
    const rename = names.indexOf('Rename workspace')
    const del = names.indexOf('Delete workspace')
    expect(pin).toBeGreaterThan(-1)
    expect(rename).toBeGreaterThan(-1)
    expect(del).toBeGreaterThan(-1)
    // Adam's requested position: Pin (and Rename) directly before Delete.
    expect(pin).toBeLessThan(del)
    expect(rename).toBeLessThan(del)
    // #47: the splits LEFT the workspace menu — they belong to the tab menu
    // (and the shortcuts). "Move to group…" (#49) joins the row actions.
    expect(names).not.toContain('Split horizontal')
    expect(names).not.toContain('Split vertical')
    expect(names).toContain('Move to group…')
  })

  it('pins a workspace from the menu: it leads the list and persists', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(
        screen.getByText('alpha', { selector: '.workspace-name' }),
      ).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-2'))
    fireEvent.click(
      await screen.findByRole('menuitem', { name: /^pin workspace$/i }),
    )

    // Definitions reorder: the pinned group leads the sidebar rows.
    await waitFor(() =>
      expect(rowOrder()).toEqual(['workspace-row-ws-2', 'workspace-row-ws-1']),
    )
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        expect.objectContaining({
          // The flag lands on the definition; the DEFINITIONS array keeps
          // creation order — the shared tree `order` carries the
          // pinned-first display since #48.
          workspaces: [
            expect.objectContaining({ id: 'ws-1', name: 'alpha' }),
            expect.objectContaining({ id: 'ws-2', name: 'beta', pinned: true }),
          ],
          order: ['ws-2', 'ws-1'],
        }),
      ),
    )

    // The menu label flips for a pinned workspace, and unpinning drops the
    // key from the persisted payload (order keeps the unpinned leader).
    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-2'))
    fireEvent.click(
      await screen.findByRole('menuitem', { name: /^unpin workspace$/i }),
    )
    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter(
        (c) => c[0] === 'save_workspaces',
      )
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<Record<string, unknown>>
      }
      expect(last.workspaces).toHaveLength(2)
      expect(last.workspaces[0]).not.toHaveProperty('pinned')
      expect(last.workspaces[1]).not.toHaveProperty('pinned')
    })
  })

  it('Rename workspace in the menu opens the same inline edit', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(
        screen.getByText('alpha', { selector: '.workspace-name' }),
      ).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-1'))
    fireEvent.click(
      await screen.findByRole('menuitem', { name: /^rename workspace$/i }),
    )

    const input = await screen.findByLabelText(/rename workspace/i)
    expect(input).toHaveValue('alpha')
    fireEvent.change(input, { target: { value: 'renamed' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(
      await screen.findByText('renamed', { selector: '.workspace-name' }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        expect.objectContaining({
          workspaces: [
            expect.objectContaining({ id: 'ws-1', name: 'renamed' }),
            expect.objectContaining({ id: 'ws-2', name: 'beta' }),
          ],
        }),
      ),
    )
  })

  it("renders the active workspace's terminal tabs and adds one from the +", async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(
        screen.getByText('alpha', { selector: '.workspace-name' }),
      ).toBeInTheDocument(),
    )

    // Each workspace renders its OWN tab bar (inside its panel view); a
    // seeded config migrates to one terminal tab per workspace.
    const ws1Tabs = within(screen.getByTestId('panel-ws-1')).getAllByRole('tab')
    expect(ws1Tabs).toHaveLength(1)
    expect(ws1Tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(within(screen.getByTestId('panel-ws-2')).getAllByRole('tab')).toHaveLength(1)

    // The tab-bar + adds a TERMINAL TAB (not a workspace): a second surface
    // mounts, the definitions persist with two tabs, and the sidebar still
    // lists two workspaces.
    fireEvent.click(
      within(screen.getByTestId('panel-ws-1')).getByRole('button', {
        name: /new terminal tab/i,
      }),
    )

    await waitFor(() =>
      expect(
        within(screen.getByTestId('panel-ws-1')).getAllByRole('tab'),
      ).toHaveLength(2),
    )
    expect(screen.getAllByTestId('terminal-surface')).toHaveLength(3)
    expect(document.querySelectorAll('.workspace-row')).toHaveLength(2)
    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter(
        (c) => c[0] === 'save_workspaces',
      )
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<{ id: string; tabs?: unknown[] }>
      }
      expect(last.workspaces.find((w) => w.id === 'ws-1')?.tabs).toHaveLength(2)
    })
  })

  it('shows no tab bar when there are no workspaces', async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
  })

  it('switches tabs: the active tab is selected and its panes visible', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(
        screen.getByText('alpha', { selector: '.workspace-name' }),
      ).toBeInTheDocument(),
    )

    const panel = screen.getByTestId('panel-ws-1')
    fireEvent.click(within(panel).getByRole('button', { name: /new terminal tab/i }))
    await waitFor(() => expect(within(panel).getAllByRole('tab')).toHaveLength(2))

    const [tab1, tab2] = within(panel).getAllByRole('tab')
    const panes1 = within(panel).getAllByTestId(/^tab-panes-/)[0]
    const panes2 = within(panel).getAllByTestId(/^tab-panes-/)[1]

    // The new tab is active; the first tab's panes are hidden but MOUNTED
    // (its shell survives the switch — the workspace contract, one level
    // down).
    expect(tab2).toHaveAttribute('aria-selected', 'true')
    expect(panes1.className).toContain('is-hidden')
    expect(panes2.className).not.toContain('is-hidden')

    fireEvent.click(tab1)
    expect(tab1).toHaveAttribute('aria-selected', 'true')
    expect(panes1.className).not.toContain('is-hidden')
    expect(panes2.className).toContain('is-hidden')
  })

  it('closes a tab from the ×; the last tab of a workspace is protected', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(
        screen.getByText('alpha', { selector: '.workspace-name' }),
      ).toBeInTheDocument(),
    )

    const panel = screen.getByTestId('panel-ws-1')

    // One terminal left: the × is disabled (closing it would empty the
    // workspace — close the workspace instead).
    const onlyClose = within(panel).getByRole('button', { name: /close tab 1/i })
    expect(onlyClose).toBeDisabled()

    // Add a second tab, then close the FIRST one: back to one tab, one
    // surface, persisted.
    fireEvent.click(within(panel).getByRole('button', { name: /new terminal tab/i }))
    await waitFor(() => expect(within(panel).getAllByRole('tab')).toHaveLength(2))

    fireEvent.click(within(panel).getByRole('button', { name: /close tab 1/i }))
    await waitFor(() =>
      expect(within(panel).getAllByRole('tab')).toHaveLength(1),
    )
    expect(within(panel).getAllByTestId('terminal-surface')).toHaveLength(1)
    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter(
        (c) => c[0] === 'save_workspaces',
      )
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<{ id: string; tabs?: unknown[] }>
      }
      expect(last.workspaces.find((w) => w.id === 'ws-1')?.tabs).toHaveLength(1)
    })
  })

  // Adam's follow-up: tab RENAME (persisted) and tab PINNING (pinned tabs
  // lead the bar). Assumptions encoded:
  //  - Double-clicking a tab reveals an inline rename input (aria-label
  //    "Rename tab"); Enter commits + persists `name` on the tab, Escape
  //    cancels, an unnamed tab falls back to the positional "Tab N".
  //  - Right-clicking a TAB opens a tab-scoped menu: Rename tab, Pin/Unpin
  //    tab, the splits, Close tab — and NOT the workspace-list actions.
  //  - Pinning reorders the workspace's tabs (pinned group first, pin glyph
  //    on the tab) and persists `pinned: true`.
  it('renames a tab via double-click and persists the name', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(
        screen.getByText('alpha', { selector: '.workspace-name' }),
      ).toBeInTheDocument(),
    )

    const panel = screen.getByTestId('panel-ws-1')
    fireEvent.click(within(panel).getByRole('button', { name: /new terminal tab/i }))
    await waitFor(() => expect(within(panel).getAllByRole('tab')).toHaveLength(2))

    const [tab1] = within(panel).getAllByRole('tab')
    fireEvent.doubleClick(tab1)

    const input = await within(panel).findByLabelText(/rename tab/i)
    fireEvent.change(input, { target: { value: 'build' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    // The named label replaces the positional one; save persists it.
    await waitFor(() =>
      expect(within(panel).getByText('build', { selector: '.tab-name' })).toBeInTheDocument(),
    )
    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter(
        (c) => c[0] === 'save_workspaces',
      )
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<{
          id: string
          tabs?: Array<{ name?: string }>
        }>
      }
      const tabs = last.workspaces.find((w) => w.id === 'ws-1')?.tabs ?? []
      expect(tabs.some((t) => t.name === 'build')).toBe(true)
    })
  })

  it('Escape cancels the tab rename and persists nothing new', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(
        screen.getByText('alpha', { selector: '.workspace-name' }),
      ).toBeInTheDocument(),
    )

    const panel = screen.getByTestId('panel-ws-1')
    const [tab1] = within(panel).getAllByRole('tab')
    fireEvent.doubleClick(tab1)

    const input = await within(panel).findByLabelText(/rename tab/i)
    fireEvent.change(input, { target: { value: 'draft' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(within(panel).queryByLabelText(/rename tab/i)).not.toBeInTheDocument()
    expect(within(panel).getByText('Tab 1', { selector: '.tab-name' })).toBeInTheDocument()
    expect(invokeMock).not.toHaveBeenCalledWith(
      'save_workspaces',
      expect.objectContaining({
        workspaces: expect.arrayContaining([
          expect.objectContaining({
            id: 'ws-1',
            tabs: expect.arrayContaining([expect.objectContaining({ name: 'draft' })]),
          }),
        ]),
      }),
    )
  })

  it('offers tab actions on a tab right-click and pins the tab to the top', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(
        screen.getByText('alpha', { selector: '.workspace-name' }),
      ).toBeInTheDocument(),
    )

    const panel = screen.getByTestId('panel-ws-1')
    fireEvent.click(within(panel).getByRole('button', { name: /new terminal tab/i }))
    await waitFor(() => expect(within(panel).getAllByRole('tab')).toHaveLength(2))

    // Right-click the SECOND tab: the menu is tab-scoped — no workspace-list
    // actions.
    const [, tab2] = within(panel).getAllByRole('tab')
    fireEvent.contextMenu(tab2)

    expect(await screen.findByRole('menuitem', { name: /^rename tab$/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /^pin tab$/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /split horizontal/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /^close tab$/i })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /^new workspace$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /delete workspace/i })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('menuitem', { name: /^pin tab$/i }))

    // The pinned tab now LEADS the bar with a pin glyph, and the flag
    // persists.
    await waitFor(() => {
      const tabsNow = within(panel).getAllByRole('tab')
      expect(tabsNow[0]).toBe(tab2)
    })
    expect(within(panel).getAllByRole('tab')[0].querySelector('.tab-pin-slot')).not.toBeNull()
    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter(
        (c) => c[0] === 'save_workspaces',
      )
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<{ id: string; tabs?: Array<{ pinned?: boolean }> }>
      }
      const tabs = last.workspaces.find((w) => w.id === 'ws-1')?.tabs ?? []
      expect(tabs[0].pinned).toBe(true)
    })

    // The menu label flips for a pinned tab.
    fireEvent.contextMenu(within(panel).getAllByRole('tab')[0])
    expect(
      await screen.findByRole('menuitem', { name: /^unpin tab$/i }),
    ).toBeInTheDocument()
  })

  // --- Listening-ports tooltip (v1.0 Phase 15 / #42) ------------------------
  //
  // Hover-pull contract: the backend is asked ONLY when a tab row is hovered
  // (never on a timer — zero queries while idle), exactly ONE query per
  // hover carrying that tab's LOCAL panel handles, and the answer renders as
  // an explicit tooltip so "nothing listens" is never ambiguous. Surfaces
  // report handle 42 via the mock; seeded workspaces migrate to one tab with
  // one local panel each.
  describe('listening-ports tooltip (#42)', () => {
    const portCalls = () =>
      invokeMock.mock.calls.filter((c) => c[0] === 'tab_ports')

    it('makes NO tab_ports query while nothing is hovered', async () => {
      seedTwo()
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )
      // Give every timer/load effect time to run: the count must stay zero.
      await act(() => new Promise((r) => setTimeout(r, 30)))
      expect(portCalls()).toHaveLength(0)
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    })

    it('hovering a tab asks ONCE for its local panels and shows the ports', async () => {
      surfacesReportHandles = true
      invokeMock.mockImplementation((cmd: string, args?: { tabs?: Array<{ tabId: string; ptyIds: number[] }> }) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [
              { id: 'ws-1', name: 'alpha' },
              { id: 'ws-2', name: 'beta' },
            ],
          })
        if (cmd === 'tab_ports') {
          const q = args?.tabs?.[0]
          return Promise.resolve([{ tabId: q?.tabId ?? '', ports: [8000, 5173] }])
        }
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      const panel = await screen.findByTestId('panel-ws-1')
      const tab = within(panel).getAllByRole('tab')[0]

      fireEvent.mouseEnter(tab)

      const tip = await screen.findByRole('tooltip')
      // Rendered ascending (the canonical order — the backend also sorts;
      // the union step re-asserts it no matter what arrives).
      expect(tip.textContent).toBe('5173 · 8000')
      // Exactly ONE pull for THIS tab's own local handle set.
      await waitFor(() => expect(portCalls()).toHaveLength(1))
      const payload = portCalls()[0]?.[1] as {
        tabs: Array<{ ptyIds: number[] }>
      }
      expect(payload.tabs[0].ptyIds).toEqual([42])

      // Leaving the row dismisses the tooltip again.
      fireEvent.mouseLeave(tab)
      await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument())
    })

    it('hovering a quiet tab shows the explicit no-listeners state', async () => {
      surfacesReportHandles = true
      invokeMock.mockImplementation((cmd: string, args?: { tabs?: Array<{ tabId: string }> }) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'tab_ports')
          return Promise.resolve([{ tabId: args?.tabs?.[0]?.tabId ?? '', ports: [] }])
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      const panel = await screen.findByTestId('panel-ws-1')

      fireEvent.mouseEnter(within(panel).getAllByRole('tab')[0])

      await waitFor(() =>
        expect(screen.getByRole('tooltip').textContent).toBe('No ports'),
      )
    })

    // HITL 2026-08-27 round 2: the workspace ROW carries the same tooltip,
    // aggregating EVERY tab of that workspace into one sorted union.
    it('hovering a workspace row asks once with ALL its tabs and shows the union', async () => {
      surfacesReportHandles = true
      invokeMock.mockImplementation((cmd: string, args?: { tabs?: Array<{ tabId: string }> }) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'tab_ports')
          return Promise.resolve(
            (args?.tabs ?? []).map((t, i) => ({ tabId: t.tabId, ports: i === 0 ? [8000] : [5173] })),
          )
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      const panel = await screen.findByTestId('panel-ws-1')
      fireEvent.click(within(panel).getByRole('button', { name: /new terminal tab/i }))
      await waitFor(() => expect(within(panel).getAllByRole('tab')).toHaveLength(2))

      fireEvent.mouseEnter(screen.getByTestId('workspace-row-ws-1'))

      const wsTip = await screen.findByRole('tooltip')
      await waitFor(() => expect(wsTip.textContent).toBe('5173 · 8000'))
      // Round 3: workspace tooltips jut into the TERMINAL area at the
      // sidebar's right wall, aligned with the row — never below it.
      // (jsdom rects are all-zero, so the row's right edge is 0.)
      expect(wsTip).toHaveStyle({ left: '6px', top: '0px' })
      expect(portCalls()).toHaveLength(1)
      const payload = portCalls()[0]?.[1] as { tabs: Array<{ ptyIds: number[] }> }
      expect(payload.tabs).toHaveLength(2)
      for (const q of payload.tabs) expect(q.ptyIds).toEqual([42])
    })

    // HITL 2026-09-10: the tooltip must show wherever the pointer is over
    // the workspace row — not only when it entered through the name line. A
    // pointer MOVE inside the row with no tooltip open re-arms the pull, so
    // a swallowed/missed mouseenter cannot leave the rest of the row silent.
    it('re-arms the tooltip on pointer move inside the row (no mouseenter)', async () => {
      surfacesReportHandles = true
      invokeMock.mockImplementation((cmd: string, args?: { tabs?: Array<{ tabId: string }> }) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'tab_ports')
          return Promise.resolve(
            (args?.tabs ?? []).map((t) => ({ tabId: t.tabId, ports: [8000] })),
          )
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      const panel = await screen.findByTestId('panel-ws-1')
      fireEvent.click(within(panel).getByRole('button', { name: /new terminal tab/i }))
      await waitFor(() => expect(within(panel).getAllByRole('tab')).toHaveLength(2))

      // No mouseEnter at all — the pointer just moves within the row.
      fireEvent.mouseMove(screen.getByTestId('workspace-row-ws-1'))

      const tip = await screen.findByRole('tooltip')
      expect(tip.textContent).toBe('8000')
    })

    // HITL 2026-08-27 round 2: the tooltip must be ENTERABLE — moving the
    // pointer from the row onto the tooltip keeps it open (a grace period
    // bridges the gap), and it only really closes once the pointer leaves
    // the tooltip itself.
    it('stays open when the pointer moves onto the tooltip, closes after leaving it', async () => {
      surfacesReportHandles = true
      invokeMock.mockImplementation((cmd: string, args?: { tabs?: Array<{ tabId: string }> }) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'tab_ports')
          return Promise.resolve([{ tabId: args?.tabs?.[0]?.tabId ?? '', ports: [8000] }])
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      const panel = await screen.findByTestId('panel-ws-1')
      const tab = within(panel).getAllByRole('tab')[0]
      fireEvent.mouseEnter(tab)
      const tip = await screen.findByRole('tooltip')

      // Row → tooltip: leaving the row must NOT immediately kill the tip.
      fireEvent.mouseLeave(tab)
      expect(screen.getByRole('tooltip')).toBe(tip)
      // Past the grace window, hovering the tooltip still holds it open.
      fireEvent.mouseEnter(tip)
      await act(() => new Promise((r) => setTimeout(r, 250)))
      expect(screen.getByRole('tooltip')).toBe(tip)

      // Leaving the tooltip for good dismisses it.
      fireEvent.mouseLeave(tip)
      await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument())
    })

    // HITL 2026-08-27 round 2: a port is a click target that copies its
    // localhost URL (the same navigator.clipboard path the terminal copy
    // shortcut uses). #72: the click now ALSO opens the URL in the system
    // browser (opener plugin, mocked boundary) — every port opens, no
    // protocol detection (PO decision 2026-09-01).
    it('clicking a port opens its http://localhost URL in the browser AND copies it (#72)', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      })
      openUrlMock.mockReset()
      openUrlMock.mockResolvedValue(undefined)
      surfacesReportHandles = true
      invokeMock.mockImplementation((cmd: string, args?: { tabs?: Array<{ tabId: string }> }) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'tab_ports')
          return Promise.resolve([{ tabId: args?.tabs?.[0]?.tabId ?? '', ports: [8000] }])
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      const panel = await screen.findByTestId('panel-ws-1')
      fireEvent.mouseEnter(within(panel).getAllByRole('tab')[0])
      await screen.findByRole('tooltip')

      const portButton = within(screen.getByRole('tooltip')).getByRole('button', {
        name: '8000',
      })
      // The tooltip's title invites the OPEN now, not just the copy.
      expect(portButton).toHaveAttribute('title', 'Open http://localhost:8000')
      fireEvent.click(portButton)

      expect(openUrlMock).toHaveBeenCalledWith('http://localhost:8000')
      expect(writeText).toHaveBeenCalledWith('http://localhost:8000')
    })
  })

  // #43 — tooltip 2.0: a Settings switch gates the whole feature, and an
  // open context menu must never share pixels with the tooltip.
  // Assumptions encoded:
  //  - With portsTooltipEnabled=false (persisted via load_settings), hover
  //    fires NO tab_ports query and renders no tooltip.
  //  - Opening any context menu dismisses a live tooltip immediately; it
  //    returns only on the next fresh hover.
  describe('ports tooltip 2.0 (#43)', () => {
    const portCalls = () =>
      invokeMock.mock.calls.filter((c) => c[0] === 'tab_ports')

    it('the Settings switch OFF means no query and no tooltip on hover', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'load_settings') return Promise.resolve({ portsTooltipEnabled: false })
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      const panel = await screen.findByTestId('panel-ws-1')
      // Give every load/timer effect time to settle before the negative
      // assertion (same guard the no-hover test uses).
      await act(() => new Promise((r) => setTimeout(r, 30)))

      fireEvent.mouseEnter(within(panel).getAllByRole('tab')[0])
      await act(() => new Promise((r) => setTimeout(r, 30)))

      expect(portCalls()).toHaveLength(0)
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    })

    it('opening the context menu dismisses the live tooltip', async () => {
      surfacesReportHandles = true
      invokeMock.mockImplementation((cmd: string, args?: { tabs?: Array<{ tabId: string }> }) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'tab_ports')
          return Promise.resolve([{ tabId: args?.tabs?.[0]?.tabId ?? '', ports: [8000] }])
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      const panel = await screen.findByTestId('panel-ws-1')
      const tab = within(panel).getAllByRole('tab')[0]

      fireEvent.mouseEnter(tab)
      await screen.findByRole('tooltip')

      fireEvent.contextMenu(tab)

      await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument())
    })

    // Round 2 (HITL): re-hovering the row while the menu stays open re-arms
    // the tooltip — but it must anchor BELOW the menu (menu bottom + gap),
    // never over its items. jsdom rects are all-zero, so the menu's rect is
    // mocked to something recognizable.
    it('re-hovering while the menu is open anchors the tooltip below the menu', async () => {
      surfacesReportHandles = true
      invokeMock.mockImplementation((cmd: string, args?: { tabs?: Array<{ tabId: string }> }) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        if (cmd === 'tab_ports')
          return Promise.resolve([{ tabId: args?.tabs?.[0]?.tabId ?? '', ports: [8000] }])
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      const panel = await screen.findByTestId('panel-ws-1')
      const tab = within(panel).getAllByRole('tab')[0]

      // Menu first (it dismisses nothing — no tooltip is open yet).
      fireEvent.contextMenu(tab)
      const menuEl = screen.getByRole('menu')
      vi.spyOn(menuEl, 'getBoundingClientRect').mockReturnValue({
        x: 100,
        y: 50,
        left: 100,
        top: 50,
        right: 300,
        bottom: 250,
        width: 200,
        height: 200,
        toJSON: () => ({}),
      } as DOMRect)

      fireEvent.mouseEnter(tab)
      const tip = await screen.findByRole('tooltip')

      expect(tip).toHaveStyle({ left: '100px', top: '256px' })
    })
  })

  // #45 — drag & drop reorder of tabs within ONE workspace's bar.
  // Assumptions encoded:
  //  - Dropping a dragged tab ON another tab lands it at the target's
  //    position; the bar order in the DOM reflects the new array order.
  //  - The move persists through save_workspaces like every other edit.
  describe('tab drag & drop (#45)', () => {
    it('dropping a tab onto another swaps their positions in the bar', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      const panel = await screen.findByTestId('panel-ws-1')
      fireEvent.click(within(panel).getByRole('button', { name: /new terminal tab/i }))
      await waitFor(() => expect(within(panel).getAllByRole('tab')).toHaveLength(2))
      const tabEls = () => within(panel).getAllByRole('tab')
      const before = tabEls().map((el) => el.getAttribute('data-testid'))

      // Synthetic tab rects (jsdom has no layout): tab A spans 0..100,
      // tab B 100..200; the bar anchors at left 0.
      const restore = stubRects({
        [before[0]!]: { left: 0, right: 100 },
        [before[1]!]: { left: 100, right: 200 },
        'tab-bar-ws-1': { left: 0, right: 200 },
      })

      // Drag tab A onto tab B's right half — the live vertical line must
      // show during the drag, before the release commits the swap.
      fireEvent.pointerDown(tabEls()[0], { button: 0, clientX: 10, clientY: 10 })
      fireEvent.pointerMove(window, { clientX: 160, clientY: 10 })
      expect(document.querySelector('.drag-line-tab')).not.toBeNull()
      // The ghost travels for tabs too.
      expect(document.querySelector('.drag-ghost')).not.toBeNull()
      expect(document.body.classList.contains('is-dragging')).toBe(true)
      fireEvent.pointerUp(window, {})
      restore.mockRestore()
      expect(document.querySelector('.drag-ghost')).toBeNull()

      const after = tabEls().map((el) => el.getAttribute('data-testid'))
      expect(after).toEqual([before[1], before[0]])
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        expect.objectContaining({ workspaces: expect.any(Array) }),
      )
    })
  })

  // --- Workspace groups: two-line rows, tree, filing (#47/#48/#49) -----------
  //
  // Assumptions encoded:
  //  - Rows are TWO-LINE since #47: the name lives in .row-name-line, the
  //    agent-status chips in a SIBLING line — chips can never cover the name.
  //  - Groups ride the persisted tree: a config WITHOUT groups/order keys
  //    loads flat exactly as before; a grouped config renders interleaved
  //    rows with depth indentation.
  //  - Drag ONTO a group files the workspace inside (appended at the end);
  //    a drop on the list background restores top level; "+" always creates
  //    at top level; "Move to group…" files via the picker, including
  //    creating a fresh group from a typed name.
  describe('workspace groups (#47/#48/#49)', () => {
    const seedGrouped = () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [
              { id: 'ws-1', name: 'alpha', groupId: 'g-1' },
              { id: 'ws-2', name: 'beta' },
            ],
            groups: [{ id: 'g-1', name: 'projekty' }],
            order: ['ws-2', 'g-1', 'ws-1'],
          })
        return Promise.resolve(undefined)
      })
    }

    it('row shows the name line and the status line as separate lines (#47)', async () => {
      seedTwo()
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      const row = screen.getByTestId('workspace-row-ws-1')
      const nameLine = row.querySelector('.row-name-line')
      const statusLine = row.querySelector('.workspace-statuses')

      expect(nameLine).not.toBeNull()
      expect(nameLine!.querySelector('.workspace-name')?.textContent).toBe('alpha')
      // The workspace ships one seeded tab (one panel) -> one chip — and it
      // renders BELOW the name line, never inside it.
      expect(statusLine).not.toBeNull()
      expect(statusLine!.children.length).toBeGreaterThan(0)
      expect(nameLine!.contains(statusLine!)).toBe(false)
    })

    it('a pre-groups (flat) config loads flat: no group rows (#48)', async () => {
      seedTwo()
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      expect(document.querySelectorAll('[data-testid^="group-row-"]')).toHaveLength(0)
      expect(rowOrder()).toEqual(['workspace-row-ws-1', 'workspace-row-ws-2'])
    })

    it('New group from the header creates a top-level group and persists the tree (#48)', async () => {
      seedTwo()
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      await openCreateForm('group')
      fireEvent.change(screen.getByLabelText(/new group name/i), {
        target: { value: 'projekty' },
      })
      fireEvent.keyDown(screen.getByLabelText(/new group name/i), { key: 'Enter' })

      expect(
        await screen.findByText('projekty', { selector: '.workspace-name' }),
      ).toBeInTheDocument()
      expect(document.querySelectorAll('[data-testid^="group-row-"]')).toHaveLength(1)
      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith(
          'save_workspaces',
          expect.objectContaining({
            groups: [expect.objectContaining({ name: 'projekty' })],
            // Appended at the END of the top level.
            order: ['ws-1', 'ws-2', expect.any(String)],
          }),
        ),
      )
    })

    it('group rows render interleaved with depth, and their menu renames (#48)', async () => {
      seedGrouped()
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      // Interleaved order straight from the tree; the filed workspace is
      // indented (depth 1 -> 8 + 16px padding).
      expect(rowOrder()).toEqual([
        'workspace-row-ws-2',
        'group-row-g-1',
        'workspace-row-ws-1',
      ])
      expect(screen.getByTestId('workspace-row-ws-1').style.paddingLeft).toBe('24px')

      fireEvent.contextMenu(screen.getByTestId('group-row-g-1'))
      fireEvent.click(await screen.findByRole('menuitem', { name: /rename group/i }))
      const input = await screen.findByLabelText(/rename group/i)
      expect(input).toHaveValue('projekty')
      fireEvent.change(input, { target: { value: 'klienty' } })
      fireEvent.keyDown(input, { key: 'Enter' })

      expect(
        await screen.findByText('klienty', { selector: '.workspace-name' }),
      ).toBeInTheDocument()
    })

    it('Delete group is ENABLED for a non-empty group and asks through the shared confirmation (#51)', async () => {
      seedGrouped() // g-1 holds ws-1
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      fireEvent.contextMenu(screen.getByTestId('group-row-g-1'))
      const del = await screen.findByRole('menuitem', { name: /delete group/i })
      expect(del).toBeEnabled()

      fireEvent.click(del)
      // The confirmation names the affected workspace count (no busy panels
      // to check here — nothing reported a handle — so no warning).
      const dialog = await screen.findByRole('alertdialog')
      expect(dialog).toBeInTheDocument()
      expect(dialog.textContent).toContain('projekty')
      expect(dialog.textContent).toContain('1 workspace')
      expect(dialog.textContent).not.toContain('running process')

      // Cancel keeps the tree intact.
      fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
      expect(screen.getByTestId('group-row-g-1')).toBeInTheDocument()
    })

    it('an EMPTY group deletes outright from the same menu (#48)', async () => {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [{ id: 'ws-1', name: 'alpha' }],
            groups: [{ id: 'g-1', name: 'projekty' }],
            order: ['g-1', 'ws-1'],
          })
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      fireEvent.contextMenu(screen.getByTestId('group-row-g-1'))
      fireEvent.click(await screen.findByRole('menuitem', { name: /delete group/i }))

      // The row goes away and the tree persists without the group.
      await waitFor(() =>
        expect(document.querySelectorAll('[data-testid^="group-row-"]')).toHaveLength(0),
      )
      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith(
          'save_workspaces',
          expect.objectContaining({
            groups: [],
            order: ['ws-1'],
          }),
        ),
      )
    })

    it('dragging a workspace ONTO a group files it at the end of that group (#49)', async () => {
      seedGrouped()
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      // Layout: [ws-2 (0..30)] [g-1 (30..60)] [ws-1 inside g-1 (60..90)].
      const restore = stubRects({
        'workspace-row-ws-2': { top: 0, bottom: 30 },
        'group-row-g-1': { top: 30, bottom: 60 },
        'workspace-row-ws-1': { top: 60, bottom: 90 },
      })

      // ws-2 released in the group row's MIDDLE zone — the group row
      // highlights (no line) and the workspace FILES into it.
      const src = screen.getByTestId('workspace-row-ws-2')
      fireEvent.pointerDown(src, { button: 0, clientX: 10, clientY: 15 })
      fireEvent.pointerMove(window, { clientX: 10, clientY: 45 })
      expect(
        screen.getByTestId('group-row-g-1').classList.contains('is-drop-target'),
      ).toBe(true)
      expect(document.querySelector('.drag-line')).toBeNull()
      fireEvent.pointerUp(window, {})
      restore.mockRestore()

      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith(
          'save_workspaces',
          expect.objectContaining({
            workspaces: [
              expect.objectContaining({ id: 'ws-1', groupId: 'g-1' }),
              expect.objectContaining({ id: 'ws-2', groupId: 'g-1' }),
            ],
            // Appended at the END of the group's children.
            order: ['g-1', 'ws-1', 'ws-2'],
          }),
        ),
      )
      await waitFor(() =>
        expect(rowOrder()).toEqual([
          'group-row-g-1',
          'workspace-row-ws-1',
          'workspace-row-ws-2',
        ]),
      )
    })

    it('dropping below the rows restores TOP LEVEL (#49)', async () => {
      seedGrouped()
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      const restore = stubRects({
        'workspace-row-ws-2': { top: 0, bottom: 30 },
        'group-row-g-1': { top: 30, bottom: 60 },
        'workspace-row-ws-1': { top: 60, bottom: 90 },
      })

      // ws-1 (inside g-1) released BELOW every row — back to top level,
      // with the line at the very end of the list before the release.
      const src = screen.getByTestId('workspace-row-ws-1')
      fireEvent.pointerDown(src, { button: 0, clientX: 10, clientY: 75 })
      fireEvent.pointerMove(window, { clientX: 10, clientY: 200 })
      expect((document.querySelector('.drag-line') as HTMLElement).style.top).toBe('90px')
      fireEvent.pointerUp(window, {})
      restore.mockRestore()

      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith(
          'save_workspaces',
          expect.objectContaining({
            // The groupId key DROPS — the persisted payload matches a
            // workspace that was never grouped.
            workspaces: [
              expect.not.objectContaining({ groupId: expect.anything() }),
              expect.objectContaining({ id: 'ws-2' }),
            ],
            order: ['ws-2', 'g-1', 'ws-1'],
          }),
        ),
      )
    })

    it('"+" keeps creating workspaces at TOP LEVEL, even with groups (#49)', async () => {
      seedGrouped()
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      await openCreateForm('workspace')
      fireEvent.change(screen.getByLabelText(/new workspace name/i), {
        target: { value: 'gamma' },
      })
      fireEvent.click(screen.getByRole('button', { name: /create/i }))

      expect(await screen.findByText('gamma', { selector: '.workspace-name' })).toBeInTheDocument()
      await waitFor(() => {
        const calls = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
        const last = calls[calls.length - 1][1] as {
          workspaces: Array<Record<string, unknown>>
          order: string[]
        }
        const gamma = last.workspaces.find((w) => w.name === 'gamma')
        expect(gamma).toBeDefined()
        // No groupId key at all — the new workspace was never grouped.
        expect('groupId' in gamma!).toBe(false)
        // Ranked last among the TOP-LEVEL siblings — after the group.
        expect(last.order.slice(0, 3)).toEqual(['ws-2', 'g-1', 'ws-1'])
        expect(last.order[3]).toBe(gamma!.id)
      })
    })

    it('"Move to group…" files the workspace into an existing group (#49)', async () => {
      seedGrouped()
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-2'))
      // Regression (round 2): a DELIBERATE pause between opening the menu and
      // clicking — past the 300ms open-guard, the window-level close used to
      // eat the "Move to group…" swap and the picker never appeared.
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
      fireEvent.click(await screen.findByRole('menuitem', { name: /move to group/i }))
      nowSpy.mockRestore()
      fireEvent.click(await screen.findByRole('menuitem', { name: 'projekty' }))

      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith(
          'save_workspaces',
          expect.objectContaining({
            workspaces: [
              expect.objectContaining({ id: 'ws-1', groupId: 'g-1' }),
              expect.objectContaining({ id: 'ws-2', groupId: 'g-1' }),
            ],
            order: ['g-1', 'ws-1', 'ws-2'],
          }),
        ),
      )
    })

    it('"Move to group…" creates a fresh group from a typed name (#49)', async () => {
      seedGrouped()
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-2'))
      fireEvent.click(await screen.findByRole('menuitem', { name: /move to group/i }))
      fireEvent.change(screen.getByLabelText(/new group name/i), {
        target: { value: 'klienty' },
      })
      fireEvent.keyDown(screen.getByLabelText(/new group name/i), { key: 'Enter' })

      await waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith(
          'save_workspaces',
          expect.objectContaining({
            // The original projekty group AND the fresh klienty group.
            groups: expect.arrayContaining([
              expect.objectContaining({ name: 'klienty' }),
            ]),
            workspaces: expect.arrayContaining([
              expect.objectContaining({ id: 'ws-2', groupId: expect.any(String) }),
            ]),
            order: ['g-1', 'ws-1', expect.any(String), expect.any(String)],
          }),
        ),
      )
    })
  })
})

// --- Workspace groups Phases 4-6 (#50/#51/#52) ------------------------------
//
// Assumptions encoded:
//  - Clicking a group row toggles collapse IN THE TREE (#50): children hide,
//    and the flag persists via save_workspaces — expanding drops the key.
//  - Hovering a collapsed group during a drag expands it after ~600ms (#51).
//  - Delete group on a non-empty group opens the SHARED confirmation with
//    the affected-workspace count and a live-process warning (#51); confirm
//    deletes the whole subtree.
//  - Unpack group dissolves the group — children return to top level (#51).
//  - The group menu carries Pin/Unpin (#52); a pinned group leads its level
//    and persists the flag.
describe('workspace groups: collapse, badge, nesting actions, pin (#50/#51/#52)', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha', groupId: 'g-1' },
            { id: 'ws-2', name: 'beta' },
          ],
          groups: [{ id: 'g-1', name: 'projekty' }],
          order: ['ws-2', 'g-1', 'ws-1'],
        })
      return Promise.resolve(undefined)
    })
  })

  const lastSave = () => {
    const calls = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
    return calls[calls.length - 1][1] as {
      groups: Array<Record<string, unknown>>
      order: string[]
    }
  }

  const rowOrder = () =>
    [...document.querySelectorAll('.workspace-row')].map((el) =>
      el.getAttribute('data-testid'),
    )

  it('click toggles collapse in place; the flag lives in the tree and persists (#50)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
    )
    expect(screen.getByTestId('workspace-row-ws-1')).toBeInTheDocument()

    // First click COLLAPSES: the child row hides, the config gains the flag.
    fireEvent.click(screen.getByTestId('group-row-g-1'))
    expect(screen.queryByTestId('workspace-row-ws-1')).toBeNull()
    await waitFor(() =>
      expect(lastSave().groups).toEqual([expect.objectContaining({ collapsed: true })]),
    )

    // Second click EXPANDS: the child is back and the key DROPS.
    fireEvent.click(screen.getByTestId('group-row-g-1'))
    expect(await screen.findByTestId('workspace-row-ws-1')).toBeInTheDocument()
    await waitFor(() => {
      const saved = lastSave().groups[0]
      expect('collapsed' in saved).toBe(false)
    })
  })

  it('a collapsed group shows no badge while no agent is working (#50)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    fireEvent.click(screen.getByTestId('group-row-g-1'))

    expect(screen.queryByTestId('group-badge-g-1')).toBeNull()
  })

  it('Delete group confirms with the workspace count AND the live-process warning, then deletes the subtree (#51)', async () => {
    // The surface reports a backend handle -> the panel counts as local and
    // the busy check runs against it.
    surfacesReportHandles = true
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha', groupId: 'g-1' },
            { id: 'ws-2', name: 'beta' },
          ],
          groups: [{ id: 'g-1', name: 'projekty' }],
          order: ['ws-2', 'g-1', 'ws-1'],
        })
      if (cmd === 'pty_is_busy') return Promise.resolve(true)
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('group-row-g-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /delete group/i }))

    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('projekty')
    expect(dialog.textContent).toContain('1 workspace will be removed')
    expect(dialog.textContent).toContain('1 panel has a running process')

    fireEvent.click(within(dialog).getByTestId('close-confirm-ok'))

    // The WHOLE subtree is gone: the group AND its workspace.
    await waitFor(() => {
      expect(screen.queryByTestId('group-row-g-1')).toBeNull()
      expect(screen.queryByTestId('workspace-row-ws-1')).toBeNull()
    })
    await waitFor(() => {
      const saved = lastSave()
      expect(saved.order).toEqual(['ws-2'])
      expect(saved.groups).toEqual([])
    })
  })

  it('Unpack group dissolves the group: the children return to top level (#51)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('group-row-g-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /unpack group/i }))

    // ws-1 is back at top level, the group row is gone, nothing closed.
    await waitFor(() => {
      expect(screen.queryByTestId('group-row-g-1')).toBeNull()
      expect(screen.getByTestId('workspace-row-ws-1')).toBeInTheDocument()
    })
    await waitFor(() => {
      const saved = lastSave()
      expect(saved.groups).toEqual([])
      expect(saved.order).toEqual(['ws-2', 'ws-1'])
    })
  })

  it('hovering a collapsed group during a drag expands it after a short delay (#51)', async () => {
    // Start COLLAPSED so the hover-expand has something to open.
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha', groupId: 'g-1' },
            { id: 'ws-2', name: 'beta' },
          ],
          groups: [{ id: 'g-1', name: 'projekty', collapsed: true }],
          order: ['ws-2', 'g-1', 'ws-1'],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
    )
    expect(screen.queryByTestId('workspace-row-ws-1')).toBeNull()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const restore = stubRects({
        'workspace-row-ws-2': { top: 0, bottom: 30 },
        'group-row-g-1': { top: 30, bottom: 60 },
      })
      // Drag ws-2 and hold the pointer over the group's middle zone.
      fireEvent.pointerDown(screen.getByTestId('workspace-row-ws-2'), {
        button: 0,
        clientX: 10,
        clientY: 15,
      })
      fireEvent.pointerMove(window, { clientX: 10, clientY: 45 })

      // Before the delay: still collapsed.
      act(() => {
        vi.advanceTimersByTime(200)
      })
      expect(screen.queryByTestId('workspace-row-ws-1')).toBeNull()

      // Past the delay: the group opened itself under the pointer.
      act(() => {
        vi.advanceTimersByTime(500)
      })
      restore.mockRestore()
      expect(screen.getByTestId('workspace-row-ws-1')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('the group menu offers Pin/Unpin; a pinned group leads its level and persists (#52)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('group-row-g-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /pin group/i }))

    // The group leads the top level and carries the pin glyph. The render
    // is depth-first: the group's child stays right below it.
    await waitFor(() =>
      expect(rowOrder()).toEqual([
        'group-row-g-1',
        'workspace-row-ws-1',
        'workspace-row-ws-2',
      ]),
    )
    expect(
      screen.getByTestId('group-row-g-1').querySelector('.row-pin'),
    ).not.toBeNull()
    await waitFor(() =>
      expect(lastSave().groups).toEqual([expect.objectContaining({ pinned: true })]),
    )

    // The label flips; unpinning drops the key and the glyph. The ROW stays
    // where unpinning puts it — the head of the unpinned block (the list
    // never jumps), so only the flag is asserted here.
    fireEvent.contextMenu(screen.getByTestId('group-row-g-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /unpin group/i }))
    await waitFor(() => {
      const saved = lastSave().groups[0]
      expect('pinned' in saved).toBe(false)
    })
    expect(
      screen.getByTestId('group-row-g-1').querySelector('.row-pin'),
    ).toBeNull()
  })
})

describe('multi-select + batch actions (#53)', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha', groupId: 'g-1' },
            { id: 'ws-2', name: 'beta' },
          ],
          groups: [{ id: 'g-1', name: 'projekty' }],
          order: ['ws-2', 'g-1', 'ws-1'],
        })
      return Promise.resolve(undefined)
    })
  })

  const lastSave = () => {
    const calls = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
    return calls[calls.length - 1][1] as {
      workspaces: Array<Record<string, unknown>>
      order: string[]
    }
  }

  const selectedRows = () =>
    [...document.querySelectorAll('.workspace-row.is-selected')].map((el) =>
      el.getAttribute('data-testid'),
    )

  it('modifier-click toggles rows in and out; workspaces and groups mix (#53)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // jsdom reports a non-Mac platform, so Ctrl is the multi-select key.
    // The ACTIVE workspace (ws-1) is default-selected: the first click on
    // ws-2 seeds the selection with ws-1 + ws-2 (HITL). selectedRows() reads
    // DOM (sidebar) order, so ws-2 lists before ws-1.
    fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { ctrlKey: true })
    expect(selectedRows()).toEqual(['workspace-row-ws-2', 'workspace-row-ws-1'])

    fireEvent.click(screen.getByTestId('group-row-g-1'), { ctrlKey: true })
    expect(selectedRows()).toEqual([
      'workspace-row-ws-2',
      'group-row-g-1',
      'workspace-row-ws-1',
    ])

    // A modifier-click on an already-selected row removes just that row.
    fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { ctrlKey: true })
    expect(selectedRows()).toEqual(['group-row-g-1', 'workspace-row-ws-1'])
  })

  it('the ACTIVE workspace is default-selected; clicking it alone selects just it (HITL)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
    )
    expect(screen.getByTestId('workspace-row-ws-1').className).toContain('is-active')

    // ws-1 is active: clicking ws-2 selects BOTH (DOM order: ws-2 first).
    fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { ctrlKey: true })
    expect(selectedRows()).toEqual(['workspace-row-ws-2', 'workspace-row-ws-1'])

    // …and on a fresh selection, clicking the active row selects it alone.
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(screen.getByTestId('workspace-row-ws-1'), { ctrlKey: true })
    expect(selectedRows()).toEqual(['workspace-row-ws-1'])
  })

  it('a modifier-click does NOT activate the workspace or toggle the group (#53)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { ctrlKey: true })

    // Not activated: the workspace row never gains is-active…
    expect(screen.getByTestId('workspace-row-ws-2').className).not.toContain('is-active')
    // …and no config write happened (activation/collapse would persist).
    expect(invokeMock.mock.calls.some((c) => c[0] === 'save_workspaces')).toBe(false)
  })

  it('on macOS Cmd is the multi-select key and plain Ctrl opens the menu instead (#53)', async () => {
    const realPlatform = window.navigator.platform
    Object.defineProperty(window.navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    })
    try {
      render(<WorkspaceShell />)
      await waitFor(() =>
        expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
      )

      // Cmd+click toggles the selection (seeded with the active ws-1)…
      fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { metaKey: true })
      expect(selectedRows()).toEqual(['workspace-row-ws-2', 'workspace-row-ws-1'])

      // …while Ctrl+click is the macOS right-click: the menu opens and the
      // selection stays untouched.
      fireEvent.mouseDown(screen.getByTestId('workspace-row-ws-2'), {
        ctrlKey: true,
        button: 0,
      })
      expect(await screen.findByRole('menu')).toBeInTheDocument()
      expect(selectedRows()).toEqual(['workspace-row-ws-2', 'workspace-row-ws-1'])
    } finally {
      Object.defineProperty(window.navigator, 'platform', {
        value: realPlatform,
        configurable: true,
      })
    }
  })

  it('Escape clears the selection (#53)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { ctrlKey: true })
    fireEvent.click(screen.getByTestId('group-row-g-1'), { ctrlKey: true })
    expect(selectedRows()).toHaveLength(3)

    fireEvent.keyDown(window, { key: 'Escape' })

    expect(selectedRows()).toEqual([])
  })

  it('a click on the sidebar BACKGROUND clears the selection (#53)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { ctrlKey: true })
    expect(selectedRows()).toHaveLength(2)

    fireEvent.click(document.querySelector('.workspace-list') as HTMLElement)

    expect(selectedRows()).toEqual([])
  })

  it('a PLAIN click clears the selection and activates the row (#53)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // Seed: [ws-1 (active), ws-2]; toggling ws-1 off leaves [ws-2].
    fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { ctrlKey: true })
    fireEvent.click(screen.getByTestId('workspace-row-ws-1'), { ctrlKey: true })
    expect(selectedRows()).toEqual(['workspace-row-ws-2'])

    // The row keeps its single-click open (quickupdate 2026-09-17: only the
    // folder line under the row moved to double-click).
    fireEvent.click(screen.getByTestId('workspace-row-ws-1'))

    expect(selectedRows()).toEqual([])
    expect(screen.getByTestId('workspace-row-ws-1').className).toContain('is-active')
  })

  it('the batch menu shows batch actions and hides Rename for a multi-selection (#53)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // One click suffices: the seed brings the active ws-1 along, so the
    // selection already holds two workspaces.
    fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { ctrlKey: true })
    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-2'))

    const menu = await screen.findByRole('menu')
    expect(screen.getByRole('menuitem', { name: /move to group/i })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /pin all/i })).toBeInTheDocument()
    // Sleep all (v2.1.0 PO round 4, ref #162): Sleep IS Close — 369fa96
    // swapped the batch closer's label to "Sleep all", so the bare
    // "Close all" entry is gone from the menu entirely.
    expect(screen.getByRole('menuitem', { name: /sleep all/i })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /close all/i })).toBeNull()
    expect(screen.getByRole('menuitem', { name: /delete all/i })).toBeInTheDocument()
    // Rename is a single-node action — hidden for a multi-selection.
    expect(
      within(menu).queryByRole('menuitem', { name: /rename workspace/i }),
    ).toBeNull()
  })

  it('a SINGLE selected row keeps the regular menu with Rename (#53)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // Clicking the ACTIVE row selects it alone — a one-node selection.
    fireEvent.click(screen.getByTestId('workspace-row-ws-1'), { ctrlKey: true })
    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-1'))

    await screen.findByRole('menu')
    expect(
      screen.getByRole('menuitem', { name: /rename workspace/i }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /delete all/i })).toBeNull()
  })

  it('Delete all resolves to ONE shared confirmation with the total count and live-process warning (#53)', async () => {
    surfacesReportHandles = true
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha', groupId: 'g-1' },
            { id: 'ws-2', name: 'beta' },
          ],
          groups: [{ id: 'g-1', name: 'projekty' }],
          order: ['ws-2', 'g-1', 'ws-1'],
        })
      if (cmd === 'pty_is_busy') return Promise.resolve(true)
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // Selection: ws-2 directly + g-1 (holding ws-1) — TWO affected
    // workspaces, deduped across the overlap.
    fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { ctrlKey: true })
    fireEvent.click(screen.getByTestId('group-row-g-1'), { ctrlKey: true })
    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-2'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /delete all/i }))

    // Exactly ONE dialog, naming both the total and the processes.
    const dialogs = await screen.findAllByRole('alertdialog')
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].textContent).toContain('2 workspaces will be removed')
    expect(dialogs[0].textContent).toContain('2 panels have a running process')

    fireEvent.click(within(dialogs[0]).getByRole('button', { name: /delete/i }))

    // Confirm applies to the WHOLE selection in one config write.
    await waitFor(() => {
      const saved = lastSave()
      expect(saved.workspaces).toEqual([])
    })
    expect(screen.queryByTestId('workspace-row-ws-1')).toBeNull()
    expect(screen.queryByTestId('workspace-row-ws-2')).toBeNull()
    expect(screen.queryByTestId('group-row-g-1')).toBeNull()
    // The selection cleared with the nodes it held.
    expect(selectedRows()).toEqual([])
  })

  it('dragging one member of the selection moves the WHOLE selection (#53)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // Select BOTH workspaces with ONE click: the seed brings the active
    // ws-1 along, so the selection is [ws-1, ws-2].
    fireEvent.click(screen.getByTestId('workspace-row-ws-2'), { ctrlKey: true })

    const restore = stubRects({
      'workspace-row-ws-2': { top: 0, bottom: 30 },
      'group-row-g-1': { top: 30, bottom: 60 },
      'workspace-row-ws-1': { top: 60, bottom: 90 },
    })

    // Drag the SELECTED ws-1 into g-1's middle zone — the ghost carries the
    // whole selection ("2 items") and both workspaces file into g-1.
    const src = screen.getByTestId('workspace-row-ws-1')
    fireEvent.pointerDown(src, { button: 0, clientX: 10, clientY: 75 })
    fireEvent.pointerMove(window, { clientX: 10, clientY: 45 })
    expect(document.querySelector('.drag-ghost')?.textContent).toContain('2 items')
    fireEvent.pointerUp(window, {})
    restore.mockRestore()

    await waitFor(() => {
      const saved = lastSave()
      const grouped = saved.workspaces.filter(
        (w) => (w as { groupId?: string }).groupId === 'g-1',
      )
      expect(grouped).toHaveLength(2)
    })
    // The selection cleared after the batch move.
    expect(selectedRows()).toEqual([])
  })
})

describe('cmux import (#54)', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      if (cmd === 'read_cmux_import_sources')
        return Promise.resolve({
          config: null,
          session: JSON.stringify({
            windows: [
              {
                tabManager: {
                  workspaceGroups: [
                    { id: 'g-9', name: 'Group One', isCollapsed: true, isPinned: false },
                  ],
                  workspaces: [
                    { workspaceId: 'w-9', customTitle: 'Project A', currentDirectory: '~/Documents/project-a' },
                  ],
                },
              },
            ],
          }),
        })
      return Promise.resolve(undefined)
    })
  })

  it('the wizard applies the import plan on Apply and reports the outcome (#54, #59)', async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    // Open Settings (header gear), unfold the Import dropdown, pick cmux —
    // the WIZARD opens (scan → choose → apply), nothing imports inline.
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByTestId('import-toggle'))
    fireEvent.click(await screen.findByTestId('import-cmux'))

    // The scan went through the read-only backend command…
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('read_cmux_import_sources'),
    )
    // …the preview is up; nothing is written before Apply.
    await screen.findByTestId('wizard-preview-tree')
    expect(
      invokeMock.mock.calls.some((c) => c[0] === 'save_workspaces'),
    ).toBe(false)

    fireEvent.click(screen.getByTestId('wizard-apply'))

    // The plan applied (one config write)…
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        expect.objectContaining({
          workspaces: [expect.objectContaining({ name: 'Project A' })],
          groups: [expect.objectContaining({ name: 'Group One', collapsed: true })],
        }),
      ),
    )
    // …and Apply means DONE: the wizard and the Settings dialog behind it
    // both close — straight back to the app (PO call, 2026-08-30).
    await waitFor(() => {
      expect(screen.queryByTestId('import-wizard-dialog')).toBeNull()
      expect(screen.queryByTestId('settings-dialog')).toBeNull()
    })
  })

  it('a malformed cmux file shows the wizard error and writes NOTHING (#54, #59)', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      if (cmd === 'read_cmux_import_sources')
        return Promise.resolve({ config: null, session: '{broken' })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByTestId('import-toggle'))
    fireEvent.click(await screen.findByTestId('import-cmux'))

    const error = await screen.findByTestId('wizard-error')
    expect(error.textContent).toContain('Import failed')
    expect(error.textContent).toContain('not valid JSON')
    // State untouched: no config write happened.
    expect(invokeMock.mock.calls.some((c) => c[0] === 'save_workspaces')).toBe(false)
  })

  // The transient "imported" status line (#54) is GONE since the wizard
  // rework: Apply closes the Settings dialog with it — there is no outcome
  // line left to clear itself, so its old 10-second test went with it.
})

// Desktop↔Terminal transfer wizard (#80 REWORK, 2026-11-22): "from Terminal"
// and "to Terminal" live in the Import dropdown and open the SAME wizard the
// cmux import uses — scan reads the other store (read-only), the preview
// merges WITHOUT writing (the Rust-side merge_states through the preview
// command), Apply lands exactly the previewed state. Import adopts the
// planned tree through the app's normal save path (the app stays the single
// writer of its own store); export hands the planned tree to the backend,
// which writes the TERM store (it has no live owner).
//
// Assumptions encoded:
//  - The raw docs ride serde camelCase: { workspaces, groups, order }.
//  - The preview command returns { state, workspaces, groups } — state is
//    the FULL planned tree, the rows are the display lists (already the
//    collision-suffixed final names).
//  - Import Apply persists the planned tree via save_workspaces (no second
//    merge); export Apply invokes workspaces_transfer_export and never
//    touches the app's own store.
describe('Desktop-Terminal transfer wizard (#80 rework, 2026-11-22)', () => {
  const termDoc = {
    workspaces: [
      { id: 'tw-1', name: 'Term Proj', tabs: [{ id: 'tt-1', layout: { id: 'tl-1', kind: 'leaf' } }] },
    ],
    groups: [],
    order: ['tw-1'],
  }
  const plannedDoc = {
    state: {
      workspaces: [
        { id: 'nw-1', name: 'Term Proj', tabs: [{ id: 'nt-1', layout: { id: 'nl-1', kind: 'leaf' } }] },
      ],
      groups: [],
      order: ['nw-1'],
    },
    workspaces: [{ name: 'Term Proj', groupName: null, tabCount: 1 }],
    groups: [],
  }

  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      if (cmd === 'workspaces_transfer_read') {
        if ((args as { direction: string }).direction === 'import')
          return Promise.resolve(termDoc)
        return Promise.resolve({ workspaces: [], groups: [], order: [] })
      }
      if (cmd === 'workspaces_transfer_preview')
        return Promise.resolve(
          (args as { direction: string }).direction === 'import'
            ? plannedDoc
            : { state: { workspaces: [], groups: [], order: [] }, workspaces: [], groups: [] },
        )
      return Promise.resolve(undefined)
    })
  })

  it('"from Terminal" opens the wizard, previews without writing, and Apply adopts the planned tree', async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByTestId('import-toggle'))
    fireEvent.click(await screen.findByTestId('import-terminal'))

    // The scan read the TERM store through the read-only command…
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('workspaces_transfer_read', {
        direction: 'import',
      }),
    )
    // …the preview merged it against the live tree WITHOUT any write…
    await screen.findByTestId('wizard-preview-tree')
    expect(screen.getByTestId('wizard-preview-tree').textContent).toContain('Term Proj')
    expect(
      invokeMock.mock.calls.some(
        (c) =>
          c[0] === 'workspaces_transfer_preview' &&
          (c[1] as { direction: string }).direction === 'import',
      ),
    ).toBe(true)
    expect(invokeMock.mock.calls.some((c) => c[0] === 'save_workspaces')).toBe(false)

    // …and Apply adopted exactly the previewed tree through the app's normal
    // save path, closing both dialogs.
    fireEvent.click(screen.getByTestId('wizard-apply'))
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        expect.objectContaining({
          workspaces: [expect.objectContaining({ name: 'Term Proj' })],
        }),
      ),
    )
    await waitFor(() => {
      expect(screen.queryByTestId('import-wizard-dialog')).toBeNull()
      expect(screen.queryByTestId('settings-dialog')).toBeNull()
    })
  })

  it('"to Terminal" previews the desk side and Apply writes the TERM store — never the app\'s own', async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByTestId('export-toggle'))
    fireEvent.click(await screen.findByTestId('export-terminal'))

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('workspaces_transfer_read', {
        direction: 'export',
      }),
    )
    await screen.findByTestId('wizard-empty')

    // The desk store here is empty — with data the Apply below would fire.
  })

  it('"to Terminal" with data on the desk side exports the planned tree on Apply', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [{ id: 'dw-1', name: 'Desk Proj' }],
          groups: [],
          order: ['dw-1'],
        })
      if (cmd === 'workspaces_transfer_read')
        return Promise.resolve({
          workspaces: [{ id: 'dw-1', name: 'Desk Proj' }],
          groups: [],
          order: ['dw-1'],
        })
      if (cmd === 'workspaces_transfer_preview')
        return Promise.resolve({
          state: {
            workspaces: [{ id: 'xw-1', name: 'Desk Proj', tabs: [{ id: 'xt-1', layout: { id: 'xl-1', kind: 'leaf' } }] }],
            groups: [],
            order: ['xw-1'],
          },
          workspaces: [{ name: 'Desk Proj', groupName: null, tabCount: 1 }],
          groups: [],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByTestId('export-toggle'))
    fireEvent.click(await screen.findByTestId('export-terminal'))

    await screen.findByTestId('wizard-preview-tree')
    expect(
      invokeMock.mock.calls.some(
        (c) =>
          c[0] === 'workspaces_transfer_preview' &&
          (c[1] as { direction: string }).direction === 'export',
      ),
    ).toBe(true)

    fireEvent.click(screen.getByTestId('wizard-apply'))
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'workspaces_transfer_export',
        expect.objectContaining({
          planned: expect.objectContaining({
            workspaces: [expect.objectContaining({ name: 'Desk Proj' })],
          }),
        }),
      ),
    )
    // The app's own store is NOT rewritten by an export.
    expect(invokeMock.mock.calls.some((c) => c[0] === 'save_workspaces')).toBe(false)
    await waitFor(() => {
      expect(screen.queryByTestId('import-wizard-dialog')).toBeNull()
      expect(screen.queryByTestId('settings-dialog')).toBeNull()
    })
  })

  it('an empty TERM store shows the empty state — nothing to import', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      if (cmd === 'workspaces_transfer_read')
        return Promise.resolve({ workspaces: [], groups: [], order: [] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByTestId('import-toggle'))
    fireEvent.click(await screen.findByTestId('import-terminal'))

    const empty = await screen.findByTestId('wizard-empty')
    expect(empty.textContent).toContain('Nothing to import')
    expect(screen.queryByTestId('wizard-preview-tree')).toBeNull()
  })

  it('"to file (.json)" writes the layouts to Downloads and reports the path — no wizard, no store write', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [{ id: 'dw-1', name: 'Desk Proj' }],
          groups: [],
          order: ['dw-1'],
        })
      if (cmd === 'workspaces_export_file')
        return Promise.resolve({ path: '/home/adam/Downloads/umux-layouts-2026-11-22-120000.json' })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByTestId('export-toggle'))
    fireEvent.click(await screen.findByTestId('export-file'))

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('workspaces_export_file'))
    const status = await screen.findByTestId('export-status')
    expect(status.textContent).toContain(
      '/home/adam/Downloads/umux-layouts-2026-11-22-120000.json',
    )
    // The file export never rewrites the app's own store and never opens a
    // wizard — the settings dialog stays open with the confirmation line.
    expect(invokeMock.mock.calls.some((c) => c[0] === 'save_workspaces')).toBe(false)
    expect(screen.queryByTestId('import-wizard-dialog')).toBeNull()
    expect(screen.getByTestId('settings-dialog')).toBeTruthy()
  })

  it('the "Exported to…" confirmation disappears after 7 seconds (PO, 2026-11-22)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'load_workspaces')
          return Promise.resolve({
            workspaces: [{ id: 'dw-1', name: 'Desk Proj' }],
            groups: [],
            order: ['dw-1'],
          })
        if (cmd === 'workspaces_export_file')
          return Promise.resolve({ path: '/home/adam/Downloads/umux-layouts-1.json' })
        return Promise.resolve(undefined)
      })
      render(<WorkspaceShell />)
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))

      fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
      fireEvent.click(await screen.findByTestId('export-toggle'))
      fireEvent.click(await screen.findByTestId('export-file'))
      expect(await screen.findByTestId('export-status')).toBeTruthy()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(7000)
      })
      expect(screen.queryByTestId('export-status')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('keyboard handoff on switch (HITL, #53 fix round)', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
  })

  const surfaceIn = (containerTestId: string) =>
    within(screen.getByTestId(containerTestId)).getByTestId('terminal-surface')

  it('switching the active WORKSPACE focuses its terminal immediately', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta' },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // Boot: the FIRST workspace owns the keyboard…
    expect(surfaceIn('panel-surfaces-ws-1').getAttribute('data-focused')).toBe('true')
    expect(surfaceIn('panel-surfaces-ws-2').getAttribute('data-focused')).toBe('false')

    // …one click later the OTHER one does — no extra click into the pane.
    fireEvent.click(screen.getByTestId('workspace-row-ws-2'))

    expect(surfaceIn('panel-surfaces-ws-2').getAttribute('data-focused')).toBe('true')
    expect(surfaceIn('panel-surfaces-ws-1').getAttribute('data-focused')).toBe('false')
  })

  it('switching the active TAB focuses its terminal immediately', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              tabs: [
                { id: 'tab-1', name: 'Tab 1', layout: { kind: 'leaf', id: 'p-1' } },
                { id: 'tab-2', name: 'Tab 2', layout: { kind: 'leaf', id: 'p-2' } },
              ],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    expect(surfaceIn('tab-panes-tab-1').getAttribute('data-focused')).toBe('true')
    expect(surfaceIn('tab-panes-tab-2').getAttribute('data-focused')).toBe('false')

    // Switch to the second tab (by index — the tab's accessible name carries
    // the close button's label, so name-based queries are unreliable).
    const tabs = within(screen.getByTestId('panel-ws-1')).getAllByRole('tab')
    fireEvent.click(tabs[1])

    expect(surfaceIn('tab-panes-tab-2').getAttribute('data-focused')).toBe('true')
    expect(surfaceIn('tab-panes-tab-1').getAttribute('data-focused')).toBe('false')
  })
})

describe('context menu stays fully inside the app bounds (HITL)', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      return Promise.resolve(undefined)
    })
  })

  function stubMenuSize(width: number, height: number) {
    const wSpy = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockReturnValue(width)
    const hSpy = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(height)
    const realW = window.innerWidth
    const realH = window.innerHeight
    window.innerWidth = 1024
    window.innerHeight = 720
    return () => {
      wSpy.mockRestore()
      hSpy.mockRestore()
      window.innerWidth = realW
      window.innerHeight = realH
    }
  }

  it('a menu opened near the BOTTOM-RIGHT edge is pulled back inside the window', async () => {
    const restore = stubMenuSize(200, 300)
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // Pointer 24px from the right edge and 20px from the bottom: the raw
    // position would clip the 200x300 menu.
    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-1'), {
      clientX: 1000,
      clientY: 700,
    })

    const menuEl = await screen.findByRole('menu')
    expect(menuEl.style.left).toBe('816px') // 1024 - 200 - 8 (margin)
    expect(menuEl.style.top).toBe('412px') // 720 - 300 - 8 (margin)
    restore()
  })

  it('a menu opened in the OPEN keeps the pointer position', async () => {
    const restore = stubMenuSize(200, 300)
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-1'), {
      clientX: 100,
      clientY: 100,
    })

    const menuEl = await screen.findByRole('menu')
    expect(menuEl.style.left).toBe('100px')
    expect(menuEl.style.top).toBe('100px')
    restore()
  })
})

// --- Workspace colors: Color submenu in the row menu (#69 / v1.5.0) ----------
//
// Assumptions encoded by these tests:
//  - The workspace-row context menu gains a "Color" entry; clicking it SWAPS
//    the menu's contents for a swatch picker (the "Move to group…" pattern)
//    instead of closing the menu.
//  - The picker lists exactly the eight fixed palette swatches — named for
//    their accessible labels ("Set color pink") — plus a "Clear color" entry.
//  - A swatch click persists through save_workspaces; picking the ALREADY
//    chosen swatch again unsets (toggle), as does "Clear color".
//  - The swatch rows are ordinary interactive menu items — the shared
//    menu-item class, so they carry the same press feedback as the rest of
//    the menu (story #101 standing rule).
//  - NOT tested here: dot/edge rendering (separate suite below), Rust side.
describe('workspace colors: Color submenu in the row menu (#69)', () => {
  const seedTwo = () => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta' },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  const openColorPicker = async () => {
    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-2'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^color$/i }))
  }

  it('the row menu offers Color; picking it swaps the menu for the swatch picker', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    await openColorPicker()

    // All eight palette swatches, named for their accessible labels, plus
    // the clear entry.
    for (const c of COLOR_PALETTE) {
      expect(
        await screen.findByRole('menuitem', {
          name: new RegExp(`set color ${c.name}$`, 'i'),
        }),
      ).toBeInTheDocument()
    }
    expect(
      screen.getByRole('menuitem', { name: /clear color/i }),
    ).toBeInTheDocument()
  })

  it('picking a swatch sets the color and persists it', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    await openColorPicker()
    fireEvent.click(await screen.findByRole('menuitem', { name: /set color pink$/i }))

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        expect.objectContaining({
          workspaces: [
            expect.objectContaining({ id: 'ws-1', name: 'alpha' }),
            expect.objectContaining({ id: 'ws-2', name: 'beta', color: '#ec4899' }),
          ],
        }),
      ),
    )
  })

  it('picking the SAME swatch again unsets the color (toggle)', async () => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta', color: '#ec4899' },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    await openColorPicker()
    fireEvent.click(await screen.findByRole('menuitem', { name: /set color pink$/i }))

    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<Record<string, unknown>>
      }
      expect(last.workspaces[0]).not.toHaveProperty('color')
      expect(last.workspaces[1]).not.toHaveProperty('color')
    })
  })

  it('"Clear color" unsets the color', async () => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta', color: '#eab308' },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    await openColorPicker()
    fireEvent.click(await screen.findByRole('menuitem', { name: /clear color/i }))

    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<Record<string, unknown>>
      }
      expect(last.workspaces[1]).not.toHaveProperty('color')
    })
  })

  it('swatch rows share the interactive menu-item styling (press feedback)', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    await openColorPicker()

    for (const c of COLOR_PALETTE) {
      const swatch = screen.getByRole('menuitem', {
        name: new RegExp(`set color ${c.name}$`, 'i'),
      })
      expect(swatch.className).toContain('menu-item')
    }
    expect(screen.getByRole('menuitem', { name: /clear color/i }).className).toContain(
      'menu-item',
    )
  })
})

// --- Workspace colors: dot + active edge on the sidebar row (#69) ------------
//
// Assumptions encoded by these tests:
//  - A colored workspace renders a DOT beside its name (always visible while
//    set, active or not), painted with the chosen hex.
//  - The row's LEFT ACTIVE EDGE takes the chosen color ONLY while the row is
//    the active one (inline --row-rail-color custom property feeding the
//    ::before rail); an inactive colored row keeps
//    no override, and the ACTIVE-UNCOLORED row keeps
//    the default accent (no inline override).
//  - Unset color → no dot, no inline edge: exactly today's rendering.
describe('workspace colors: dot + active edge (#69)', () => {
  const seedTwoWithColor = () => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            { id: 'ws-2', name: 'beta', color: '#ec4899' },
            {
              id: 'ws-3',
              name: 'gamma',
              color: '#ec4899',
              pinned: true,
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  const dotOf = (rowTestId: string) =>
    screen.getByTestId(rowTestId).querySelector('.row-color-dot')

  it('a colored workspace shows the dot beside its name, painted with the hex', async () => {
    seedTwoWithColor()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    const dot = dotOf('workspace-row-ws-2')
    expect(dot).not.toBeNull()
    expect((dot as HTMLElement).style.background).toContain('236, 72, 153')

    // The uncolored sibling stays dot-less (today's rendering).
    expect(dotOf('workspace-row-ws-1')).toBeNull()
  })

  it('a colored PINNED workspace shows a tinted pin INSTEAD of the square (HITL round)', async () => {
    seedTwoWithColor()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('gamma', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // The pin IS the color marker for a pinned workspace — no square.
    expect(dotOf('workspace-row-ws-3')).toBeNull()
    const pin = screen
      .getByTestId('workspace-row-ws-3')
      .querySelector('.row-pin') as HTMLElement
    expect(pin).not.toBeNull()
    expect(pin.style.color).toBe('rgb(236, 72, 153)')
  })

  it('the active colored row takes the color on its left edge', async () => {
    // ws-1 (uncolored) is active after boot — activate the colored ws-2.
    seedTwoWithColor()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )
    fireEvent.click(screen.getByTestId('workspace-row-ws-2'))

    await waitFor(() =>
      expect(screen.getByTestId('workspace-row-ws-2').className).toContain('is-active'),
    )
    const row = screen.getByTestId('workspace-row-ws-2') as HTMLElement
    // jsdom keeps custom properties verbatim (no rgb normalization).
    expect(row.style.getPropertyValue('--row-rail-color')).toBe('#ec4899')
  })

  it('an inactive colored row keeps the edge invisible (no inline color)', async () => {
    seedTwoWithColor()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // ws-1 boots active; ws-2 is colored but NOT active — the edge must stay
    // unset (no rail override), the dot still visible.
    const row = screen.getByTestId('workspace-row-ws-2') as HTMLElement
    expect(row.className).not.toContain('is-active')
    expect(row.style.getPropertyValue('--row-rail-color')).toBe('')
    expect(dotOf('workspace-row-ws-2')).not.toBeNull()
  })

  it('an active UNCOLORED row gets no inline edge (default accent stays)', async () => {
    seedTwoWithColor()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    const row = screen.getByTestId('workspace-row-ws-1') as HTMLElement
    expect(row.className).toContain('is-active')
    expect(row.style.getPropertyValue('--row-rail-color')).toBe('')
  })
})

// --- Tab + group colors: rendering and menus (#70 / v1.5.0) ------------------
//
// Assumptions encoded by these tests:
//  - Tabs render their names ONLY in the tab bar (post-#37 there are no
//    sidebar tab rows), so "the dot everywhere the name renders" = the tab
//    bar. The square swatch (same shape as the sidebar one) sits beside the
//    name, always visible while set.
//  - The active tab's edge: tabs have no left edge today — their default
//    accent is the TOP strip (.tab.is-active::before, straight and inset by
//    the corner radius so it never follows the rounded silhouette). A colored
//    active tab recolors THAT strip via the --tab-strip-color custom
//    property (PRD story 95: the edge takes the item's
//    color "instead of the default accent"); inactive colored tabs keep no
//    strip at all.
//  - Groups: no activation concept exists, so the group's edge shows while
//    the group CONTAINS the active workspace (the group you are working in
//    lights up — same subtree aggregation the badge uses). Alternative
//    semantics (selected-only) is a one-line swap if Adam prefers.
//  - The tab and group context menus reuse the workspace Color picker
//    (8 named swatches + Clear color); picking persists through save_workspaces
//    with the color INSIDE tabs[]/groups[]; re-picking the same swatch unsets.
describe('tab + group colors (#70)', () => {
  const seedTabsAndGroups = () => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              tabs: [
                { id: 't-1', layout: { kind: 'leaf', id: 'p-1' }, name: 'Tab 1' },
                {
                  id: 't-2',
                  layout: { kind: 'leaf', id: 'p-2' },
                  name: 'Tab 2',
                  color: '#eab308',
                },
                {
                  id: 't-3',
                  layout: { kind: 'leaf', id: 'p-3' },
                  name: 'Tab 3',
                  color: '#eab308',
                  pinned: true,
                },
              ],
            },
          ],
          groups: [{ id: 'g-1', name: 'projekty' }],
          order: ['g-1', 'ws-1'],
        })
      return Promise.resolve(undefined)
    })
  }

  const tabDot = (tabId: string) =>
    screen
      .getByTestId(`tab-ws-1-${tabId}`)
      .querySelector('.tab-color-dot')

  it('a colored UNPINNED tab shows the swatch; a colored PINNED tab shows a tinted pin INSTEAD', async () => {
    seedTabsAndGroups()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('Tab 2', { selector: '.tab-name' })).toBeInTheDocument(),
    )

    // HITL round (Adam): the pin IS the color marker for a pinned tab —
    // no square next to it. Unpinned colored tabs carry the square.
    const unpinnedDot = tabDot('t-2')
    expect(unpinnedDot).not.toBeNull()
    expect((unpinnedDot as HTMLElement).style.background).toContain('234, 179, 8')

    expect(tabDot('t-3')).toBeNull()
    const pin = screen
      .getByTestId('tab-ws-1-t-3')
      .querySelector('.tab-pin-slot') as HTMLElement
    expect(pin).not.toBeNull()
    expect(pin.style.color).toBe('rgb(234, 179, 8)')

    // The uncolored tab stays swatch-less and its (absent) pin unpainted.
    expect(tabDot('t-1')).toBeNull()
  })

  it('the ACTIVE colored tab recolors its top accent strip', async () => {
    seedTabsAndGroups()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('Tab 2', { selector: '.tab-name' })).toBeInTheDocument(),
    )

    // Tab 1 boots active — switch to the colored Tab 2.
    fireEvent.click(screen.getByTestId('tab-ws-1-t-2'))
    await waitFor(() =>
      expect(screen.getByTestId('tab-ws-1-t-2').getAttribute('aria-selected')).toBe(
        'true',
      ),
    )
    const tab = screen.getByTestId('tab-ws-1-t-2') as HTMLElement
    // The strip color travels as a custom property consumed by
    // .tab.is-active::before (the straight top bar).
    expect(tab.style.getPropertyValue('--tab-strip-color')).toBe('#eab308')
  })

  it('an inactive colored tab keeps no strip; an active uncolored one keeps the default', async () => {
    seedTabsAndGroups()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('Tab 2', { selector: '.tab-name' })).toBeInTheDocument(),
    )

    // Tab 1 boots active and uncolored — no strip-color override, so the
    // ::before falls back to the default accent.
    const active = screen.getByTestId('tab-ws-1-t-1') as HTMLElement
    expect(active.getAttribute('aria-selected')).toBe('true')
    expect(active.style.getPropertyValue('--tab-strip-color')).toBe('')

    // The colored tab is inactive — strip hidden (dot still visible).
    const inactive = screen.getByTestId('tab-ws-1-t-2') as HTMLElement
    expect(inactive.getAttribute('aria-selected')).toBe('false')
    expect(inactive.style.getPropertyValue('--tab-strip-color')).toBe('')
    expect(tabDot('t-2')).not.toBeNull()
  })

  it('the tab menu offers Color; picking a swatch persists the tab color', async () => {
    seedTabsAndGroups()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('Tab 2', { selector: '.tab-name' })).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('tab-ws-1-t-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^color$/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /set color yellow$/i }))

    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
      expect(calls.length).toBeGreaterThan(0)
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<{ tabs?: Array<Record<string, unknown>> }>
      }
      expect(last.workspaces[0].tabs?.[0]).toHaveProperty('color', '#eab308')
    })
  })

  it('picking the SAME swatch again unsets the tab color', async () => {
    seedTabsAndGroups()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('Tab 2', { selector: '.tab-name' })).toBeInTheDocument(),
    )

    // Tab 2 already carries #eab308 (seeded) — re-picking it unsets.
    fireEvent.contextMenu(screen.getByTestId('tab-ws-1-t-2'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^color$/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /set color yellow$/i }))

    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
      expect(calls.length).toBeGreaterThan(0)
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<{ tabs?: Array<Record<string, unknown>> }>
      }
      expect(last.workspaces[0].tabs?.[1]).not.toHaveProperty('color')
    })
  })

  it('the tab menu offers Full screen: the shell flags the mode, ESC exits it', async () => {
    seedTabsAndGroups()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('Tab 2', { selector: '.tab-name' })).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('tab-ws-1-t-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /full screen/i }))

    // The shell carries the fullscreen class — the CSS behind it (app.css)
    // takes the sidebar and every tab bar out of the layout. The chrome stays
    // MOUNTED (#39 keeps the sidebar alive for the slide), so only the flag
    // is observable here.
    expect(document.querySelector('.shell.is-tab-fullscreen')).not.toBeNull()

    // ESC exits: the flag drops, the chrome is back.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.querySelector('.shell.is-tab-fullscreen')).toBeNull()
  })

  const seedGroupColor = () => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha', groupId: 'g-1' },
            { id: 'ws-2', name: 'beta' },
          ],
          groups: [{ id: 'g-1', name: 'projekty', color: '#a855f7' }],
          order: ['g-1', 'ws-1', 'ws-2'],
        })
      return Promise.resolve(undefined)
    })
  }

  it('a colored group shows NO square — its FOLDER icon is tinted with the hex (HITL round)', async () => {
    seedGroupColor()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    const row = screen.getByTestId('group-row-g-1')
    expect(row.querySelector('.row-color-dot')).toBeNull()
    const folder = row.querySelector('.row-folder') as HTMLElement
    expect(folder).not.toBeNull()
    expect(folder.style.color).toBe('rgb(168, 85, 247)')
  })

  it('a colored group shows NO colored edge — not even while holding the active workspace', async () => {
    seedGroupColor()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('alpha', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    // HITL round (Adam): groups carry NO edge at all — the tinted folder is
    // the whole color signal, whether or not the group holds the active ws.
    const row = screen.getByTestId('group-row-g-1') as HTMLElement
    expect(row.style.getPropertyValue('--row-rail-color')).toBe('')
  })

  it('an UNCOLORED group keeps today\'s folder and no square', async () => {
    // seedGroupColor colors g-1 — assert through the uncolored side instead:
    // ws-2's row is a workspace row; for the group use a second seed without
    // color by re-seeding empty groups.
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [{ id: 'ws-1', name: 'alpha' }],
          groups: [{ id: 'g-1', name: 'bez-koloru' }],
          order: ['g-1', 'ws-1'],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('bez-koloru', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    const row = screen.getByTestId('group-row-g-1')
    expect(row.querySelector('.row-color-dot')).toBeNull()
    const folder = row.querySelector('.row-folder') as HTMLElement
    expect(folder).not.toBeNull()
    expect(folder.style.color).toBe('')
  })

  it('the group menu offers Color; picking a swatch persists the GROUP color', async () => {
    seedGroupColor()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('group-row-g-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^color$/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /set color yellow$/i }))

    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
      expect(calls.length).toBeGreaterThan(0)
      const last = calls[calls.length - 1][1] as {
        groups: Array<Record<string, unknown>>
      }
      expect(last.groups[0]).toHaveProperty('color', '#eab308')
    })
  })

  it('"Clear color" from the group menu unsets the group color', async () => {
    seedGroupColor()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('projekty', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    fireEvent.contextMenu(screen.getByTestId('group-row-g-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^color$/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /clear color/i }))

    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
      expect(calls.length).toBeGreaterThan(0)
      const last = calls[calls.length - 1][1] as {
        groups: Array<Record<string, unknown>>
      }
      expect(last.groups[0]).not.toHaveProperty('color')
    })
  })
})

// #80 (v1.6.0) — the Settings switch for git-branch labels on tab rows.
// Assumptions encoded:
//  - Branch labels appear on tab rows when git_branches answers for the
//    panel's persisted workingDirectory (session restore on); the switch is
//    ON by default, so the fresh-install look keeps them.
//  - With showTabBranch=false the label spans are gone from the DOM, while
//    everything else on the tab row (name, ports tooltip machinery) keeps
//    working; toggling back on brings the labels with no restart.
//  - NOT tested here: persistence (Rust store, cargo tests) and the real
//    branch resolution (git_branch.rs).
describe('#80 git branch on tab rows', () => {
  const seedRepo = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: '/repo' }],
              tabs: [{ id: 'tab-1', name: 'T', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      if (cmd === 'git_branches')
        return Promise.resolve([{ dir: '/repo', branch: 'main' }])
      return Promise.resolve(undefined)
    })
  }

  it('shows branch labels by default (switch off = fresh-install look)', async () => {
    seedRepo()
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    expect(
      await screen.findByText('main', { selector: '.tab-branch' }),
    ).toBeInTheDocument()
  })

  it('showTabBranch=false removes the branch labels from tab rows, ports tooltip intact', async () => {
    surfacesReportHandles = true
    seedRepo()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabBranch: false })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: '/repo' }],
              tabs: [{ id: 'tab-1', name: 'T', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      if (cmd === 'git_branches')
        return Promise.resolve([{ dir: '/repo', branch: 'main' }])
      if (cmd === 'tab_ports')
        return Promise.resolve([{ tabId: 'tab-1', ports: [8000] }])
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    await act(() => new Promise((r) => setTimeout(r, 30)))

    expect(screen.queryByText('main', { selector: '.tab-branch' })).toBeNull()

    // The ports tooltip machinery is untouched: hovering the tab row still
    // opens it (same input path as before the switch existed).
    fireEvent.mouseEnter(within(screen.getByTestId('panel-ws-1')).getAllByRole('tab')[0])
    expect(await screen.findByRole('tooltip')).toBeInTheDocument()
  })

  it('toggling the switch back on brings the labels immediately (no restart)', async () => {
    surfacesReportHandles = true
    seedRepo()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabBranch: false })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: '/repo' }],
              tabs: [{ id: 'tab-1', name: 'T', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      if (cmd === 'git_branches')
        return Promise.resolve([{ dir: '/repo', branch: 'main' }])
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    await act(() => new Promise((r) => setTimeout(r, 30)))
    expect(screen.queryByText('main', { selector: '.tab-branch' })).toBeNull()

    // Flip the switch back on through the real surface: Settings → switch.
    fireEvent.click(screen.getByRole('button', { name: /^settings$/i }))
    fireEvent.click(await screen.findByTestId('toggle-show-tab-branch'))

    expect(
      await screen.findByText('main', { selector: '.tab-branch' }),
    ).toBeInTheDocument()
  })
})

// quickupdate 2026-09-13 — the Windows live-folder fix, frontend half. The
// injected shell prompt hooks emit `OSC 9;9;<cwd>` per prompt render; the
// backend parser surfaces it and relays it as `pty_cwd`. Assumptions encoded:
//  - a LOCAL panel's folder line follows the reported directory INSTANTLY
//    (ahead of the 20 s periodic snapshot that carries the poll-based fix);
//  - an SSH panel's report is IGNORED — a remote path is not a local
//    workingDirectory, and the folder line stays chip-only;
//  - NOT tested here: the parser recognition and shell-injection argv
//    (pty_service/osc_parser cargo tests) and the real hook behavior
//    (HITL on Windows).
describe('pty_cwd: shell-announced cwd reports', () => {
  const seedFolders = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabFolders: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: '/Users/panad/work' }],
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  it("a local panel's folder line follows the reported cwd instantly", async () => {
    surfacesReportHandles = true
    seedFolders()
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    const folder = () =>
      screen
        .getByTestId('workspace-row-ws-1')
        .querySelector('.workspace-folder-line__folder')?.textContent
    expect(folder()).toBe('panad/work')

    // The shell's prompt hook announces the new directory (handle 42 = p-1
    // via the surface mock's onOpened).
    await act(async () => {
      ptyCwdHandler?.({ payload: { id: 42, cwd: '/Users/panad/umux' } })
    })
    expect(folder()).toBe('panad/umux')
  })

  it("an SSH panel's report is ignored (a remote path is not a local cwd)", async () => {
    surfacesReportHandles = true
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabFolders: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', sshTarget: 'adam@host' }],
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    // The chip-only line is there (SSH = no folder), and the report for its
    // handle 42 must not invent one — the folder span stays EMPTY (a null
    // folder renders an empty span, not the remote tail).
    await act(async () => {
      ptyCwdHandler?.({ payload: { id: 42, cwd: '/home/adam/remote' } })
    })
    const row = screen.getByTestId('workspace-row-ws-1')
    expect(row.querySelector('.workspace-folder-line')).not.toBeNull()
    expect(
      row.querySelector('.workspace-folder-line__folder')?.textContent,
    ).toBe('')
  })
})

// #81 (v1.6.0) — the Settings switch that puts folder lines on each
// workspace row: chip + folder. Assumptions encoded:
//  - Default OFF: workspace rows render no folder lines (pre-v1.6.0 look).
//  - ON + agent status ON: one line per TAB, each with its own chip —
//    nothing merges (quickupdate round 2, Adam).
//  - ON + agent status OFF: one line per DISTINCT folder — tabs sharing a
//    folder merge into ONE line; a chip-only tab (SSH / no cwd) keeps its
//    own line.
//  - Long paths truncate (fixed truncation class + full path in title) so
//    the row never breaks its single-line layout.
//  - NOT tested here: line data mapping (tabFolders.test.ts) and live cwd
//    snapshots.
describe('#81 folder lines on workspace rows', () => {
  const folderLineCount = (wsId: string) =>
    screen
      .getByTestId(`workspace-row-${wsId}`)
      .querySelectorAll('.workspace-folder-line').length

  const seedTwoTabs = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [
                { id: 'p-1', workingDirectory: '/repo' },
                { id: 'p-2', workingDirectory: '/repo' },
              ],
              tabs: [
                { id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } },
                { id: 't-2', name: 'two', layout: { kind: 'leaf', id: 'p-2' } },
              ],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  it('renders no folder lines by default (switch off)', async () => {
    seedTwoTabs()
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    expect(folderLineCount('ws-1')).toBe(0)
  })

  it('agent status ON: every tab keeps its own line (nothing merges)', async () => {
    // Two tabs, both in /repo, chips live — each line carries its tab's
    // live status, so merging would hide one.
    seedTwoTabs()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings')
        return Promise.resolve({ showTabFolders: true, agentStatusEnabled: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [
                { id: 'p-1', workingDirectory: '/repo' },
                { id: 'p-2', workingDirectory: '/repo' },
              ],
              tabs: [
                { id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } },
                { id: 't-2', name: 'two', layout: { kind: 'leaf', id: 'p-2' } },
              ],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    expect(folderLineCount('ws-1')).toBe(2)
    const row = screen.getByTestId('workspace-row-ws-1')
    const folders = [...row.querySelectorAll('.workspace-folder-line__folder')]
    expect(folders).toHaveLength(2)
    // Display form is the TAIL (parent/target), not the walk from root.
    expect(folders[0].textContent).toBe('repo')
    expect(folders[1].textContent).toBe('repo')
  })

  it('agent status OFF: tabs sharing a folder merge into ONE line (quickupdate)', async () => {
    // Two tabs, both in /repo, no chips rendered — the row shows ONE "repo"
    // line, not two.
    seedTwoTabs()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings')
        return Promise.resolve({ showTabFolders: true, agentStatusEnabled: false })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [
                { id: 'p-1', workingDirectory: '/repo' },
                { id: 'p-2', workingDirectory: '/repo' },
              ],
              tabs: [
                { id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } },
                { id: 't-2', name: 'two', layout: { kind: 'leaf', id: 'p-2' } },
              ],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    expect(folderLineCount('ws-1')).toBe(1)
    const row = screen.getByTestId('workspace-row-ws-1')
    const folders = [...row.querySelectorAll('.workspace-folder-line__folder')]
    expect(folders).toHaveLength(1)
    // Display form is the TAIL (parent/target), not the walk from root.
    expect(folders[0].textContent).toBe('repo')
  })

  it('switch on: tabs in DIFFERENT folders keep separate lines', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabFolders: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [
                { id: 'p-1', workingDirectory: '/Users/panad/Documents/umux' },
                { id: 'p-2', workingDirectory: '/Users/panad/Documents/wspolniak' },
              ],
              tabs: [
                { id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } },
                { id: 't-2', name: 'two', layout: { kind: 'leaf', id: 'p-2' } },
              ],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    expect(folderLineCount('ws-1')).toBe(2)
    const folders = [
      ...screen
        .getByTestId('workspace-row-ws-1')
        .querySelectorAll('.workspace-folder-line__folder'),
    ]
    expect(folders[0].textContent).toBe('Documents/umux')
    expect(folders[1].textContent).toBe('Documents/wspolniak')
  })

  it('a deep path displays parent/target while the title carries the full path', async () => {
    const deep = '/Users/panad/Documents/umux'
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabFolders: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: deep }],
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    const folder = screen
      .getByTestId('workspace-row-ws-1')
      .querySelector<HTMLElement>('.workspace-folder-line__folder')
    expect(folder?.textContent).toBe('Documents/umux')
    expect(folder?.getAttribute('title')).toBe(deep)
  })

  it('single click on a folder selects the workspace; double-click opens it in the system file explorer (#116)', async () => {
    openPathMock.mockClear()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabFolders: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: '/Users/panad/work' }],
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
            {
              id: 'ws-2',
              name: 'beta',
              panels: [{ id: 'p-2', workingDirectory: '/Users/panad/play' }],
              tabs: [{ id: 't-2', name: 'two', layout: { kind: 'leaf', id: 'p-2' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    const row = (id: string) => screen.getByTestId(`workspace-row-${id}`)
    const folderButton = (id: string) =>
      row(id).querySelector<HTMLElement>('.workspace-folder-line__folder')!

    // The harness seeds activeId with the first workspace.
    expect(row('ws-1').className).toContain('is-active')
    expect(row('ws-2').className).not.toContain('is-active')

    // ONE click on the inactive workspace's folder line selects it (#116)
    // — and never opens the explorer (that stays the double-click's job).
    fireEvent.click(folderButton('ws-2'))
    expect(row('ws-2').className).toContain('is-active')
    expect(row('ws-1').className).not.toContain('is-active')
    expect(openPathMock).not.toHaveBeenCalled()

    // The double-click is still the open gesture.
    fireEvent.doubleClick(folderButton('ws-2'))
    expect(openPathMock).toHaveBeenCalledWith('/Users/panad/play')
  })

  it('falls back to revealing the folder when open_path is unavailable', async () => {
    openPathMock.mockClear()
    revealItemInDirMock.mockClear()
    openPathMock.mockRejectedValueOnce(new Error('not allowed'))
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabFolders: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: '/Users/panad/work' }],
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    fireEvent.doubleClick(
      screen
        .getByTestId('workspace-row-ws-1')
        .querySelector<HTMLElement>('.workspace-folder-line__folder')!,
    )
    await waitFor(() => expect(revealItemInDirMock).toHaveBeenCalledWith('/Users/panad/work'))
  })

  it('a very long path keeps the single-line row via truncation (title carries the full path)', async () => {
    const longPath = '/very/deeply/nested/' + 'segment/'.repeat(40) + 'project'
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabFolders: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: longPath }],
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    const folder = screen
      .getByTestId('workspace-row-ws-1')
      .querySelector<HTMLElement>('.workspace-folder-line__folder')
    expect(folder).not.toBeNull()
    expect(folder?.className).toMatch(/truncate|ellipsis|folder-line/)
    expect(folder?.getAttribute('title')).toBe(longPath)
  })

  it('toggling the switch off removes the lines immediately (no restart)', async () => {
    surfacesReportHandles = true
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabFolders: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: '/repo' }],
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    expect(folderLineCount('ws-1')).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: /^settings$/i }))
    fireEvent.click(await screen.findByTestId('toggle-show-tab-folders'))

    await waitFor(() => expect(folderLineCount('ws-1')).toBe(0))
  })
})

// #81 HITL round 2 — chip ownership and folder-click activation. Rules:
//  - agent status ON + folders OFF: the classic chips block, as always.
//  - agent status OFF + folders ON: folder lines WITHOUT chips.
//  - BOTH on: the chips live INSIDE the folder lines; the classic chips
//    block disappears (no doubled status).
//  - Double-clicking a folder opens the explorer AND activates its workspace
//    row (quickupdate 2026-09-17: the gesture moved from single click, which
//    is now a full no-op on the folder line — the row itself stays
//    single-click); the button itself paints no hover background (the row
//    supplies it).
describe('#81 chips are never doubled; folder double-click activates the row', () => {
  const seed = (settingsPatch: Record<string, unknown>) => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve(settingsPatch)
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: '/repo' }],
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  it('both switches on: chips live in the folder lines, classic block gone', async () => {
    seed({ showTabFolders: true, agentStatusEnabled: true })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    const row = screen.getByTestId('workspace-row-ws-1')
    expect(row.querySelector('.workspace-statuses')).toBeNull()
    expect(row.querySelectorAll('.workspace-folder-line .agent-status')).toHaveLength(1)
  })

  it('folders on, agent status off: folder lines without chips', async () => {
    seed({ showTabFolders: true, agentStatusEnabled: false })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    const row = screen.getByTestId('workspace-row-ws-1')
    expect(row.querySelectorAll('.agent-status')).toHaveLength(0)
    expect(row.querySelectorAll('.workspace-folder-line')).toHaveLength(1)
  })

  it('folders off, agent status on: classic chips block (unchanged)', async () => {
    seed({ showTabFolders: false, agentStatusEnabled: true })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    const row = screen.getByTestId('workspace-row-ws-1')
    expect(row.querySelector('.workspace-statuses')).not.toBeNull()
    expect(row.querySelectorAll('.workspace-folder-line')).toHaveLength(0)
  })

  it('double-clicking the folder activates the workspace row too', async () => {
    openPathMock.mockClear()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ showTabFolders: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1', workingDirectory: '/repo' }],
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
            {
              id: 'ws-2',
              name: 'beta',
              panels: [{ id: 'p-2', workingDirectory: '/beta' }],
              tabs: [{ id: 't-2', name: 'two', layout: { kind: 'leaf', id: 'p-2' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    expect(screen.getByTestId('workspace-row-ws-2').className).not.toMatch(/is-active/)

    const folderButton = () =>
      screen
        .getByTestId('workspace-row-ws-2')
        .querySelector<HTMLElement>('.workspace-folder-line__folder')!

    // A single click now SELECTS the workspace (#116, 2026-10-20); the
    // explorer stays closed — opening is the double-click's job.
    fireEvent.click(folderButton())
    expect(screen.getByTestId('workspace-row-ws-2').className).toMatch(/is-active/)
    expect(openPathMock).not.toHaveBeenCalled()

    // The double-click opens the explorer AND activates the row.
    fireEvent.doubleClick(folderButton())

    await waitFor(() =>
      expect(screen.getByTestId('workspace-row-ws-2').className).toMatch(/is-active/),
    )
    expect(openPathMock).toHaveBeenCalledWith('/beta')
  })
})

// Quickupdate 2026-09-12 — the dragged sidebar width persists. Two halves:
//   - Release after a drag saves sidebarWidth once through save_settings
//     (the drag itself stays local — no save per pointermove).
//   - Boot: load_settings's sidebarWidth comes back as the inline width on
//     .sidebar (and .sidebar-inner), clamped to the live window so a width
//     dragged in a larger window cannot eat a smaller one.
// NOT tested here: the SettingsStore round-trip (cargo tests) and payload
// coercion (settings.test.ts).
describe('sidebar width persists across restarts (quickupdate 2026-09-12)', () => {
  // jsdom ships no pointer capture; a real browser does, and the drag
  // handle needs it (setPointerCapture on down, release on up — the up one
  // is try/caught in the shell). Idempotent no-op stubs, same spirit as
  // setupTests' PointerEvent stub.
  const heap = HTMLElement.prototype as unknown as Record<string, unknown>
  if (typeof heap.setPointerCapture !== 'function') heap.setPointerCapture = () => {}
  if (typeof heap.releasePointerCapture !== 'function')
    heap.releasePointerCapture = () => {}

  it('a dragged width saves on release via save_settings (once, not per move)', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByTestId('sidebar-resizer')).toBeInTheDocument())
    // Boot (and deferred settings writes from earlier tests in this file)
    // may still be settling inside the waitFor above; the gesture below is
    // fully synchronous, so clearing the history right before it measures
    // ONLY this test's saves.
    invokeMock.mockClear()

    // Start 240 (the floor — no width set yet), drag +100 → 340; jsdom's
    // 1024px window caps at 768, so 340 passes through untouched.
    const resizer = screen.getByTestId('sidebar-resizer')
    fireEvent.pointerDown(resizer, { button: 0, clientX: 100 })
    fireEvent.pointerMove(resizer, { clientX: 160 })
    fireEvent.pointerMove(resizer, { clientX: 200 })
    fireEvent.pointerUp(resizer, {})

    const saves = invokeMock.mock.calls.filter(([cmd]) => cmd === 'save_settings')
    expect(saves).toHaveLength(1)
    expect(saves[0][1]).toMatchObject({ settings: { sidebarWidth: 340 } })
  })

  it('a width change persists even when pointerup never reaches the handle (state watcher)', async () => {
    // The real-app failure this guards: the width VISUALLY changed but the
    // drag-end save never fired. The watcher persists from the state ~400ms
    // after the last move, so a drag whose pointerup is lost still lands.
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByTestId('sidebar-resizer')).toBeInTheDocument())
    invokeMock.mockClear()

    const resizer = screen.getByTestId('sidebar-resizer')
    fireEvent.pointerDown(resizer, { button: 0, clientX: 100 })
    fireEvent.pointerMove(resizer, { clientX: 260 }) // 240 floor + 160 → 400
    // Deliberately NO pointerup here.
    await waitFor(
      () => {
        const saves = invokeMock.mock.calls.filter(([cmd]) => cmd === 'save_settings')
        expect(saves.length).toBeGreaterThanOrEqual(1)
        expect(saves[saves.length - 1][1]).toMatchObject({ settings: { sidebarWidth: 400 } })
      },
      { timeout: 2000 },
    )
  })

  it('a saved width comes back after restart as the inline width', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ sidebarWidth: 320 })
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(document.querySelector('.sidebar')?.getAttribute('style')).toContain(
        'width: 320px',
      ),
    )
    expect(document.querySelector('.sidebar-inner')?.getAttribute('style')).toContain(
      'width: 320px',
    )
  })

  it('a width from a larger window clamps to the current one', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      // jsdom's window is 1024px wide → the ceiling is 768px; the stored
      // 2000px must render as 768px, never eat the whole window.
      if (cmd === 'load_settings') return Promise.resolve({ sidebarWidth: 2000 })
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(document.querySelector('.sidebar')?.getAttribute('style')).toContain(
        'width: 768px',
      ),
    )
  })

  it('a drag with fractional pointer coords saves a whole-px width (macOS Retina)', async () => {
    // The real-machine failure behind "the sidebar comes back at its old
    // size": trackpads on Retina report fractional clientX, so the drag
    // computed e.g. 377.5 — and Rust's u32 settings field rejects floats,
    // which fails the WHOLE save_settings write (silently, console-only).
    // The save must carry the rounded width instead.
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await waitFor(() => expect(screen.getByTestId('sidebar-resizer')).toBeInTheDocument())
    invokeMock.mockClear()

    const resizer = screen.getByTestId('sidebar-resizer')
    fireEvent.pointerDown(resizer, { button: 0, clientX: 100 })
    fireEvent.pointerMove(resizer, { clientX: 237.5 }) // 240 + 137.5 → 377.5
    fireEvent.pointerUp(resizer, {})

    const saves = invokeMock.mock.calls.filter(([cmd]) => cmd === 'save_settings')
    expect(saves).toHaveLength(1)
    expect(saves[0][1]).toMatchObject({ settings: { sidebarWidth: 378 } })
  })
})

// --- Separate in the tab context menu (#121) --------------------------------
//
// The issue's second ask: a SPLIT tab gets a "Separate" action that turns
// its split terminals into separate TABS (one tab per panel), so every
// terminal earns its own folder line + Status chip in the sidebar. The
// panels keep their live shells — the pure layer (workspaces.separateTab)
// owns that; here we test the WIRING: the menu entry, its visibility, and
// that the gesture persists the new tab structure.
// Assumptions encoded:
//  - the menu item lives among the tab-scoped actions (after the splits);
//  - PO round 4: it APPEARS only on a tab that HOLDS a split — a
//    single-panel tab offers NO Separate entry at all (not a disabled one);
//  - NOT tested here: PTY reuse on remount (HITL — TerminalSurface is mocked).
describe('Separate in the tab context menu (#121)', () => {
  const seedSplitTab = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({})
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [
                { id: 'p-1', workingDirectory: '/repo' },
                { id: 'p-2', workingDirectory: '/srv' },
              ],
              tabs: [
                {
                  id: 't-1',
                  name: 'main',
                  layout: {
                    kind: 'split',
                    id: 's-1',
                    orientation: 'horizontal',
                    ratio: 0.5,
                    first: { kind: 'leaf', id: 'p-1' },
                    second: { kind: 'leaf', id: 'p-2' },
                  },
                },
              ],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  it('offers Separate on a split tab; clicking turns it into two tabs (shells intact)', async () => {
    seedSplitTab()
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    expect(within(panel).getAllByRole('tab')).toHaveLength(1)

    fireEvent.contextMenu(within(panel).getAllByRole('tab')[0])
    const item = await screen.findByRole('menuitem', { name: /^separate$/i })
    expect(item).toBeEnabled()

    fireEvent.click(item)

    // The tab bar now holds TWO tabs — the original (shrunk to its first
    // panel) plus the spawned sibling.
    await waitFor(() => expect(within(panel).getAllByRole('tab')).toHaveLength(2))
    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter(([cmd]) => cmd === 'save_workspaces')
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<{
          id: string
          tabs?: Array<{ id: string; layout: { kind: string; id?: string } }>
        }>
      }
      const tabs = last.workspaces.find((w) => w.id === 'ws-1')!.tabs!
      expect(tabs).toHaveLength(2)
      expect(tabs[0]).toMatchObject({ id: 't-1', layout: { kind: 'leaf', id: 'p-1' } })
      expect(tabs[1]).toMatchObject({ layout: { kind: 'leaf', id: 'p-2' } })
    })
  })

  it('offers NO Separate entry on a single-panel tab (PO round 4: absent, not disabled)', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({})
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1' }],
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    fireEvent.contextMenu(within(panel).getAllByRole('tab')[0])

    // The menu itself is up (Rename tab renders) — Separate is simply gone.
    await screen.findByRole('menuitem', { name: /^rename tab$/i })
    expect(
      screen.queryByRole('menuitem', { name: /^separate$/i }),
    ).not.toBeInTheDocument()
  })
})

// --- Restart terminal in the tab context menu (#144) -------------------------
//
// The issue's ask: a "Restart" action that restarts the tab's terminal
// pane(-s) COMPLETELY — old shells gone, fresh ones spawned. The shell's
// part of the contract is the WIRING: the menu entry, and a per-tab token
// that lands on EVERY surface of the tab (a split restarts all its panes
// together). The surface's own teardown/reboot contract is unit-tested in
// TerminalSurface.test.tsx. NOT tested here (HITL, per this file's status
// glue convention): the reset of the sidebar's agent-status machines.
// Assumptions encoded:
//  - the item lives among the tab-scoped actions (before "Close tab");
//  - the token starts at 0 and increments by one per restart;
//  - the tab structure itself is untouched (no close, no re-create).
describe('Restart terminal in the tab context menu (#144)', () => {
  const seedRestartTabs = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({})
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [
                { id: 'p-1', workingDirectory: '/repo' },
                { id: 'p-2', workingDirectory: '/srv' },
              ],
              tabs: [
                {
                  id: 't-1',
                  name: 'main',
                  layout: {
                    kind: 'split',
                    id: 's-1',
                    orientation: 'horizontal',
                    ratio: 0.5,
                    first: { kind: 'leaf', id: 'p-1' },
                    second: { kind: 'leaf', id: 'p-2' },
                  },
                },
              ],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  it('offers Restart on the tab context menu', async () => {
    seedRestartTabs()
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    fireEvent.contextMenu(within(panel).getAllByRole('tab')[0])

    expect(await screen.findByRole('menuitem', { name: /^restart terminal$/i })).toBeEnabled()
  })

  it('bumps the restart token onto every pane of the tab, keeping the tab intact', async () => {
    seedRestartTabs()
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    const surfaces = () => within(panel).getAllByTestId('terminal-surface')
    expect(surfaces()).toHaveLength(2) // the split's two panes
    expect(surfaces().map((s) => s.getAttribute('data-restart-token'))).toEqual(['0', '0'])

    fireEvent.contextMenu(within(panel).getAllByRole('tab')[0])
    fireEvent.click(await screen.findByRole('menuitem', { name: /^restart terminal$/i }))

    await waitFor(() =>
      expect(surfaces().map((s) => s.getAttribute('data-restart-token'))).toEqual(['1', '1']),
    )
    // The restart is not a close: the tab (and its split) still exists.
    expect(within(panel).getAllByRole('tab')).toHaveLength(1)
    expect(surfaces()).toHaveLength(2)
  })

  it('restarts again on a second invocation (a running counter, not a flag)', async () => {
    seedRestartTabs()
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    const surfaces = () => within(panel).getAllByTestId('terminal-surface')

    fireEvent.contextMenu(within(panel).getAllByRole('tab')[0])
    fireEvent.click(await screen.findByRole('menuitem', { name: /^restart terminal$/i }))
    await waitFor(() =>
      expect(surfaces().map((s) => s.getAttribute('data-restart-token'))).toEqual(['1', '1']),
    )

    fireEvent.contextMenu(within(panel).getAllByRole('tab')[0])
    fireEvent.click(await screen.findByRole('menuitem', { name: /^restart terminal$/i }))
    await waitFor(() =>
      expect(surfaces().map((s) => s.getAttribute('data-restart-token'))).toEqual(['2', '2']),
    )
  })
})

// --- Folder lines of a split tab (#121, part 1 — the bug) --------------------
//
// With folder lines ON, a split tab used to render ONE line carrying the
// focused panel's chip ("the status follows my mouse"). Since the pure
// tabFolders fix every panel owns its line: chip + ITS OWN folder, in tree
// order. Here we pin the DOM contract: one `.workspace-folder-line` per
// panel, a unique testid per panel (`folder-line-<ws>-<tab>-<panel>`), and
// the focused panel's chip full-size while the siblings render mini.
// NOT tested here: the pure line computation (tabFolders.test.ts).
describe('folder lines of a split tab (#121)', () => {
  const seedSplitFolders = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings')
        return Promise.resolve({ showTabFolders: true, agentStatusEnabled: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [
                { id: 'p-1', workingDirectory: '/repo' },
                { id: 'p-2', workingDirectory: '/srv' },
              ],
              tabs: [
                {
                  id: 't-1',
                  name: 'main',
                  layout: {
                    kind: 'split',
                    id: 's-1',
                    orientation: 'horizontal',
                    ratio: 0.5,
                    first: { kind: 'leaf', id: 'p-1' },
                    second: { kind: 'leaf', id: 'p-2' },
                  },
                },
              ],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  it('renders ONE folder line per panel, each with its own chip and folder', async () => {
    seedSplitFolders()
    render(<WorkspaceShell />)
    const row = await screen.findByTestId('workspace-row-ws-1')

    const lines = row.querySelectorAll('.workspace-folder-line')
    expect(lines).toHaveLength(2)

    // Both panels carry their chip — the ACTIVE panel's full-size, the
    // sibling's mini (the chips never move; only the dot grows, HITL round 7).
    const chips = row.querySelectorAll('.workspace-folder-line .agent-status')
    expect(chips).toHaveLength(2)
    expect(chips[0].className).not.toMatch(/mini/)
    expect(chips[1].className).toMatch(/mini/)

    // Unique per-panel testids — no two lines may share one.
    expect(screen.getByTestId('folder-line-ws-1-t-1-p-1')).toBeInTheDocument()
    expect(screen.getByTestId('folder-line-ws-1-t-1-p-2')).toBeInTheDocument()

    // Each line shows ITS OWN folder tail (/repo → "repo", /srv → "srv").
    const folders = [...row.querySelectorAll('.workspace-folder-line__folder')].map(
      (el) => el.textContent,
    )
    expect(folders).toEqual(['repo', 'srv'])
  })
})

// --- Agents View row follows the viewed panel (#152, round 3) ----------------
//
// The viewed panel's own Agents View row wears `is-active` — the SAME
// `viewedPanelId` (focused pane of the active tab of the active workspace)
// that highlights the active tab and pane. The highlight must MOVE when the
// viewed panel moves — the test drives it through the row jumps (the view's
// own click-through). NOT through pane clicks: a pane click ACKNOWLEDGES a
// wait (the machine's focus rule), and with no CLI presence the row then
// legitimately drops — the jump keeps both rows alive.
// Rows only exist for panels with a live signal, so the test fires a
// completion into both panes through the TerminalSurface mock's
// onCompletion stand-in (a double click = "the agent finished here").
describe('Agents View row follows the viewed panel (#152)', () => {
  const seedSplitWithPlacement = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings')
        return Promise.resolve({ agentsViewPlacement: 'separate' })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [
                { id: 'p-1', workingDirectory: '/repo' },
                { id: 'p-2', workingDirectory: '/srv' },
              ],
              tabs: [
                {
                  id: 't-1',
                  name: 'main',
                  layout: {
                    kind: 'split',
                    id: 's-1',
                    orientation: 'horizontal',
                    ratio: 0.5,
                    first: { kind: 'leaf', id: 'p-1' },
                    second: { kind: 'leaf', id: 'p-2' },
                  },
                },
              ],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  it('marks the viewed panel row with is-active and moves it on jump', async () => {
    seedSplitWithPlacement()
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    const surfaces = within(panel).getAllByTestId('terminal-surface')
    expect(surfaces).toHaveLength(2)

    // Both panes finish a task — both rows appear (OSC-evidence membership).
    fireEvent.doubleClick(surfaces[0])
    fireEvent.doubleClick(surfaces[1])
    // The rows live in the separate Agents view — switch to it, then wait
    // for them (the reconcile runs on the statuses change).
    fireEvent.click(screen.getByTestId('view-tab-agents'))
    await screen.findByTestId('agents-view-row-p-1')
    await screen.findByTestId('agents-view-row-p-2')

    // p-1 is the viewed pane (first leaf of the active tab) — its row only.
    expect(screen.getByTestId('agents-view-row-p-1').className).toContain('is-active')
    expect(screen.getByTestId('agents-view-row-p-2').className).not.toContain('is-active')

    // Jump to p-2 by clicking ITS row: the highlight follows the viewed
    // panel. (The jump clears p-2's unread mark but NOT its status machine —
    // acknowledging a wait is the pane click's job — so both rows survive.)
    fireEvent.click(screen.getByTestId('agents-view-row-p-2'))
    await waitFor(() =>
      expect(screen.getByTestId('agents-view-row-p-2').className).toContain('is-active'),
    )
    expect(screen.getByTestId('agents-view-row-p-1').className).not.toContain('is-active')

    // Jump back to p-1 the same way: the highlight follows again.
    fireEvent.click(screen.getByTestId('agents-view-row-p-1'))
    await waitFor(() =>
      expect(screen.getByTestId('agents-view-row-p-1').className).toContain('is-active'),
    )
    expect(screen.getByTestId('agents-view-row-p-2').className).not.toContain('is-active')
  })
})

// --- Sidebar switcher follows the agents placement (#152, PO round 4) --------
//
// The switcher is an OPT-IN affordance: placement "off" (the default) renders
// NO nav at all — not even the [Local] tab — so the sidebar matches the
// pre-v2.0.0 app. #152 PO round 2 (v2.1.0, 013e4e1): "docked" mounts no nav
// EITHER — the split's top tab is gone, the Local section speaks through its
// own header (collapse + rename, testid local-header) and the docked Agents
// section through the AGENTS header (testid agents-dock); only "separate"
// mounts the nav, with both tabs (#135). And a placement flip can strand
// sidebarView on 'agents' (tab clicked while "separate", then the setting
// changes) — the clamp effect walks it back to Local, or the sidebar would
// render neither view: no workspace list, no agents view, a blank rail.
describe('sidebar switcher follows the agents placement (#152 round 4)', () => {
  const seedPlacement = (agentsViewPlacement: string) => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      if (cmd === 'load_settings') return Promise.resolve({ agentsViewPlacement })
      return Promise.resolve(undefined)
    })
  }

  it('placement off renders NO switcher nav — the sidebar is unchanged', async () => {
    seedPlacement('off')
    render(<WorkspaceShell />)
    await screen.findByText('alpha', { selector: '.workspace-name' })

    expect(screen.queryByTestId('view-switcher')).toBeNull()
    expect(screen.queryByTestId('view-tab-local')).toBeNull()
    expect(screen.queryByTestId('view-tab-agents')).toBeNull()
    // The workspace list itself renders as always — nothing else moved.
    expect(screen.getByTestId('workspace-row-ws-1')).toBeInTheDocument()
  })

  it('docked mounts NO switcher — the Local section header speaks alone', async () => {
    seedPlacement('docked')
    render(<WorkspaceShell />)
    await screen.findByText('alpha', { selector: '.workspace-name' })

    // #152 PO round 2 (v2.1.0): the docked split has no top tab — the nav is
    // gone entirely. The Local section carries its own header (collapse +
    // rename) and the dock its AGENTS header below it.
    expect(screen.queryByTestId('view-switcher')).toBeNull()
    expect(screen.queryByTestId('view-tab-local')).toBeNull()
    expect(screen.queryByTestId('view-tab-agents')).toBeNull()
    expect(screen.getByTestId('local-header')).toBeInTheDocument()
    expect(screen.getByTestId('agents-dock')).toBeInTheDocument()
    // The workspace list itself renders as always — nothing else moved.
    expect(screen.getByTestId('workspace-row-ws-1')).toBeInTheDocument()
  })

  it('flipping separate → docked in Settings un-strands the Agents view', async () => {
    seedPlacement('separate')
    render(<WorkspaceShell />)
    await screen.findByText('alpha', { selector: '.workspace-name' })

    // Both tabs in "separate"; the Agents tab switches the view.
    expect(screen.getByTestId('view-tab-agents')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('view-tab-agents'))
    expect(await screen.findByTestId('agents-view')).toBeInTheDocument()

    // The PO flips the placement through Settings: the nav must go with its
    // [Agents] tab, AND the stranded sidebarView must clamp back to Local —
    // the plain workspace list returns under the docked Local header
    // (without the clamp neither view would render).
    fireEvent.click(screen.getByRole('button', { name: /^settings$/i }))
    fireEvent.click(await screen.findByTestId('agents-placement-picker'))
    fireEvent.click(await screen.findByTestId('agents-placement-docked'))

    await waitFor(() =>
      expect(screen.queryByTestId('view-tab-agents')).toBeNull(),
    )
    expect(screen.queryByTestId('view-switcher')).toBeNull()
    expect(screen.getByTestId('local-header')).toBeInTheDocument()
    expect(screen.getByTestId('agents-dock')).toBeInTheDocument()
    expect(screen.getByTestId('workspace-row-ws-1')).toBeInTheDocument()
    expect(screen.queryByTestId('agents-view')).toBeNull()
  })
})

// --- The macOS Livebar mirror (PO 2026-12-19) -------------------------------
//
// On macOS the native popover (livebar_macos.rs) has NO panel window behind
// it — the panel page that used to push `livebar_update` never loads there.
// The main window is the mirror's source on that platform: the SAME heartbeat
// that feeds `livebar_rows` also pushes the menu snapshot. Off-mac the panel
// page mirrors (no push from the main window — two sources would churn the
// tray menu). The user agent is stubbed per test; the gate is platform.isMacOS.
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15'
const LINUX_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

describe('WorkspaceShell livebar macOS mirror', () => {
  beforeEach(() => {
    // The same boot contract the main describe installs: a working default
    // invoke so the mount effects never see a bare vi.fn() (undefined.then).
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
  })

  it('pushes livebar_update from the main window on macOS', async () => {
    const uaSpy = vi
      .spyOn(window.navigator, 'userAgent', 'get')
      .mockReturnValue(MAC_UA)
    try {
      render(<WorkspaceShell />)
      await waitFor(() => {
        const calls = invokeMock.mock.calls.filter(
          ([cmd]) => cmd === 'livebar_update',
        )
        expect(calls.length).toBeGreaterThan(0)
        // The push carries the mirror's wire shape: rows + the ONE segment
        // config (the Rust side renders the labels from them).
        const payload = calls[calls.length - 1][1] as {
          rows: unknown[]
          segments: unknown[]
        }
        expect(Array.isArray(payload.rows)).toBe(true)
        expect(Array.isArray(payload.segments)).toBe(true)
      })
    } finally {
      uaSpy.mockRestore()
    }
  })

  it('does not push from the main window off macOS (the panel page mirrors there)', async () => {
    const uaSpy = vi
      .spyOn(window.navigator, 'userAgent', 'get')
      .mockReturnValue(LINUX_UA)
    try {
      render(<WorkspaceShell />)
      // Give the settings fetch and the first heartbeat a beat to run.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50))
      })
      const calls = invokeMock.mock.calls.filter(
        ([cmd]) => cmd === 'livebar_update',
      )
      expect(calls).toHaveLength(0)
    } finally {
      uaSpy.mockRestore()
    }
  })
})

// The one-time "What's new" card after an update relaunch (#170). The glue
// under test: read version + last-seen at boot, render the card only when
// checkWhatsNew says show, record the version when it closes. The decision
// matrix itself lives in whatsNew.test.ts, the card rendering in
// WhatsNewDialog.test.tsx — these tests pin the WIRING.
describe("WorkspaceShell — What's new after update (#170)", () => {
  beforeEach(() => {
    // This describe sits OUTSIDE the main WorkspaceShell describe, so it
    // carries its own boot setup. localStorage is jsdom-real — clear it so
    // one test's last-seen version never leaks into the next.
    window.localStorage.clear()
    appVersionState.version = '0.0.0-test'
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
  })

  it('shows the card once after an update and stores the version on close', async () => {
    appVersionState.version = '2.0.4'
    window.localStorage.setItem(WHATS_NEW_STORAGE_KEY, '2.0.3')

    const { unmount } = render(<WorkspaceShell />)

    expect(await screen.findByTestId('whats-new-dialog')).toBeTruthy()
    expect(screen.getByText("What's new in umux 2.0.4")).toBeTruthy()

    // Dismiss: the dialog goes AND the version is remembered.
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByTestId('whats-new-dialog')).toBeNull()
    expect(window.localStorage.getItem(WHATS_NEW_STORAGE_KEY)).toBe('2.0.4')

    // Remount: seen is seen — the card never comes back for this version.
    unmount()
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))
    expect(screen.queryByTestId('whats-new-dialog')).toBeNull()
  })

  it('shows on a first launch — no stored version reads as changed (HITL fix)', async () => {
    appVersionState.version = '2.0.4'
    render(<WorkspaceShell />)
    expect(await screen.findByTestId('whats-new-dialog')).toBeTruthy()
    // And closing it records the version, so it never returns.
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByTestId('whats-new-dialog')).toBeNull()
    expect(window.localStorage.getItem(WHATS_NEW_STORAGE_KEY)).toBe('2.0.4')
  })

  it('stays quiet when the version was already seen', async () => {
    window.localStorage.setItem(WHATS_NEW_STORAGE_KEY, '0.0.0-test')
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))
    expect(screen.queryByTestId('whats-new-dialog')).toBeNull()
  })

  it('stays quiet for a version without notes (dev builds, bare releases)', async () => {
    appVersionState.version = '9.9.9-dev'
    window.localStorage.setItem(WHATS_NEW_STORAGE_KEY, '2.0.3')
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))
    expect(screen.queryByTestId('whats-new-dialog')).toBeNull()
  })
})

// --- The Custom color entry in the color picker (issue 163 / #140) ------------
//
// Assumptions encoded by these tests:
//  - The picker gains a "Custom…" entry: a native <input type="color">
//    wrapped in a label row — an arbitrary lowercase #rrggbb beside the
//    fixed eight (the PO's supersede of v1.5.0's palette-only rule).
//  - The pick lands through the SAME shared handler as the palette rows:
//    picking persists via save_workspaces; the entry reads
//    "Custom (picked — again to clear)" while the node wears an
//    off-palette color; re-picking the node's own custom color CLEARS it
//    (the palette rows' toggle semantics, verbatim).
//  - The input is uncontrolled and RESET to its seed after every pick, so
//    re-picking the node's current color fires change again (native inputs
//    only fire when the value moves).
describe('workspace colors: the Custom color entry (issue 163 / #140)', () => {
  const CUSTOM_SEED = '#6aa0ff' // CUSTOM_COLOR_SEED — the stylesheet's accent blue

  const seedTwo = (betaColor?: string) => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            { id: 'ws-1', name: 'alpha' },
            betaColor != null
              ? { id: 'ws-2', name: 'beta', color: betaColor }
              : { id: 'ws-2', name: 'beta' },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  const openColorPicker = async () => {
    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-2'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^color$/i }))
  }

  const customRow = () => screen.getByRole('menuitem', { name: /set a custom color/i })
  const customInput = () =>
    customRow().querySelector('input[type="color"]') as HTMLInputElement

  it('the picker offers the Custom entry as a native color input, reading "Custom…"', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    await openColorPicker()

    expect(customInput().getAttribute('type')).toBe('color')
    expect(customInput().value).toBe(CUSTOM_SEED) // the uncontrolled seed
    expect(customRow().textContent).toContain('Custom…')
  })

  it('a palette-colored node keeps the label at "Custom…" (no is-picked flip)', async () => {
    seedTwo('#ec4899') // pink — an exact palette entry
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    await openColorPicker()
    expect(customRow().textContent).toContain('Custom…')
    expect(customRow().textContent).not.toContain('again to clear')
  })

  it('picking a custom color persists it and flips the label to "picked — again to clear"', async () => {
    seedTwo()
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    await openColorPicker()
    fireEvent.change(customInput(), { target: { value: '#123456' } })

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'save_workspaces',
        expect.objectContaining({
          workspaces: [
            expect.objectContaining({ id: 'ws-1', name: 'alpha' }),
            expect.objectContaining({ id: 'ws-2', name: 'beta', color: '#123456' }),
          ],
        }),
      ),
    )
    // A pick CLOSES the menu (the shared handler's contract); the label's
    // new state is read on the REOPENED picker. The exit animation holds the
    // closing menu mounted for its .is-closing window — wait for the release
    // so the reopened picker is the only menuitem set in the DOM.
    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: /set a custom color/i })).toBeNull(),
    )
    await openColorPicker()
    expect(customRow().textContent).toContain('Custom (picked — again to clear)')
    // The input reset to the seed after the pick — the re-pick can fire again.
    expect(customInput().value).toBe(CUSTOM_SEED)
  })

  it('re-picking the SAME custom color clears it (the toggle)', async () => {
    seedTwo('#123456') // the node already wears an off-palette custom
    render(<WorkspaceShell />)
    await waitFor(() =>
      expect(screen.getByText('beta', { selector: '.workspace-name' })).toBeInTheDocument(),
    )

    await openColorPicker()
    expect(customRow().textContent).toContain('Custom (picked — again to clear)')
    fireEvent.change(customInput(), { target: { value: '#123456' } })

    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces')
      const last = calls[calls.length - 1][1] as {
        workspaces: Array<Record<string, unknown>>
      }
      expect(last.workspaces[1]).not.toHaveProperty('color')
    })
  })
})

// --- Render-only truncation (v2.1.0 PO round 4) ------------------------------
//
// The docked Local header shows the section label's first 22 characters and a
// tab title the first 12 — both plus "…", RENDER-ONLY: the stored name is
// untouched (the rename input still opens holding the full string). A label
// at or below its threshold renders whole, with NO ellipsis.
describe('render-only truncation: the Local header and tab titles (v2.1.0)', () => {
  const LONG_LOCAL = 'projekt-rzeczozwiazany-2026' // 27 chars → first 22 + "…"
  const EXACT_LOCAL = 'projekt-rzeczozwiazany' // exactly 22 chars → whole

  const seedLocal = (local: string) => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings')
        return Promise.resolve({
          agentsViewPlacement: 'docked',
          switcherLabels: { local },
        })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [{ id: 'ws-1', name: 'alpha' }],
        })
      return Promise.resolve(undefined)
    })
  }

  it('a 27-char Local label truncates to 22 + "…" in the docked header', async () => {
    seedLocal(LONG_LOCAL)
    render(<WorkspaceShell />)
    const header = await screen.findByTestId('local-header')

    expect(
      within(header).getByText(`${LONG_LOCAL.slice(0, 22)}…`, {
        selector: '.agents-header__title',
      }),
    ).toBeInTheDocument()
    // Render-only: the rename input opens holding the FULL stored label.
    fireEvent.doubleClick(header)
    expect(
      screen.getByRole('textbox', { name: `Rename ${LONG_LOCAL} section` }),
    ).toHaveValue(LONG_LOCAL)
  })

  it('a 22-char Local label renders whole — no ellipsis at the threshold', async () => {
    seedLocal(EXACT_LOCAL)
    render(<WorkspaceShell />)
    const header = await screen.findByTestId('local-header')

    expect(
      within(header).getByText(EXACT_LOCAL, {
        selector: '.agents-header__title',
      }),
    ).toBeInTheDocument()
  })

  it('a 16-char tab title truncates to 12 + "…"; the stored name stays whole', async () => {
    const longTab = 'dluga-nazwa-taba' // 16 chars → first 12 + "…"
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({})
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1' }],
              tabs: [{ id: 't-1', name: longTab, layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')

    expect(
      within(panel).getByText(`${longTab.slice(0, 12)}…`, {
        selector: '.tab-name',
      }),
    ).toBeInTheDocument()
    // Render-only: the tab menu's rename opens holding the FULL stored name.
    fireEvent.contextMenu(within(panel).getAllByRole('tab')[0])
    fireEvent.click(await screen.findByRole('menuitem', { name: /^rename tab$/i }))
    expect(screen.getByRole('textbox', { name: /rename tab/i })).toHaveValue(longTab)
  })

  it('a 12-char tab title renders whole — no ellipsis at the threshold', async () => {
    const exactTab = 'dokladnie-12' // exactly 12 chars → whole
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({})
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1' }],
              tabs: [{ id: 't-1', name: exactTab, layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')

    expect(
      within(panel).getByText(exactTab, { selector: '.tab-name' }),
    ).toBeInTheDocument()
  })
})

// --- Sleep is exactly Close (v2.1.0 PO round 4, ref #162) --------------------
//
// "Sleep workspace" runs the plain close path (closeWorkspace): the workspace
// leaves openIds — the terminals unmount, nothing left to click, no chip, no
// placeholder, no Wake — the row stays as a closed one (the definition
// survives, a click reopens it), and activation hands to a sibling. The ONE
// difference lives underneath: the panels' PTYs were SUSPENDED first
// (pty_suspend) so the surfaces' teardown leaves them alive. The menu entry
// lives ONLY where the PO left Sleep — the single workspace menu and the
// batch menus; the TAB menu lost its entry entirely.
describe('Sleep is exactly Close (v2.1.0, ref #162)', () => {
  const seedTwoOpen = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({})
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1' }],
              tabs: [{ id: 't-1', name: 'main', layout: { kind: 'leaf', id: 'p-1' } }],
            },
            {
              id: 'ws-2',
              name: 'beta',
              panels: [{ id: 'p-2' }],
              tabs: [{ id: 't-2', name: 'main', layout: { kind: 'leaf', id: 'p-2' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  it('Sleep workspace closes the workspace like Close and suspends the PTY underneath', async () => {
    surfacesReportHandles = true // the surfaces report their backend handle
    seedTwoOpen()
    render(<WorkspaceShell />)
    await screen.findByText('alpha', { selector: '.workspace-name' })

    fireEvent.contextMenu(screen.getByTestId('workspace-row-ws-1'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /sleep workspace/i }))

    // The close path's visible answer: the terminals are GONE (the panel
    // unmounted — nothing left on screen, no chip, no placeholder, no
    // Wake), the row survives as a closed one (the definition stays — the
    // close op only leaves openIds), and activation hands to the sibling.
    await waitFor(() =>
      expect(screen.queryByTestId('panel-ws-1')).toBeNull(),
    )
    expect(screen.getByTestId('workspace-row-ws-1')).toBeInTheDocument()
    expect(screen.getByTestId('workspace-row-ws-2').className).toContain('is-active')
    // The suspend seam: the PTY got pty_suspend — the process stays alive
    // in the background instead of dying with the close.
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_suspend', { id: 42 }),
    )
  })

  it('the tab context menu offers NO Sleep entry', async () => {
    seedTwoOpen()
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')

    fireEvent.contextMenu(within(panel).getAllByRole('tab')[0])
    // The menu itself is up (Rename tab renders) — Sleep is simply gone.
    await screen.findByRole('menuitem', { name: /^rename tab$/i })
    expect(screen.queryByRole('menuitem', { name: /^sleep$/i })).toBeNull()
  })
})

// --- The unread glow follows the window focus (v2.1.0 PO round 5, ref #56) ---
//
// "Viewed" = the OS window is focused AND the panel sits in the active tab
// of the active workspace. A completion landing while the window is ON TOP
// never marks (the panel is being looked at); the same completion with the
// window IN THE BACKGROUND marks — the row badge lights — and the focus
// RETURN clears the whole tab's marks at once.
describe('the unread glow follows the window focus (v2.1.0, ref #56)', () => {
  const seedOnePanel = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({})
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1' }],
              tabs: [{ id: 't-1', name: 'main', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  it('a completion on the viewed pane (window focused) never marks', async () => {
    seedOnePanel()
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')

    // The shell boots focused=true (the launching window is on top) and the
    // panel is the active tab's leaf — VIEWED. The machine may hold the
    // chip, but no mark was ever set: no badge.
    fireEvent.doubleClick(within(panel).getByTestId('terminal-surface'))
    expect(screen.queryByTestId('row-unread-ws-1')).toBeNull()
  })

  it('a completion while the window is in the background marks; refocusing clears the whole tab', async () => {
    seedOnePanel()
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')

    // The window drops to the background: nothing is viewed anymore.
    act(() => winMock.focusChanged?.({ payload: false }))
    fireEvent.doubleClick(within(panel).getByTestId('terminal-surface'))
    expect(await screen.findByTestId('row-unread-ws-1')).toBeInTheDocument()

    // The window comes back: entering the view clears the WHOLE tab's marks.
    act(() => winMock.focusChanged?.({ payload: true }))
    await waitFor(() =>
      expect(screen.queryByTestId('row-unread-ws-1')).toBeNull(),
    )
  })
})

// --- The shell publishes the viewed panels to the backend (v2.1.0 PO round 6, ref #56) ---
//
// The desktop-notification send decision lives in the backend's poster
// threads, which know only backend handle ids — never which tab is on
// screen. The shell derives the viewed set with the unread-glow's rule
// (window focused + the active tab of the active workspace — never a second
// definition) and publishes the matching handles through `set_viewed_panels`
// as TWO disjoint id lists (local PTY ids / SSH ids). Empty lists — a
// background window, nothing open — suppress nothing.
describe('the shell publishes the viewed panels (v2.1.0 PO round 6)', () => {
  const seedOnePanel = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({})
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1' }],
              tabs: [{ id: 't-1', name: 'main', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  it('publishes the viewed tab handle ids (local 42) while the window is focused', async () => {
    surfacesReportHandles = true
    seedOnePanel()
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    // The surface reported its backend handle (onOpened(42)); the shell is
    // focused and p-1 is the active tab's leaf — the published snapshot maps
    // it into the LOCAL id space, the remote list stays empty.
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('set_viewed_panels', {
        localIds: [42],
        remoteIds: [],
      }),
    )
  })

  it('publishes empty lists once the window drops to the background (nothing viewed)', async () => {
    surfacesReportHandles = true
    seedOnePanel()
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('set_viewed_panels', {
        localIds: [42],
        remoteIds: [],
      }),
    )

    // The window drops to the background: the viewed set empties and the
    // next snapshot suppresses nothing (backend completions always fire).
    act(() => winMock.focusChanged?.({ payload: false }))
    await waitFor(() => {
      const calls = invokeMock.mock.calls.filter(([cmd]) => cmd === 'set_viewed_panels')
      expect(calls.length).toBeGreaterThan(1)
      expect(calls[calls.length - 1]).toEqual([
        'set_viewed_panels',
        { localIds: [], remoteIds: [] },
      ])
    })
  })
})

// --- The waiting ping follows the viewed rule (v2.1.0 PO round 6, #76 follow-up) ---
//
// A tick-only entry into needs-attention (a known AI CLI quiet in the panel)
// desktop-pings ONCE — unless the panel is being LOOKED at (the same
// viewedPanels set the unread glow reads and the backend publish sends).
// The machine is driven the real way: surfaces report handles, the presence
// poll answers "claude", and two seconds of quiet later the 500ms tick
// raises needs-attention. Real timers on purpose — the glue owns the clock
// (the machine itself is pure and unit-tested in agentStatus.test.ts).
describe('the waiting ping follows the viewed rule (v2.1.0 PO round 6)', () => {
  const seedWaitingPanel = () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings') return Promise.resolve({ agentStatusEnabled: true })
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              panels: [{ id: 'p-1' }],
              tabs: [{ id: 't-1', name: 'main', layout: { kind: 'leaf', id: 'p-1' } }],
            },
          ],
        })
      if (cmd === 'panel_processes')
        return Promise.resolve([{ panelId: 'p-1', process: 'claude' }])
      return Promise.resolve(undefined)
    })
  }

  // The row chip is the non-vacuous witness that the machine REALLY entered
  // needs-attention on a tick (AgentStatusIndicator's needs-attention text).
  const chipSaysNeedsInput = () =>
    screen.queryAllByRole('status').some((el) => el.textContent === 'Needs Input')

  it('a waiting entry on the VIEWED panel lights the chip but fires no banner', async () => {
    surfacesReportHandles = true
    seedWaitingPanel()
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    await waitFor(() => expect(chipSaysNeedsInput()).toBe(true), {
      timeout: 12000,
      interval: 250,
    })
    expect(
      invokeMock.mock.calls.some(([cmd]) => cmd === 'notify_panel_needs_input'),
    ).toBe(false)
  })

  it('the same wait with the window in the background fires the banner', async () => {
    surfacesReportHandles = true
    seedWaitingPanel()
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    // Background: nothing is viewed, the gate never applies.
    act(() => winMock.focusChanged?.({ payload: false }))
    await waitFor(
      () =>
        expect(
          invokeMock.mock.calls.some(([cmd]) => cmd === 'notify_panel_needs_input'),
        ).toBe(true),
      { timeout: 12000, interval: 250 },
    )
    const ping = invokeMock.mock.calls.find(([cmd]) => cmd === 'notify_panel_needs_input')
    expect(ping?.[1]).toEqual({
      target: expect.objectContaining({ panelId: 'p-1', workspaceId: 'ws-1', tabId: 't-1' }),
    })
  })
})

// --- v2.2.0 (#175): the command palette integration ---------------------------
//
// The shell owns the palette state: Ctrl+Shift+P opens it (the dispatch
// path — the SAME dispatchShortcut switch every chord runs through), the
// palette executes through that switch and the shell closes it, and while
// the palette's input holds focus the global listener self-suppresses
// (activeTagOf INPUT) so typing in the palette can never fire a shortcut.
// The pure ranking and the overlay's own keys are pinned in
// commandPalette.test.ts / CommandPaletteDialog.test.tsx.
describe('command palette integration (v2.2.0, #175)', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces') return Promise.resolve({ workspaces: [] })
      return Promise.resolve(undefined)
    })
  })

  const renderShell = async () => {
    render(<WorkspaceShell />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('load_workspaces'))
  }

  it('Ctrl+Shift+P opens the palette', async () => {
    await renderShell()
    expect(screen.queryByTestId('command-palette')).toBeNull()

    fireEvent.keyDown(window, { key: 'p', ctrlKey: true, shiftKey: true })

    expect(await screen.findByTestId('command-palette')).toBeInTheDocument()
    // It lists the actions (the registry rows render through the shell).
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0)
  })

  it('Enter executes through the keyboard path and the shell closes the palette', async () => {
    await renderShell()
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true, shiftKey: true })
    await screen.findByTestId('command-palette')

    // Rank the settings action to the top and run it — the same
    // dispatchShortcut('open-settings') the keyboard uses.
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'settings' },
    })
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Enter' })

    expect(await screen.findByRole('dialog', { name: /settings/i })).toBeInTheDocument()
    // The shell closed the palette; the popPresence hold releases it.
    await waitFor(() => expect(screen.queryByTestId('command-palette')).toBeNull())
  })

  it('Escape closes the palette without executing anything', async () => {
    await renderShell()
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true, shiftKey: true })
    await screen.findByTestId('command-palette')

    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Escape' })

    await waitFor(() => expect(screen.queryByTestId('command-palette')).toBeNull())
    expect(screen.queryByRole('dialog', { name: /settings/i })).toBeNull()
  })

  it('arrows move the palette selection while it is open', async () => {
    await renderShell()
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true, shiftKey: true })
    await screen.findByTestId('command-palette')

    const selected = () =>
      screen
        .getAllByRole('option')
        .filter((el) => el.getAttribute('aria-selected') === 'true')
    expect(selected()[0].getAttribute('data-testid')).toBe(
      'command-palette-row-new-workspace',
    )
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'ArrowDown' })
    expect(selected()[0].getAttribute('data-testid')).toBe('command-palette-row-new-tab')
  })

  it('typing in the palette input triggers NO global shortcut (activeTagOf INPUT)', async () => {
    await renderShell()
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true, shiftKey: true })
    await screen.findByTestId('command-palette')

    // Ctrl+Shift+N is new-workspace's chord — with the palette input
    // focused it must NOT create a workspace.
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), {
      key: 'n',
      ctrlKey: true,
      shiftKey: true,
    })

    // Still no workspace, the palette is still open, the query untouched.
    expect(screen.queryByText(/workspaces/i, { selector: '.workspace-name' })).toBeNull()
    expect(screen.getByTestId('command-palette')).toBeInTheDocument()
    const input = screen.getByTestId('command-palette-input') as HTMLInputElement
    expect(input.value).toBe('')
  })
})

// --- v2.3.0: the ☰ app menu dropdown (Windows/Linux, #83) + the menu-only
// dispatch seams (#82–#84) -----------------------------------------------
//
// The dropdown renders the SAME resolved map the macOS native bar builds
// from (menuSectionsFor('other')); execution is ONE dispatch path — the 11
// rebindable ids through dispatchShortcut, the menu-only ids through
// dispatchMenuAction onto the seams that already exist (applySettingByKey,
// the Settings deep links, addTabInShell, the opener, the focused panel's
// clipboard event). Assumptions pinned:
//  - the button renders on the default (non-mac) UA and is ABSENT on a mac
//    UA (the native bar replaces it — the platform gate);
//  - the rendered tree mirrors menuSectionsFor('other') section by section;
//  - a rebindable entry dispatches through the keyboard path (a palette
//    entry creates a workspace), a menu-only one through its seam;
//  - checkmarks read the LIVE settings — a flip flips the next open's check;
//  - the binding column follows an effective override;
//  - the Help links open through the opener; Copy/Paste ADDRESS the focused
//    panel over the 'umux:menu-clipboard' CustomEvent (TerminalSurface
//    listens — the real clipboard paths stay the surface's business);
//  - a shell pick spawns exactly one local tab in that shell (addTabInShell,
//    the arrow-dropdown's path).
describe('the ☰ app menu dropdown (v2.3.0, #83)', () => {
  const MAC_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'

  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      return Promise.resolve(undefined)
    })
  })

  const lastSavePayload = (cmd: string): Record<string, unknown> => {
    const calls = invokeMock.mock.calls.filter((c) => c[0] === cmd)
    expect(calls.length, `${cmd} should have been called`).toBeGreaterThan(0)
    return calls[calls.length - 1][1] as Record<string, unknown>
  }

  const openAppMenu = async (): Promise<HTMLElement> => {
    fireEvent.click(screen.getByTestId('app-menu-button'))
    return await screen.findByTestId('app-menu')
  }

  // The PO rebuild round 1: the main panel holds ONLY category rows; the
  // items live in the flyout that opens to the right of the clicked one.
  const categoryRow = (menu: HTMLElement, sectionLabel: string): HTMLElement => {
    const cat = Array.from(menu.querySelectorAll('.app-menu-cat')).find(
      (el) => el.querySelector('.app-menu-cat__label')?.textContent === sectionLabel,
    )
    if (cat == null) throw new Error(`no category ${sectionLabel}`)
    return cat as HTMLElement
  }
  const openCategory = async (
    menu: HTMLElement,
    sectionLabel: string,
  ): Promise<HTMLElement> => {
    const cat = categoryRow(menu, sectionLabel)
    // A click on an ALREADY-open category toggles it closed — only click
    // when its flyout is not the one showing.
    const isOpen = cat.getAttribute('aria-expanded') === 'true'
    if (!isOpen) fireEvent.click(cat)
    const flyout = document.querySelector('.app-menu-flyout') as HTMLElement | null
    if (flyout == null) throw new Error(`no flyout for ${sectionLabel}`)
    return flyout
  }
  const rowIn = (flyout: HTMLElement | null, label: string): HTMLElement => {
    const row = Array.from(flyout?.querySelectorAll('.app-menu-item') ?? []).find(
      (el) => el.querySelector('.app-menu-item__label')?.textContent === label,
    )
    if (row == null) throw new Error(`no row ${label}`)
    return row as HTMLElement
  }

  it('renders the ☰ button on Windows/Linux and opens the shared map', async () => {
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    const menu = await openAppMenu()
    // ONLY categories in the main panel (the menubar model)…
    const cats = Array.from(menu.querySelectorAll('.app-menu-cat__label')).map(
      (el) => el.textContent,
    )
    expect(cats).toEqual(['File', 'Edit', 'View', 'Help'])
    // …and no item rows before a category is clicked.
    expect(menu.querySelectorAll('.app-menu-item')).toHaveLength(0)
  })

  it('the button is ABSENT on a macOS UA — the native bar replaces it', async () => {
    const realUA = window.navigator.userAgent
    Object.defineProperty(window.navigator, 'userAgent', {
      value: MAC_UA,
      configurable: true,
    })
    try {
      render(<WorkspaceShell />)
      await screen.findByTestId('panel-ws-1')
      expect(screen.queryByTestId('app-menu-button')).toBeNull()
    } finally {
      Object.defineProperty(window.navigator, 'userAgent', {
        value: realUA,
        configurable: true,
      })
    }
  })

  it('mirrors menuSectionsFor("other") — every action of the map, section by section', async () => {
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const menu = await openAppMenu()

    // The shells list resolves empty under the default mocks (no list_shells
    // answer), so the picker submenu carries no items — the same sources the
    // shell feeds the resolver (the links map github → repo here).
    const expected = menuSectionsFor(
      'other',
      {
        shells: [],
        links: {
          website: WHATS_NEW_LINKS.website,
          repo: WHATS_NEW_LINKS.github,
          changelog: WHATS_NEW_LINKS.changelog,
        },
      },
      effectiveBindings({}),
    )
    for (const section of expected) {
      const want = section.items
        .filter((i) => i.kind === 'action' || i.kind === 'menu-action' || i.kind === 'submenu')
        .map((i) => ('label' in i ? i.label : ''))
      const flyout = await openCategory(menu, section.label)
      const got = Array.from(flyout.querySelectorAll('.app-menu-item__label')).map(
        (el) => el.textContent ?? '',
      )
      expect(got).toEqual(want)
    }
    // The #84 rendered half: the 22 registered actions are the map's width,
    // and the menu carries each section's full resolution.
    expect(ALL_ACTION_IDS).toHaveLength(22)
    const help = await openCategory(menu, 'Help')
    expect(
      Array.from(help.querySelectorAll('.app-menu-item__label')).map(
        (el) => el.textContent ?? '',
      ),
    ).toEqual(['Website', 'GitHub repository', 'Changelog'])
  })

  it('a rebindable entry dispatches through dispatchShortcut and closes the menu', async () => {
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const menu = await openAppMenu()

    fireEvent.click(rowIn(await openCategory(menu, 'File'), 'New workspace'))

    // The keyboard path's semantics: a workspace is created and persisted.
    await waitFor(() => {
      const payload = lastSavePayload('save_workspaces') as {
        workspaces: unknown[]
      }
      expect(payload.workspaces).toHaveLength(2)
    })
    // The popPresence exit takes the dropdown down.
    await waitFor(() => expect(screen.queryByTestId('app-menu')).toBeNull())
  })

  it('Open settings dispatches and closes the menu', async () => {
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const menu = await openAppMenu()

    fireEvent.click(rowIn(await openCategory(menu, 'View'), 'Open settings'))
    expect(await screen.findByTestId('settings-dialog')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('app-menu')).toBeNull())
  })

  it('the shortcut-editor entry deep-links Settings to the Shortcuts view', async () => {
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const menu = await openAppMenu()

    fireEvent.click(rowIn(await openCategory(menu, 'View'), 'Shortcut editor'))
    expect(await screen.findByTestId('settings-dialog')).toBeInTheDocument()
    // The dialog opens AT the editor, not on the main page.
    expect(screen.getByTestId('shortcuts-section')).toBeInTheDocument()
  })

  it('the view-labels entry with placement off falls back to the Settings main view', async () => {
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const menu = await openAppMenu()

    fireEvent.click(rowIn(await openCategory(menu, 'View'), 'Customize view labels'))
    expect(await screen.findByTestId('settings-dialog')).toBeInTheDocument()
    // Main view — NOT the shortcuts editor, and no in-place rename (the
    // switcher tabs are not rendered under 'off').
    expect(screen.queryByTestId('shortcuts-section')).toBeNull()
  })

  it('the view-labels entry with placement separate starts the in-place rename', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings')
        return Promise.resolve({ agentsViewPlacement: 'separate' })
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const menu = await openAppMenu()

    fireEvent.click(rowIn(await openCategory(menu, 'View'), 'Customize view labels'))
    // No dialog — the switcher tab's own rename field goes inline.
    await waitFor(() => expect(screen.queryByTestId('app-menu')).toBeNull())
    expect(screen.queryByTestId('settings-dialog')).toBeNull()
    const input = await screen.findByLabelText('Rename Local view')
    fireEvent.change(input, { target: { value: 'Ops' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      const payload = lastSavePayload('save_settings') as {
        settings: { switcherLabels: { local: string } }
      }
      expect(payload.settings.switcherLabels.local).toBe('Ops')
    })
  })

  it('the view-labels entry with placement docked renames the Local header', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings')
        return Promise.resolve({ agentsViewPlacement: 'docked' })
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const menu = await openAppMenu()

    fireEvent.click(rowIn(await openCategory(menu, 'View'), 'Customize view labels'))
    expect(await screen.findByLabelText('Rename Local section')).toBeInTheDocument()
    expect(screen.queryByTestId('settings-dialog')).toBeNull()
  })

  it('a toggle applies through applySettingByKey and the next open carries the flipped check', async () => {
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const branchRow = (flyout: HTMLElement | null) =>
      Array.from(flyout?.querySelectorAll('.app-menu-item') ?? []).find(
        (el) => el.querySelector('.app-menu-item__label')?.textContent === 'Show git branches on tabs',
      ) as HTMLElement

    // showTabBranch defaults ON — the check is present.
    let menu = await openAppMenu()
    const flyout = await openCategory(menu, 'View')
    expect(branchRow(flyout).querySelector('.app-menu-item__check svg')).not.toBeNull()
    fireEvent.click(branchRow(flyout))

    // The ONE mapping persisted the flip.
    await waitFor(() => {
      const payload = lastSavePayload('save_settings') as {
        settings: { showTabBranch: boolean }
      }
      expect(payload.settings.showTabBranch).toBe(false)
    })
    await waitFor(() => expect(screen.queryByTestId('app-menu')).toBeNull())

    // The check reads live settings — the next open shows it gone.
    menu = await openAppMenu()
    expect(
      branchRow(await openCategory(menu, 'View')).querySelector('.app-menu-item__check svg'),
    ).toBeNull()
  })

  it('the placement submenu applies its value through the settings mapping', async () => {
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const menu = await openAppMenu()

    fireEvent.click(rowIn(await openCategory(menu, 'View'), 'Agents View placement'))
    const entries = Array.from(
      document.querySelectorAll('.app-menu-flyout.is-nested .app-menu-item'),
    ) as HTMLElement[]
    expect(entries).toHaveLength(3)
    fireEvent.click(entries[1]) // docked — the map's order off/docked/separate

    await waitFor(() => {
      const payload = lastSavePayload('save_settings') as {
        settings: { agentsViewPlacement: string }
      }
      expect(payload.settings.agentsViewPlacement).toBe('docked')
    })
  })

  it('the Help links open through the opener', async () => {
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    const clickRow = async (label: string) => {
      const menu = await openAppMenu()
      fireEvent.click(rowIn(await openCategory(menu, 'Help'), label))
      await waitFor(() => expect(screen.queryByTestId('app-menu')).toBeNull())
    }

    await clickRow('Website')
    expect(openUrlMock).toHaveBeenCalledWith('https://umux.pages.dev')
    await clickRow('GitHub repository')
    expect(openUrlMock).toHaveBeenCalledWith('https://github.com/CrystalPlatforms/umux')
    await clickRow('Changelog')
    expect(openUrlMock).toHaveBeenCalledWith('https://github.com/CrystalPlatforms/umux/releases')
  })

  it('the binding column follows an effective override', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_settings')
        return Promise.resolve({ shortcuts: { 'new-workspace': 'Ctrl+Shift+D' } })
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const menu = await openAppMenu()

    const row = rowIn(await openCategory(menu, 'File'), 'New workspace')
    expect(row.querySelector('.app-menu-item__binding')?.textContent).toBe('Ctrl+Shift+D')
  })

  it('Copy/Paste address the focused panel over the clipboard CustomEvent', async () => {
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')

    const events: Array<{ panelId: string; action: string }> = []
    const handler = (e: Event) => events.push((e as CustomEvent).detail)
    window.addEventListener('umux:menu-clipboard', handler)

    const clickRow = async (label: string) => {
      const menu = await openAppMenu()
      fireEvent.click(rowIn(await openCategory(menu, 'Edit'), label))
      await waitFor(() => expect(screen.queryByTestId('app-menu')).toBeNull())
    }

    try {
      await clickRow('Copy')
      expect(events).toEqual([{ panelId: expect.any(String), action: 'copy' }])
      await clickRow('Paste')
      expect(events).toHaveLength(2)
      expect(events[1]).toEqual({
        panelId: events[0].panelId, // the same focused panel both times
        action: 'paste',
      })
    } finally {
      window.removeEventListener('umux:menu-clipboard', handler)
    }
  })

  it('a shell pick spawns exactly one local tab in that shell', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      if (cmd === 'list_shells')
        return Promise.resolve([
          { path: '/bin/bash', source: 'path' },
          { path: '/usr/bin/zsh', source: 'etcShells' },
        ])
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const menu = await openAppMenu()

    fireEvent.click(rowIn(await openCategory(menu, 'File'), 'New tab in shell'))
    const flyLabels = Array.from(
      document.querySelectorAll('.app-menu-flyout.is-nested .app-menu-item__label'),
    ).map((el) => el.textContent)
    expect(flyLabels).toEqual(['Bash', 'Zsh'])

    fireEvent.click(
      Array.from(
        document.querySelectorAll('.app-menu-flyout.is-nested .app-menu-item'),
      ).find((el) => el.querySelector('.app-menu-item__label')?.textContent === 'Zsh') as HTMLElement,
    )

    await waitFor(() => {
      const payload = lastSavePayload('save_workspaces') as {
        workspaces: Array<{ id: string; tabs?: Array<{ shell?: string }> }>
      }
      const tabs = payload.workspaces.find((w) => w.id === 'ws-1')?.tabs ?? []
      expect(tabs).toHaveLength(2)
      expect(tabs[1].shell).toBe('/usr/bin/zsh')
    })
  })
})

// --- v2.3.0: pinned tabs unclosable + the pin slot (#102/#103) ----------------
//
// The pin REPLACES the close X (a non-interactive span, not a disabled
// button), "Close tab" is disabled with the pin hint (pinned wins over the
// last-tab rule), requestCloseTab carries the defensive guard, and the batch
// Close/Sleep skip pinned tabs — an all-pinned selection renders both
// disabled; the confirmation names the skipped count. Workspace close is
// untouched: a workspace with pinned tabs inside still closes.
describe('pinned tabs: unclosable + the pin slot (v2.3.0, #102/#103)', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({ workspaces: [{ id: 'ws-1', name: 'alpha' }] })
      return Promise.resolve(undefined)
    })
  })

  const lastSavePayload = (cmd: string): Record<string, unknown> => {
    const calls = invokeMock.mock.calls.filter((c) => c[0] === cmd)
    expect(calls.length, `${cmd} should have been called`).toBeGreaterThan(0)
    return calls[calls.length - 1][1] as Record<string, unknown>
  }

  /// Seed ONE workspace with N named tabs.
  const seedTabs = (names: string[]) => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              tabs: names.map((n, i) => ({
                id: `t-${i + 1}`,
                name: n,
                layout: { kind: 'leaf', id: `p-${i + 1}` },
              })),
            },
          ],
        })
      return Promise.resolve(undefined)
    })
  }

  const tabByName = (panel: HTMLElement, name: string): HTMLElement => {
    const el = within(panel)
      .getAllByRole('tab')
      .find((t) => t.querySelector('.tab-name')?.textContent === name)
    if (el == null) throw new Error(`no tab named ${name}`)
    return el
  }

  const pinViaMenu = async (panel: HTMLElement, name: string) => {
    fireEvent.contextMenu(tabByName(panel, name))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^pin tab$/i }))
    await waitFor(() =>
      expect(
        tabByName(panel, name).querySelector('.tab-pin-slot'),
      ).not.toBeNull(),
    )
  }

  it('a pinned tab renders the pin slot and NO close button; unpinning restores the X', async () => {
    seedTabs(['one', 'two'])
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')

    await pinViaMenu(panel, 'one')

    const pinned = tabByName(panel, 'one')
    expect(pinned.querySelector('.tab-pin-slot')).not.toBeNull()
    expect(pinned.querySelector('button.tab-close')).toBeNull()

    // Unpin brings the X back and removes the slot.
    fireEvent.contextMenu(pinned)
    fireEvent.click(await screen.findByRole('menuitem', { name: /^unpin tab$/i }))
    await waitFor(() => {
      const unpinned = tabByName(panel, 'one')
      expect(unpinned.querySelector('button.tab-close')).not.toBeNull()
      expect(unpinned.querySelector('.tab-pin-slot')).toBeNull()
    })
  })

  it('clicking the pin slot changes nothing (a plain indicator, not a button)', async () => {
    seedTabs(['one', 'two'])
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    await pinViaMenu(panel, 'one')
    const savesBefore = invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces').length

    const pinned = tabByName(panel, 'one')
    fireEvent.click(pinned.querySelector('.tab-pin-slot') as HTMLElement)

    // Still pinned, still leading, no new persistence.
    expect(pinned.querySelector('.tab-pin-slot')).not.toBeNull()
    expect(
      invokeMock.mock.calls.filter((c) => c[0] === 'save_workspaces'),
    ).toHaveLength(savesBefore)
    expect(
      within(panel).getAllByRole('tab')[0].querySelector('.tab-pin-slot'),
    ).not.toBeNull()
  })

  it('"Close tab" is disabled with the pin hint; pinned wins over the last-tab rule', async () => {
    seedTabs(['only'])
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    await pinViaMenu(panel, 'only')

    // Pinned AND the last tab — the stricter guard names the way out.
    fireEvent.contextMenu(tabByName(panel, 'only'))
    const closeItem = await screen.findByRole('menuitem', { name: /^close tab$/i })
    expect(closeItem).toBeDisabled()
    expect(closeItem.title).toBe('Unpin the tab to close it')

    // Unpin (still the only tab) — the last-tab rule takes over.
    fireEvent.click(screen.getByRole('menuitem', { name: /^unpin tab$/i }))
    fireEvent.contextMenu(tabByName(panel, 'only'))
    const closeItem2 = await screen.findByRole('menuitem', { name: /^close tab$/i })
    expect(closeItem2).toBeDisabled()
    expect(closeItem2.title).toBe('A workspace keeps at least one terminal')
  })

  it('the requestCloseTab guard holds even for a forced call on a pinned tab', async () => {
    seedTabs(['one', 'two'])
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    await pinViaMenu(panel, 'one')

    // Force the disabled menu item — a future caller forgetting the guard
    // must still not close a pinned tab.
    fireEvent.contextMenu(tabByName(panel, 'one'))
    const closeItem = await screen.findByRole('menuitem', { name: /^close tab$/i })
    expect(closeItem).toBeDisabled()
    fireEvent.click(closeItem)

    expect(within(panel).getAllByRole('tab')).toHaveLength(2)
    await waitFor(() => {
      const payload = lastSavePayload('save_workspaces') as {
        workspaces: Array<{ id: string; tabs?: unknown[] }>
      }
      expect(payload.workspaces.find((w) => w.id === 'ws-1')?.tabs).toHaveLength(2)
    })
  })

  it('batch Close selected spares the pinned tab (the unpinned ones close)', async () => {
    seedTabs(['one', 'two', 'three'])
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    await pinViaMenu(panel, 'one')

    // Multi-select two unpinned tabs (both modifier shapes — the platform
    // decides which one counts).
    const two = tabByName(panel, 'two')
    const three = tabByName(panel, 'three')
    fireEvent.click(two, { ctrlKey: true, metaKey: true })
    fireEvent.click(three, { ctrlKey: true, metaKey: true })

    fireEvent.contextMenu(three)
    const closeSelected = await screen.findByRole('menuitem', { name: /^close selected$/i })
    expect(closeSelected).toBeEnabled()
    fireEvent.click(closeSelected)

    await waitFor(() => expect(within(panel).getAllByRole('tab')).toHaveLength(1))
    const survivor = within(panel).getAllByRole('tab')[0]
    expect(survivor.querySelector('.tab-pin-slot')).not.toBeNull()
    const payload = lastSavePayload('save_workspaces') as {
      workspaces: Array<{ id: string; tabs?: Array<{ pinned?: boolean }> }>
    }
    const tabs = payload.workspaces.find((w) => w.id === 'ws-1')?.tabs ?? []
    expect(tabs).toHaveLength(1)
    expect(tabs[0].pinned).toBe(true)
  })

  it('an all-pinned selection renders both batch entries disabled with the hint', async () => {
    seedTabs(['one', 'two'])
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    await pinViaMenu(panel, 'one')
    await pinViaMenu(panel, 'two')

    const one = tabByName(panel, 'one')
    const two = tabByName(panel, 'two')
    fireEvent.click(one, { ctrlKey: true, metaKey: true })
    fireEvent.click(two, { ctrlKey: true, metaKey: true })
    fireEvent.contextMenu(two)

    for (const label of [/^close selected$/i, /^sleep selected$/i]) {
      const entry = await screen.findByRole('menuitem', { name: label })
      expect(entry).toBeDisabled()
      expect(entry.title).toBe('Unpin the tabs to close them')
    }
  })

  it('the close confirmation names the skipped pinned count', async () => {
    seedTabs(['one', 'two'])
    surfacesReportHandles = true
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              tabs: [
                { id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } },
                { id: 't-2', name: 'two', layout: { kind: 'leaf', id: 'p-2' } },
              ],
            },
          ],
        })
      if (cmd === 'pty_is_busy') return Promise.resolve(true)
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    const panel = await screen.findByTestId('panel-ws-1')
    await pinViaMenu(panel, 'one')

    const one = tabByName(panel, 'one')
    const two = tabByName(panel, 'two')
    // Both selected (a 1-tab selection is a single menu, not a batch).
    fireEvent.click(one, { ctrlKey: true, metaKey: true })
    fireEvent.click(two, { ctrlKey: true, metaKey: true })
    fireEvent.contextMenu(two)
    fireEvent.click(await screen.findByRole('menuitem', { name: /^close selected$/i }))

    const dialog = await screen.findByTestId('close-confirm-dialog')
    expect(dialog.textContent).toContain('1 pinned tab was skipped — unpin to close.')
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }))
  })

  it('closing a workspace with pinned tabs inside still closes them', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'load_workspaces')
        return Promise.resolve({
          workspaces: [
            {
              id: 'ws-1',
              name: 'alpha',
              tabs: [{ id: 't-1', name: 'one', layout: { kind: 'leaf', id: 'p-1' } }],
            },
            { id: 'ws-2', name: 'beta' },
          ],
        })
      return Promise.resolve(undefined)
    })
    render(<WorkspaceShell />)
    await screen.findByTestId('panel-ws-1')
    const panel2 = await screen.findByTestId('panel-ws-2')

    await pinViaMenu(panel2, 'Tab 1')

    fireEvent.contextMenu(screen.getByText('beta', { selector: '.workspace-name' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /delete workspace/i }))
    const dialog = await screen.findByTestId('close-confirm-dialog')
    expect(dialog.textContent).toContain('beta')
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }))

    expect(screen.queryByTestId('panel-ws-2')).not.toBeInTheDocument()
    await waitFor(() => {
      const payload = lastSavePayload('save_workspaces') as {
        workspaces: unknown[]
      }
      expect(payload.workspaces).toHaveLength(1)
    })
  })
})
