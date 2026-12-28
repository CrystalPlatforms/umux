// TerminalSurface contract tests (Phase 2 / Issue #3).
//
// Tests behavior through the component's public interface (mount + effects).
// Mocks ONLY system boundaries:
//   - @tauri-apps/api (core invoke, event listen)  — the Tauri runtime
//   - @xterm/xterm                                — the terminal renderer
// The component's own wiring logic (open → write → resize → close) is what's
// exercised; xterm and Tauri are never the thing under test here.
//
// Assumptions encoded:
//  - pty_open resolves to a numeric panel id.
//  - pty_output events carry { id, data: number[] }; only matching-id events
//    are written to xterm.
//  - keystrokes (xterm.onData) are forwarded verbatim as `data` to pty_write.
//  - unmount closes the panel (pty_close) and disposes xterm.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, waitFor, act } from '@testing-library/react'

const PANEL_ID = 42

// The lazy-terminal-boot probe (quickupdate 2026-11-18): how many times the
// mocked Terminal engine was CONSTRUCTED. vi.hoisted because the mock
// factories below are hoisted above this file's consts.
const lazyProbe = vi.hoisted(() => ({ constructed: 0 }))

const invokeMock = vi.fn()
let outputHandler: ((e: { payload: { id: number; data: string } }) => void) | null = null
let sshExitHandler: ((e: { payload: { id: number; error: string | null } }) => void) | null = null
// When set, `ssh_open` rejects with this message — simulates a synchronous
// connection-setup failure (bad target / empty host) returned by the backend.
let sshOpenError: string | null = null
// When set, the NEXT `pty_resize` rejects with this error — simulates a
// dropped daemon request at a cold start (#143: the resize that never
// reached ConPTY left the child at a stale size forever).
let ptyResizeError: Error | null = null
// The foreground process name `panel_processes` reports for this panel —
// drives the #143 post-resize redraw resync gate.
let panelProcessName: string | null = null

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, ...rest: unknown[]) => {
    invokeMock(cmd, ...rest)
    if (cmd === 'ssh_open' && sshOpenError !== null) {
      const msg = sshOpenError
      return Promise.reject(new Error(msg))
    }
    if (cmd === 'pty_resize' && ptyResizeError !== null) {
      const err = ptyResizeError
      ptyResizeError = null
      return Promise.reject(err)
    }
    if (cmd === 'panel_processes') {
      return Promise.resolve([{ panelId: 'p-1', process: panelProcessName }])
    }
    if (cmd === 'pty_open' || cmd === 'ssh_open') return Promise.resolve(PANEL_ID)
    return Promise.resolve(undefined)
  },
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: (_name: string, handler: (e: { payload: { id: number; data: string } } | { payload: { id: number; error: string | null } }) => void) => {
    if (_name === 'pty_output' || _name === 'ssh_output') outputHandler = handler as typeof outputHandler
    if (_name === 'ssh_exit') sshExitHandler = handler as typeof sshExitHandler
    return Promise.resolve(() => {})
  },
}))

const writeMock = vi.fn()
const onDataMock = vi.fn()
const onResizeMock = vi.fn()
const disposeMock = vi.fn()
// #169: addons loaded onto the terminal (webgl, web-links) — recorded so a
// test can assert a given addon was attached.
const loadAddonMock = vi.fn()
// #169: the web-links addon's click handler — captured at construction so a
// test can fire a URI through it like a user click on a rendered link. The
// real signature is (event: MouseEvent, uri: string); the tests pass a stub
// event, since the surface never touches it.
const webLinksHandler = vi.hoisted(() => ({
  handler: null as null | ((event: MouseEvent, uri: string) => void),
}))
// Boundary: the opener plugin (#169) — a link click hands the URL to the
// system browser, the same path the sidebar ports tooltip uses (#72).
const openUrlMock = vi.fn()
vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: (...args: unknown[]) => Promise.resolve(openUrlMock(...args)),
}))
// The options object the surface passed to `new Terminal(...)` — lets tests
// pin render-affecting config (e.g. the platform terminal font stack).
let terminalOpts: {
  fontFamily?: string
  windowsPty?: { backend: string; buildNumber: number }
} | null = null

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    // Measured geometry, as the real Terminal exposes after fit(). The default
    // 80x24 mirrors a fresh xterm before fit; tests that care can override.
    cols = 80
    rows = 24
    constructor(opts?: {
      fontFamily?: string
      windowsPty?: { backend: string; buildNumber: number }
    }) {
      terminalOpts = opts ?? null
      lazyProbe.constructed++
    }
    loadAddon = loadAddonMock
    open() {}
    write = writeMock
    onData = onDataMock
    onResize = onResizeMock
    dispose = disposeMock
    // The renderer installs a key handler for the Ctrl+Shift+C copy shortcut
    // (Phase 19). A noop keeps the mount path from throwing in jsdom.
    attachCustomKeyEventHandler() {}
    // The keyboard-handoff effect pulls focus into the terminal through a
    // requestAnimationFrame (issue 151 rerun): the REAL Terminal has focus();
    // without a noop here the rAF callback throws after the test moved on —
    // an uncaught exception Vitest reports (exit 1, false-positive failures).
    focus() {}
    getSelection() {
      return ''
    }
  },
}))

// #169: the web-links addon stands in as a class that only captures the
// click handler the surface wires into it — the addon's own URL detection is
// its business (covered upstream); what umux owns is WHICH handler runs and
// where a clicked URL goes.
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {
    constructor(handler?: (event: MouseEvent, uri: string) => void) {
      webLinksHandler.handler = handler ?? null
    }
  },
}))

import { TerminalSurface } from './TerminalSurface'

describe('TerminalSurface', () => {
  beforeEach(() => {
    invokeMock.mockClear()
    writeMock.mockClear()
    onDataMock.mockClear()
    disposeMock.mockClear()
    terminalOpts = null
    outputHandler = null
    sshExitHandler = null
    sshOpenError = null
    ptyResizeError = null
    panelProcessName = null
    lazyProbe.constructed = 0
    loadAddonMock.mockClear()
    webLinksHandler.handler = null
    openUrlMock.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // Lazy terminal boot (quickupdate 2026-11-18, the speed HITL): the panel's
  // own DOM paints BEFORE the xterm engine finishes loading — the app shell
  // never waits on the terminal module. With the old static import the
  // constructor ran synchronously inside the mount effect, i.e. inside
  // render(): constructed would already be 1 here.
  it('paints the panel before the xterm module lands, then boots the engine', async () => {
    const { container } = render(<TerminalSurface cwd="/x" />)
    expect(container.firstElementChild).not.toBeNull()
    expect(lazyProbe.constructed).toBe(0)
    await waitFor(() => expect(lazyProbe.constructed).toBe(1))
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_open', expect.anything()),
    )
  })

  it('opens a PTY on mount', async () => {
    render(<TerminalSurface />)

    // Opened at xterm's measured size so the shell agrees with the renderer
    // from the first byte (cols/rows forwarded through pty_open).
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_open', {
        cols: expect.any(Number),
        rows: expect.any(Number),
        label: undefined,
      }),
    )
  })

  // Font (macOS report 2026-09-07): bare `monospace` makes WKWebView render
  // Courier — visibly wrong next to Terminal.app's SF Mono. The surface must
  // pass the platform terminal-mono STACK so every OS lands on its native
  // terminal font (SF Mono / Consolas / DejaVu Sans Mono).
  it('configures xterm with the platform terminal font stack', async () => {
    render(<TerminalSurface />)

    // The engine boots asynchronously (lazy terminal boot), so the options
    // land after the module load — wait for the constructor to have run.
    await waitFor(() => expect(terminalOpts).not.toBeNull())
    expect(terminalOpts?.fontFamily).toContain('ui-monospace')
    expect(terminalOpts?.fontFamily).toContain('monospace')
    // `monospace` alone would be the regression: it must be the LAST resort
    // of a list, never the whole value.
    expect(terminalOpts?.fontFamily?.split(',')[0].trim()).not.toBe('monospace')
  })

  it('forwards the panel label so notifications can name the origin', async () => {
    render(<TerminalSurface label="main · left" />)

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_open', {
        cols: expect.any(Number),
        rows: expect.any(Number),
        label: 'main · left',
      }),
    )
  })

  // --- ConPTY declaration (#143, "term bug 2") ------------------------------
  //
  // A Windows local panel's bytes come out of ConPTY, which breaks the Unix
  // pty contract xterm assumes (grown rows arrive as empty viewport rows, not
  // scrollback). xterm's workarounds activate only when the app declares the
  // host via `windowsPty` — without it, TUI redraws landed on rows xterm had
  // wrapped/shifted and the screen overprinted ("crooked terminal"). The
  // declaration is LOCAL-panel-only: an SSH panel's bytes come from the
  // server's Unix pty, and claiming ConPTY for them would garble a normal
  // Unix stream.
  //
  // jsdom exposes no `navigator.userAgentData`, so the UA-CH probe resolves
  // null and the option takes its unknown-era fallback build — the exact
  // value is pinned to make regressions legible.

  const WIN_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
  const MAC_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'

  afterEach(() => {
    // The UA overrides below land on the navigator instance; deleting them
    // hands the browser default back so the next test stays unpolluted.
    delete (window.navigator as { userAgent?: string }).userAgent
  })

  it('declares the ConPTY host for a local panel on Windows', async () => {
    Object.defineProperty(window.navigator, 'userAgent', { value: WIN_UA, configurable: true })
    render(<TerminalSurface />)

    await waitFor(() => expect(terminalOpts).not.toBeNull())
    expect(terminalOpts?.windowsPty).toEqual({ backend: 'conpty', buildNumber: 19045 })
  })

  it('never declares ConPTY for a remote panel on Windows (Unix pty on the server)', async () => {
    Object.defineProperty(window.navigator, 'userAgent', { value: WIN_UA, configurable: true })
    render(<TerminalSurface sshTarget="adam@example.com" />)

    await waitFor(() => expect(terminalOpts).not.toBeNull())
    expect(terminalOpts?.windowsPty).toBeUndefined()
  })

  it('never declares ConPTY off Windows (macOS panel)', async () => {
    Object.defineProperty(window.navigator, 'userAgent', { value: MAC_UA, configurable: true })
    render(<TerminalSurface />)

    await waitFor(() => expect(terminalOpts).not.toBeNull())
    expect(terminalOpts?.windowsPty).toBeUndefined()
  })

  // Bug (2026-08-30, Windows/ConPTY screenshot): a fit that runs between the
  // first fit and the onResize registration (the ResizeObserver's initial
  // callback fires before pty_open resolves) changes xterm's geometry but
  // sends NO resize — the handler does not exist yet — so the shell stays at
  // stale open-time dimensions forever: lines cut off at the right edge,
  // output overwriting mid-screen, `clear` clearing only part of the view.
  // Contract: AFTER the open resolves, the component must send one explicit
  // resize with the CURRENT dimensions, so shell and renderer agree no matter
  // what happened while the open was in flight.
  it('sends an explicit pty_resize with current dimensions after open', async () => {
    render(<TerminalSurface />)

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_resize', {
        id: PANEL_ID,
        cols: 80,
        rows: 24,
      }),
    )
  })

  // --- Resize reconciliation (#143, the 174x40 vs 160x38 report) ------------
  //
  // The numbers from the bug report: the child believed 174x40 while xterm
  // held 160x38 — a resize that never reached ConPTY at a cold start. The
  // open round-trip takes seconds (daemon), the fit that runs during it has
  // no onResize handler to report through yet, and the repair resize after
  // the open swallowed its own failure (`void invoke`). Contract: a resize
  // that fails is VISIBLE and does not stick — the periodic paint tick
  // re-sends the current geometry until the shell agrees with the renderer.

  it('re-sends the resize on the next tick after a failed one', async () => {
    ptyResizeError = new Error('daemon dropped the resize (cold start)')
    vi.useFakeTimers()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<TerminalSurface />)

    await vi.advanceTimersByTimeAsync(100)
    const resizeCalls = () => invokeMock.mock.calls.filter(([cmd]) => cmd === 'pty_resize')
    expect(resizeCalls().length).toBe(1) // the post-open resize — the failed one

    // The drop must be visible, not silent glue.
    expect(errorSpy).toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(4000)
    // + the 50 ms debounce of the tick's own re-send
    await vi.advanceTimersByTimeAsync(100)
    expect(resizeCalls().length).toBe(2) // the tick healed it
    expect(resizeCalls()[1][1]).toEqual({ id: PANEL_ID, cols: 80, rows: 24 })
    errorSpy.mockRestore()
  })

  it('does not re-send resizes while the shell already agrees', async () => {
    vi.useFakeTimers()
    render(<TerminalSurface />)

    await vi.advanceTimersByTimeAsync(100)
    const resizeCalls = () => invokeMock.mock.calls.filter(([cmd]) => cmd === 'pty_resize')
    expect(resizeCalls().length).toBe(1)

    await vi.advanceTimersByTimeAsync(8000)
    expect(resizeCalls().length).toBe(1) // consistent geometry costs nothing
  })

  // --- Post-resize redraw resync (#143, the claude-agents-only crooked) -----
  //
  // Probe evidence (cc-capture.bin, 2026-12-13): Claude Code DOES re-layout
  // at the new width after a resize, but ConPTY's repaint of the OLD width
  // wraps inside the new grid and shifts the rows by the wrap remainder —
  // Ink's cursor anchor desyncs from the real grid and every later frame
  // draws displaced. The user remedy for a garbled pane is Ctrl+L (clear +
  // full redraw), which re-anchors the app's UI. Automated: right after a
  // resize lands on a Windows local panel, ask who owns the foreground; a
  // Node/Ink process (Claude Code) gets ONE Ctrl+L. PowerShell and friends
  // (which re-read the console size every frame) must NOT receive it.

  it('sends Ctrl+L to a Node foreground process after a successful resize on Windows', async () => {
    Object.defineProperty(window.navigator, 'userAgent', { value: WIN_UA, configurable: true })
    panelProcessName = 'node.exe'
    vi.useFakeTimers()
    render(
      <TerminalSurface context={{ workspaceId: 'ws', tabId: 't', panelId: 'p-1' }} />,
    )

    await vi.advanceTimersByTimeAsync(500)
    expect(invokeMock).toHaveBeenCalledWith('pty_write', {
      id: PANEL_ID,
      data: '\x0c',
    })
  })

  it('leaves non-Node foreground processes alone (no Ctrl+L into PowerShell)', async () => {
    Object.defineProperty(window.navigator, 'userAgent', { value: WIN_UA, configurable: true })
    panelProcessName = 'powershell.exe'
    vi.useFakeTimers()
    render(
      <TerminalSurface context={{ workspaceId: 'ws', tabId: 't', panelId: 'p-1' }} />,
    )

    await vi.advanceTimersByTimeAsync(500)
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === 'pty_write'),
    ).toHaveLength(0)
  })

  it('writes matching-id PTY output to xterm', async () => {
    render(<TerminalSurface />)
    await waitFor(() => expect(outputHandler).not.toBeNull())

    act(() => {
      outputHandler!({ payload: { id: PANEL_ID, data: btoa('hi') } }) // "hi"
    })

    // Output is coalesced into one write per animation frame (Phase 20 / #21),
    // so the bytes arrive on the next frame rather than synchronously — still
    // byte-identical, just deferred for responsiveness under heavy output.
    await waitFor(() =>
      expect(writeMock).toHaveBeenCalledWith(new Uint8Array([104, 105])),
    )
  })

  it('ignores PTY output for other panel ids', async () => {
    render(<TerminalSurface />)
    await waitFor(() => expect(outputHandler).not.toBeNull())

    act(() => {
      outputHandler!({ payload: { id: 999, data: btoa('X') } })
    })

    expect(writeMock).not.toHaveBeenCalled()
  })

  it('forwards keystrokes to pty_write', async () => {
    render(<TerminalSurface />)
    await waitFor(() => expect(onDataMock).toHaveBeenCalled())

    const onData = onDataMock.mock.calls[0][0] as (data: string) => void
    act(() => onData('ls\n'))

    expect(invokeMock).toHaveBeenCalledWith('pty_write', {
      id: PANEL_ID,
      data: 'ls\n',
    })
  })

  it('closes the PTY and disposes xterm on unmount', async () => {
    const { unmount } = render(<TerminalSurface />)
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_open', {
        cols: expect.any(Number),
        rows: expect.any(Number),
        label: undefined,
      }),
    )

    unmount()

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_close', { id: PANEL_ID }),
    )
    expect(disposeMock).toHaveBeenCalled()
  })

  // Sleep (v2.1.0 PO round 4, ref #162): a panel that reads ASLEEP at
  // teardown was SLEPT, not closed — Sleep removed the element through the
  // plain close ops, but its PTY is SUSPENDED and must stay that way in the
  // background. The unmount skips pty_close; xterm still disposes.
  it('skips pty_close on unmount when the asleep getter reads true', async () => {
    const { unmount } = render(<TerminalSurface asleep={() => true} />)
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_open', {
        cols: expect.any(Number),
        rows: expect.any(Number),
        label: undefined,
      }),
    )

    unmount()

    // Give every pending microtask a chance to (wrongly) fire the close.
    await act(async () => {})

    expect(invokeMock).not.toHaveBeenCalledWith('pty_close', { id: PANEL_ID })
    expect(disposeMock).toHaveBeenCalled()
  })

  // The getter is read LIVE at teardown, not snapped at render: a panel that
  // was awake through its whole life closes normally.
  it('still closes the PTY when the asleep getter reads false at unmount', async () => {
    const { unmount } = render(<TerminalSurface asleep={() => false} />)
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_open', {
        cols: expect.any(Number),
        rows: expect.any(Number),
        label: undefined,
      }),
    )

    unmount()

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_close', { id: PANEL_ID }),
    )
  })

  // --- Complete restart (#144) ----------------------------------------------
  //
  // "Restart this terminal pane completely": the tab context menu bumps the
  // `restartToken` prop, and the surface must answer with a FULL teardown —
  // the old PTY closed, xterm disposed — followed by a fresh boot (new PTY,
  // fresh shell), exactly like unmount + mount. The report of the new handle
  // arrives through onOpened as with any boot.

  it('restarts completely when restartToken changes: old PTY closed, fresh one opened', async () => {
    const onOpened = vi.fn()
    const { rerender } = render(<TerminalSurface onOpened={onOpened} />)
    await waitFor(() => expect(onOpened).toHaveBeenCalledTimes(1))

    rerender(<TerminalSurface onOpened={onOpened} restartToken={1} />)

    // A fresh boot happened (a second open + a second handle report)...
    await waitFor(() => expect(onOpened).toHaveBeenCalledTimes(2))
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === 'pty_open'),
    ).toHaveLength(2)
    // ...and the OLD session was torn down (closed + disposed), not reused.
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_close', { id: PANEL_ID }),
    )
    expect(disposeMock).toHaveBeenCalled()
  })

  it('does not restart when rerendering without a token change', async () => {
    const onOpened = vi.fn()
    const { rerender } = render(<TerminalSurface onOpened={onOpened} label="a" />)
    await waitFor(() => expect(onOpened).toHaveBeenCalledTimes(1))

    rerender(<TerminalSurface onOpened={onOpened} label="b" />)
    rerender(<TerminalSurface onOpened={onOpened} label="b" focused />)

    await act(async () => {
      await new Promise((r) => setTimeout(r, 25))
    })
    expect(onOpened).toHaveBeenCalledTimes(1)
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === 'pty_open'),
    ).toHaveLength(1)
  })

  // --- Phase 16: SSH parity (Issue #17, AC3) --------------------------------
  //
  // A remote panel (sshTarget set) must behave like a local one: it opens via
  // the SSH command family, listens on the SSH output event, forwards keys to
  // ssh_write, and closes via ssh_close. The component picks the family from the
  // presence of `sshTarget` — one component, two transports, same shape.

  it('opens an SSH panel when sshTarget is provided', async () => {
    render(<TerminalSurface sshTarget="adam@example.com" />)

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('ssh_open', {
        target: 'adam@example.com',
        cols: expect.any(Number),
        rows: expect.any(Number),
        label: undefined,
      }),
    )
    // And it must NOT have opened a local PTY.
    expect(invokeMock).not.toHaveBeenCalledWith('pty_open', expect.anything())
  })

  // --- #77 (v1.6.0): the Settings default shell rides pty_open --------------
  //
  // The picker's saved value must reach the PTY-open invoke VERBATIM (it is
  // the exact command the backend spawns); without a configured shell the
  // open args stay as before, and a remote panel NEVER carries a shell — the
  // remote default shell is the server's call.

  it('passes a configured shell to pty_open verbatim (#77)', async () => {
    render(<TerminalSurface shell="/usr/bin/fish" />)

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('pty_open', {
        cwd: undefined,
        shell: '/usr/bin/fish',
        cols: expect.any(Number),
        rows: expect.any(Number),
        label: undefined,
      }),
    )
  })

  it('sends no shell for a local panel when none is configured (#77)', async () => {
    render(<TerminalSurface />)

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('pty_open', expect.anything()))
    const args = invokeMock.mock.calls.find((c) => c[0] === 'pty_open')?.[1] as Record<
      string,
      unknown
    >
    expect(args).not.toHaveProperty('shell')
  })

  it('never sends a shell for an SSH panel, even when one is configured (#77)', async () => {
    render(<TerminalSurface sshTarget="adam@example.com" shell="/usr/bin/fish" />)

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('ssh_open', expect.anything()))
    const args = invokeMock.mock.calls.find((c) => c[0] === 'ssh_open')?.[1] as Record<
      string,
      unknown
    >
    expect(args).not.toHaveProperty('shell')
  })

  it('forwards keystrokes to ssh_write for a remote panel', async () => {
    render(<TerminalSurface sshTarget="adam@example.com" />)
    await waitFor(() => expect(onDataMock).toHaveBeenCalled())

    const onData = onDataMock.mock.calls[0][0] as (data: string) => void
    act(() => onData('ls\n'))

    expect(invokeMock).toHaveBeenCalledWith('ssh_write', {
      id: PANEL_ID,
      data: 'ls\n',
    })
  })

  it('writes matching-id SSH output to xterm', async () => {
    render(<TerminalSurface sshTarget="adam@example.com" />)
    await waitFor(() => expect(outputHandler).not.toBeNull())

    act(() => {
      outputHandler!({ payload: { id: PANEL_ID, data: btoa('hi') } }) // "hi"
    })

    // Coalesced into a per-frame write (Phase 20 / #21).
    await waitFor(() =>
      expect(writeMock).toHaveBeenCalledWith(new Uint8Array([104, 105])),
    )
  })

  it('closes via ssh_close on unmount for a remote panel', async () => {
    const { unmount } = render(<TerminalSurface sshTarget="adam@example.com" />)
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('ssh_open', expect.anything()),
    )

    unmount()

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('ssh_close', { id: PANEL_ID }),
    )
  })

  // --- Phase 16: SSH error handling (Issue #17, AC1 + AC2) ------------------
  //
  // A connection failure must surface a clear, user-readable error (AC1) and
  // must NOT leave the UI hanging on a blank panel (AC2). Two failure shapes:
  //   - synchronous: ssh_open rejects (bad target / empty host) — the rejected
  //     invoke must be caught and shown.
  //   - asynchronous: the session connects, then ssh exits 255 — the backend
  //     emits `ssh_exit { error }` and the panel shows it.

  it('shows an error instead of hanging when ssh_open rejects', async () => {
    sshOpenError = 'SSH host is empty'
    const { container } = render(<TerminalSurface sshTarget="adam@example.com" />)

    await waitFor(() => {
      expect(container.textContent).toContain('SSH host is empty')
    })
  })

  it('shows an error when a connected session exits with an ssh_exit event', async () => {
    const { container } = render(<TerminalSurface sshTarget="adam@example.com" />)
    await waitFor(() => expect(sshExitHandler).not.toBeNull())

    act(() => {
      sshExitHandler!({
        payload: { id: PANEL_ID, error: 'Could not connect to example.com.' },
      })
    })

    await waitFor(() => {
      expect(container.textContent).toContain('Could not connect to example.com')
    })
  })

  it('ignores ssh_exit events for other panel ids', async () => {
    const { container } = render(<TerminalSurface sshTarget="adam@example.com" />)
    await waitFor(() => expect(sshExitHandler).not.toBeNull())

    act(() => {
      sshExitHandler!({ payload: { id: 999, error: 'other panel died' } })
    })

    expect(container.textContent).not.toContain('other panel died')
  })
})

// Clickable links in the terminal (#169): umux loads @xterm/addon-web-links
// with the engine and wires its click handler to the opener plugin, so a
// click on ANY URL the terminal renders opens the system browser — the same
// path the sidebar ports tooltip uses (#72), never window.open.
describe('TerminalSurface — clickable links (#169)', () => {
  it('attaches the web-links addon with a click handler', async () => {
    render(<TerminalSurface cwd="/x" />)
    await waitFor(() => expect(webLinksHandler.handler).toBeTypeOf('function'))
  })

  it('opens a clicked URL through the opener plugin', async () => {
    render(<TerminalSurface cwd="/x" />)
    await waitFor(() => expect(webLinksHandler.handler).toBeTypeOf('function'))

    // The addon fires this for a real user click on a rendered URL:
    // (event, uri) — the surface only consumes the URI.
    act(() => {
      webLinksHandler.handler!({} as MouseEvent, 'http://localhost:5174/')
    })

    expect(openUrlMock).toHaveBeenCalledTimes(1)
    expect(openUrlMock).toHaveBeenCalledWith('http://localhost:5174/')
  })
})
