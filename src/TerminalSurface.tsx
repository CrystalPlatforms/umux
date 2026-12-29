// TerminalSurface — wraps xterm.js for a single panel.
//
// Phase 2 / Issue #3 tracer bullet: one panel hosts a real local shell.
//   - On mount: open a PTY via the `pty_open` command.
//   - Output:  listen for `pty_output` events filtered by panel id and write
//              the raw bytes to xterm.
//   - Input:   xterm.onData (keystrokes) -> `pty_write` command.
//   - Resize:  xterm.onResize + window resize -> `pty_resize` command, kept in
//              sync via the FitAddon.
//
// This is integration glue verified manually by Adam on Ubuntu/Wayland; it is
// not unit-tested (xterm needs a real rendering surface). The behaviorally
// testable core of this slice lives in PtyService (Rust, cargo tests).

import { useEffect, useRef, useState } from 'react'
// TYPE-ONLY import (quickupdate 2026-11-18): the runtime engine arrives
// lazily — see loadTerminalEngine below. The static import used to pull all
// of xterm.js into the app's FIRST parse, so the whole UI waited on the
// terminal library before painting anything.
import type { Terminal as XTerm } from '@xterm/xterm'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import '@xterm/xterm/css/xterm.css'
import { clipboardAction } from './clipboardShortcut'
import { WriteBatcher } from './WriteBatcher'
import { canUseWebglRenderer, rendererKind, terminalFontFamily } from './gpuRenderer'
import { windowsPtyOption } from './windowsPty'
import { stableFit } from './stableFit'

// Lazy terminal engine (quickupdate 2026-11-18, the boot-speed HITL): the
// app shell must paint before the terminal library parses. xterm.js + the
// webgl addon are the heaviest modules umux ships; loading them on the
// FIRST panel mount — a microtask after the first paint — moves hundreds of
// milliseconds of parse work OFF the critical path of opening the window.
// The CSS stays static (tiny, and the terminal area is styled from the first
// frame). Subsequent mounts hit the module cache: no second load, ever.
// (addon-fit left the engine load in #143: the fit it computed flapped the
// column count on fractional-DPR Windows — see stableFit.)
function loadTerminalEngine() {
  return Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-webgl'),
    // #169: URL detection for rendered terminal text. Same lazy path — the
    // addon is small but it is still parse work the first paint must not
    // wait for.
    import('@xterm/addon-web-links'),
  ] as const)
}

// Decode the base64 `pty_output` payload (perf audit 2026-09-05: the wire used
// to carry a JSON array of numbers — ~4x the bytes per chunk and much slower
// for the webview to parse; Windows felt every byte of that).
function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

// Terminal font — per-platform, decided in gpuRenderer.ts (terminalFontFamily):
// macOS keeps `ui-monospace` (SF Mono in WKWebView, the 2026-09-07 report);
// Windows pins real families (`ui-monospace` resolution drifted to Cascadia
// Mono and the mis-measured cell width squished the whole grid — #143).

export function TerminalSurface({
  label,
  sshTarget,
  cwd,
  shell,
  focused,
  context,
  restartToken,
  asleep,
  onActivity,
  onCompletion,
  onViewportResize,
  onUserInput,
  onOpened,
}: {
  label?: string
  // When set, this panel opens a remote shell over SSH (the `ssh_*` command
  // family + `ssh_output` event) instead of a local PTY. One component, two
  // transports, the same shape (open → id; output filtered by id; write/resize/
  // close by id) so a remote panel behaves like a local one (Phase 16 / AC3).
  sshTarget?: string
  // Working directory the shell should start in (v0.2 Phase 5 / #29 session
  // restore). Local panels only — a remote shell's cwd is the server's call.
  // Consumed once, at PTY open time (the effect below runs per mount).
  cwd?: string
  // The shell binary/command this local panel spawns through (#77, v1.6.0):
  // the Settings default shell, passed to `pty_open` VERBATIM. Local panels
  // only — a remote shell is always the server's default, so a configured
  // shell is never sent over SSH. Undefined = Auto (the backend fallback
  // chain). Consumed once, at PTY open time.
  shell?: string
  // This panel is THE active surface (the focused pane of the active tab of
  // the active workspace). Every flip to true pulls keyboard focus into the
  // terminal — switching workspace or tab makes it typable immediately, no
  // extra click (HITL, #53 fix round).
  focused?: boolean
  // Where this panel lives (#86, v1.7.0): the ids ride pty_open so a
  // Storestation-owned session is recorded under them and can be re-bound
  // after a relaunch. Local panels only — an SSH panel has no daemon
  // session. Absent = the backend treats the panel as unregistered (always
  // Optional; older callers unchanged).
  context?: { workspaceId: string; tabId: string; panelId: string }
  // Complete restart (#144): the tab context menu bumps this token, and the
  // mount effect below re-runs — full teardown (PTY closed, xterm disposed)
  // followed by a fresh boot (new shell, fresh PTY). Any value change works;
  // a running counter per tab is what the shell sends. Absent = the effect
  // runs once per mount, as it always has.
  restartToken?: number
  // The Sleep action (v2.1.0 PO round 4, ref #162): Sleep IS Close — the
  // host removes the element through the plain close ops, and the ONE
  // difference underneath is that the panels' PTYs are SUSPENDED
  // (pty_suspend) instead of killed. This prop is the LIVE getter the
  // surface consults at TEARDOWN time: a panel that reads true there was
  // slept, not closed — its PTY must stay suspended in the backend, so the
  // teardown skips the close invoke. A getter, not a captured boolean: the
  // slept panel unmounts in the very commit that would first render it
  // asleep, so a value snapped at render would always miss.
  asleep?: () => boolean
  // Reports the backend PTY/SSH id assigned to this surface (v0.2 Phase 4
  // / #28): this component owns the panelId↔ptyId mapping, and the close-
  // confirmation check needs it ("is a live process running in THIS panel?").
  onOpened?: (ptyId: number) => void
  // Per-panel status signals (v0.2 Phase 2 / #26). This surface is the only
  // place that knows which PTY id the panel owns, so it translates transport
  // events into panel-level callbacks for the parent's status machines:
  //   onActivity   any output chunk arrived for THIS panel (content-agnostic —
  //                the bytes are never inspected, only their arrival counted)
  //   onCompletion an OSC completion event fired for THIS panel
  onActivity?: (bytes: number) => void
  onCompletion?: () => void
  // The user typed in this panel — per the issue, "focusing OR TYPING clears
  // needs-attention". Typing `/exit` acknowledges instantly (HITL round 3/4).
  onUserInput?: (submitted: boolean) => void
  // The terminal's geometry changed at xterm level (workspace reveal, window
  // or split resize). The resize triggers a shell/TUI repaint (SIGWINCH) whose
  // bytes are NOT agent work — the status machine suppresses them for a short
  // window after this signal (HITL #1: workspace-switch flicker).
  onViewportResize?: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  // The live xterm instance, surfaced so the `focused` prop below can pull
  // keyboard focus into it (the instance is created inside the mount effect).
  const termRef = useRef<XTerm | null>(null)
  // A connection failure (sync ssh_open rejection, or an async `ssh_exit` event
  // carrying a failure message) sets this; the panel then shows a clear error
  // instead of a blank, dead surface (Phase 16 / Issue #17, AC1 + AC2).
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (container == null) return

    // The engine load is ASYNC now, so the effect's real teardown is built
    // inside the continuation. The synchronous cleanup only flips the flags:
    // `cancelled` aborts a continuation that has not built anything yet
    // (StrictMode's double mount in dev), `teardown` releases everything the
    // continuation did build.
    let cancelled = false
    let teardown: (() => void) | null = null

    const boot = async () => {
      const [{ Terminal }, { WebglAddon }, { WebLinksAddon }] = await loadTerminalEngine()
      if (cancelled) return

      // The transport decides the command/event family (see the open section
      // below), but ALSO the terminal options: only a LOCAL panel's bytes come
      // out of ConPTY, so only a local panel may declare it (#143).
      const isRemote = sshTarget !== undefined

      // #143 ("term bug 2"): declare the ConPTY host for local panels on
      // Windows. Without the declaration xterm interprets ConPTY's stream with
      // Unix pty semantics and TUI redraws land on wrapped/shifted rows — the
      // crooked, overprinted screens of the bug report. The declaration is a
      // static per-platform fact (portable-pty always hosts ConPTY on Windows)
      // and takes the LEGACY branch — see windowsPty.ts for the bisection that
      // settled it. Remote panels are excluded: the server's pty is an
      // ordinary Unix one, and claiming ConPTY for it would corrupt a
      // perfectly ordinary stream.
      const windowsPty = isRemote
        ? undefined
        : windowsPtyOption(navigator.userAgent)

      const term = new Terminal({
        fontFamily: terminalFontFamily(navigator.userAgent),
        fontSize: 14,
        // Bounded scrollback (Phase 20 / #21, AC2): cap retained lines so a long
        // heavy-output session can't grow memory without limit. xterm's default
        // is 1000; we set it explicitly so the cap is intentional, not accidental.
        scrollback: 1000,
        ...(windowsPty != null ? { windowsPty } : {}),
      })
      termRef.current = term
      term.open(container)

      // GPU renderer (perf audit 2026-09-05): xterm's default DOM renderer
      // touches layout per painted cell; the WebGL addon draws the viewport on
      // the GPU, which is the difference between smooth and janky output on
      // Windows WebView2. Only CHROMIUM-based webviews get it: Apple WebKit
      // (macOS WKWebView) and WebKitGTK (Linux) create the WebGL context but
      // paint a black canvas — prompt invisible, keystrokes still work
      // (xtermjs/xterm.js#3575, macOS regression 2026-09-07). On Chromium
      // context loss (GPU reset, driver churn, or too many live contexts once
      // many panels are open) the addon is dropped and xterm falls back to the
      // DOM renderer — degraded but never broken.
      let webgl: InstanceType<typeof WebglAddon> | undefined
      if (canUseWebglRenderer(navigator.userAgent)) {
        try {
          webgl = new WebglAddon()
          webgl.onContextLoss(() => {
            webgl?.dispose()
            webgl = undefined
          })
          term.loadAddon(webgl)
        } catch {
          webgl = undefined // no usable WebGL: the DOM renderer still works
        }
      }

      // Clickable links (#169): the addon detects URLs in the rendered grid
      // (all schemes it recognizes — http/https and friends, not just
      // localhost) and hands each CLICK to the handler below. The click goes
      // to the opener plugin — the same system-browser path the sidebar
      // ports tooltip uses (#72) — never window.open, which the webview
      // would silently drop. Drag-select stays untouched: the addon fires
      // the handler only on a plain click on a link, not on a selection.
      const links = new WebLinksAddon((_event, uri) => {
        void openUrl(uri).catch((err: unknown) =>
          console.error('open link failed:', err),
        )
      })
      term.loadAddon(links)

      // The terminal clipboard paths, extracted so the keyboard chords AND
      // the menu entries (below) run the EXACT same code (v2.3.0 plan
      // decision 4 — one execution story for copy/paste).
      const copySelection = () => {
        const selection = term.getSelection()
        if (selection) {
          // The OS-level clipboard FIRST (HITL 2026-11-07, the Wayland
          // report: WebKitGTK's webview clipboard is ISOLATED from the
          // system one — text copied here was invisible to other apps).
          // The webview API stays as the fallback, so Windows/macOS
          // behavior is unchanged when the plugin is unreachable.
          invoke<string>('plugin:clipboard-manager|write_text', { contents: selection })
            .catch(() => void navigator.clipboard?.writeText(selection))
        }
      }
      const pasteFromClipboard = () => {
        const pluginPaste = () =>
          invoke<string>('plugin:clipboard-manager|read_text', {})
            .then((text) => {
              if (text) term.paste(text)
            })
            .catch((err: unknown) =>
              console.error('paste failed (Ctrl+V still works):', err),
            )
        navigator.clipboard
          ?.readText()
          .then((text) => {
            // Empty does NOT mean "empty clipboard" on Wayland — WebKitGTK
            // answers with "" for any SYSTEM clipboard content it cannot
            // see, so an empty answer falls through to the OS-level read.
            if (text) term.paste(text)
            else void pluginPaste()
          })
          .catch(() => void pluginPaste())
      }

      // Ctrl+Shift+C copies the current selection to the clipboard instead of
      // reaching the shell; Ctrl+Shift+V pastes (HITL 2026-09-10 — the chord
      // used to sit on split-vertical, so pasting split the pane); everything
      // else (including plain Ctrl+C, which must stay SIGINT, and plain
      // Ctrl+V, xterm's native paste) passes through to the PTY (Phase 19 /
      // HITL). Returning false swallows the key from xterm so it is not
      // forwarded via onData.
      term.attachCustomKeyEventHandler((event) => {
        if (event.type !== 'keydown') return true
        const action = clipboardAction(event)
        if (action === 'copy') {
          copySelection()
          return false
        }
        if (action === 'paste') {
          // Chromium (WebView2) binds Ctrl+Shift+V to its own native
          // paste-plain-text command and fires a DOM `paste` event on xterm's
          // textarea — without preventDefault the text lands TWICE on Windows
          // (once natively, once via term.paste below). WebKitGTK and macOS
          // don't bind the chord, so this is a no-op there. Note xterm ignores
          // this handler's return value for native behavior: `return false`
          // only stops the key from reaching the PTY, it cannot stop the paste
          // event. A blocked clipboard read (WebView2 permission) logs and
          // leaves plain Ctrl+V as the paste path — the key is swallowed
          // either way.
          event.preventDefault()
          pasteFromClipboard()
          return false
        }
        return true
      })

      // The ☰ menu's Edit entries (v2.3.0 plan F4, decision 4): the shell
      // ADDRESSES the focused panel over a window CustomEvent, and this
      // surface answers only when the event carries its own panel id —
      // running the exact copy/paste paths above. The map's mac flavor uses
      // the OS Edit roles instead, so on macOS nothing dispatches here.
      const onMenuClipboard = (e: Event) => {
        const detail = (
          e as CustomEvent<{ panelId?: string; action?: 'copy' | 'paste' }>
        ).detail
        if (detail?.panelId !== context?.panelId) return
        if (detail.action === 'copy') copySelection()
        else if (detail.action === 'paste') pasteFromClipboard()
      }
      window.addEventListener('umux:menu-clipboard', onMenuClipboard)

      // Fit only when the container actually has size. A hidden workspace is
      // display:none, so the container reports 0×0 — fitting there would
      // SIGWINCH the shell into a degenerate grid and a reveal re-fits via
      // the ResizeObserver anyway (HITL round 6, the frozen-agent fix).
      //
      // #143: the fit itself is stableFit (whole-device-pixel quantization),
      // NOT addon-fit. The addon divided css px by css px, and the browser's
      // measured cell width drifts sub-pixel between reads at a fractional
      // DPR — floor() turned that noise into whole-column flaps (178↔180),
      // every flap a resize, the boot storm of them permanently desyncing
      // Ink-based CLIs (Claude Code drew crooked from then on). Quantized to
      // device pixels, the whole drift band rounds to one cell value: one box
      // yields one grid, the flap cannot exist. term.resize fires only on an
      // actual change, so repeated observers cost nothing.
      let fitRan = 0
      let fitSkipped = 0
      const fitIfVisible = () => {
        if (container.clientWidth === 0 || container.clientHeight === 0) {
          fitSkipped++
          return
        }
        const core = (
          term as unknown as {
            _core?: {
              _renderService?: {
                dimensions?: { css?: { cell?: { width?: number; height?: number } } }
              }
            }
          }
        )._core
        const cell = core?._renderService?.dimensions?.css?.cell
        if (cell == null || cell.width == null || cell.height == null) return
        const rect = container.getBoundingClientRect()
        const next = stableFit(
          rect.width,
          rect.height,
          cell.width,
          cell.height,
          window.devicePixelRatio || 1,
        )
        if (next == null) return
        fitRan++
        if (next.cols !== term.cols || next.rows !== term.rows) {
          term.resize(next.cols, next.rows)
        }
      }

      fitIfVisible()

      let panelId: number | null = null
      // Buffer output chunks that arrive before our panel id is known, so we don't
      // drop the shell's initial prompt due to the open/listen race.
      const pending: Array<{ id: number; data: string }> = []
      let disposed = false

      // --- Resize sends that cannot silently fail (#143) -----------------------
      //
      // The bug report's numbers: the child believed 174x40 while xterm held
      // 160x38. The open round-trip takes seconds (daemon), a fit that runs
      // during it has no onResize handler yet, and the repair resize after
      // the open used `void invoke` — a dropped request (a cold-start daemon
      // hiccup) stayed swallowed FOREVER, leaving the shell at a stale size.
      // So: every send tracks the geometry it carried, failures reset the
      // tracking loudly, and the 4 s paint tick below re-sends whenever the
      // tracked geometry disagrees with xterm's current one — the shell and
      // the renderer converge no matter which moment dropped the message.
      // Sends are also DEBOUNCED (trailing 50 ms): a fit flap or a window
      // drag must reach the shell as ONE resize, not a burst — a burst of
      // near-identical resizes is what permanently desyncs Ink-based CLIs'
      // cursor bookkeeping (the Claude Code half of the crooked screens).
      let lastResized: { cols: number; rows: number } | null = null
      let resizeTimer = 0
      let pendingResize: { cols: number; rows: number } | null = null
      const sendResize = (cols: number, rows: number) => {
        if (panelId == null) return
        pendingResize = { cols, rows }
        window.clearTimeout(resizeTimer)
        resizeTimer = window.setTimeout(() => {
          const dims = pendingResize
          pendingResize = null
          if (dims == null || panelId == null) return
          lastResized = dims
          void invoke(resizeCmd, { id: panelId, cols: dims.cols, rows: dims.rows })
            .then(() => {
              // #143: ConPTY's post-resize repaint re-emits OLD-width lines,
              // the terminal wraps them inside the new grid, and the wrap
              // remainder shifts every row by it — Ink-based CLIs (Claude
              // Code) lose their cursor anchor and draw displaced FOREVER,
              // even though they re-layout at the correct width (proven in
              // the captured byte stream). The user's remedy for a garbled
              // pane is Ctrl+L — the app clears and redraws its UI from a
              // fresh anchor. Automate it: Windows local panels only, and
              // only when the foreground process is Node/Ink (Claude Code);
              // PowerShell re-reads the console size every frame and must
              // not receive stray keystrokes.
              if (windowsPty == null) return
              return invoke<Array<{ panelId?: string; process?: string | null }>>(
                'panel_processes',
                { panels: [{ panelId: context?.panelId, ptyId: panelId }] },
              )
                .then((answers) => {
                  const mine = answers.find(
                    (a) => a.panelId === context?.panelId,
                  )
                  const proc = (mine?.process ?? '').toLowerCase()
                  if (proc.includes('node') || proc.includes('claude')) {
                    void invoke(writeCmd, { id: panelId, data: '\x0c' })
                  }
                })
                .catch(() => {})
            })
            .catch((e) => {
              lastResized = null // disagree again: the next tick re-sends
              console.error('pty_resize failed — retrying on the next tick:', e)
            })
        }, 50)
      }

      // Pick the command/event family from the transport. A remote panel (sshTarget
      // set) uses the ssh_* family + ssh_output event; otherwise the local pty_*
      // family. The two id spaces are disjoint, which is why remote panels need
      // their own event channel (see lib.rs ssh_open). (`isRemote` itself lives
      // above the Terminal construction — it also gates the #143 windowsPty
      // declaration.)
      const openCmd = isRemote ? 'ssh_open' : 'pty_open'
      const outputEvent = isRemote ? 'ssh_output' : 'pty_output'
      const writeCmd = isRemote ? 'ssh_write' : 'pty_write'
      const resizeCmd = isRemote ? 'ssh_resize' : 'pty_resize'
      const closeCmd = isRemote ? 'ssh_close' : 'pty_close'

      // Coalesce output chunks (Phase 20 / #21, AC1 + AC2). Under heavy PTY
      // output the backend fires one `pty_output` event per 4 KB read — hundreds
      // to thousands per second — and writing each straight to xterm forces a
      // parse + re-render every time, janking the UI. The batcher groups the
      // chunks that land inside the same animation frame into ONE term.write, so
      // the render count drops from N-per-frame to at most 1-per-frame; and it
      // flushes the moment 64 KB accumulates, so the in-flight buffer can't grow
      // without bound. Bytes are concatenated in order and never altered, so
      // terminal output stays byte-identical (the pure core is unit-tested in
      // WriteBatcher.test.ts).
      const batcher = new WriteBatcher({
        maxBytes: 64 * 1024,
        maxAgeMs: 16,
        now: () => performance.now(),
      })
      const writeToTerm = (bytes: Uint8Array) => {
        const immediate = batcher.push(bytes)
        if (immediate != null) term.write(immediate)
      }

      // One flush per animation frame drains anything buffered by maxAge. rAF is
      // paused when the tab/window is hidden, so a backgrounded panel stops
      // rendering — exactly what we want.
      let rafId = 0
      const tickFrame = () => {
        const due = batcher.tick()
        if (due != null) term.write(due)
        rafId = requestAnimationFrame(tickFrame)
      }
      rafId = requestAnimationFrame(tickFrame)

      // Pipeline diagnostics (issue #75 hunt): every few seconds report how many
      // characters this panel's DOM holds — total and non-whitespace (a blank
      // grid is all spaces; a painted TUI carries hundreds of visible chars).
      // Numbers only — never content. The backend logs it only while its debug
      // flag file exists, so a normal install pays one tiny no-op invoke.
      // The same tick doubles as the resize reconciler (#143, see sendResize)
      // and, since PO 2026-12-19, as the SELF-HEALING FIT: the fit used to
      // re-run only on container/window resizes, so a one-off cell-measure
      // flip (the webview re-measures its font mid-life) narrowed the grid
      // FOREVER — an empty strip stayed on the right of the pane with the
      // focused pane's accent edge around it ("a weird blue bar"). Re-fit
      // every tick: stableFit's quantization makes a same-input fit a no-op
      // (the healthy grid pays nothing), and a flipped measurement heals
      // within one tick — the reconciler below carries the new geometry to
      // the shell.
      const paintTimer = window.setInterval(() => {
        if (panelId == null) return
        fitIfVisible()
        if (
          pendingResize == null &&
          (lastResized == null || lastResized.cols !== term.cols || lastResized.rows !== term.rows)
        ) {
          sendResize(term.cols, term.rows)
        }
        const text = container.textContent ?? ''
        let visible = 0
        for (const c of text) if (!/\s/.test(c)) visible++
        // HITL 2026-11-19 black-panels diagnosis: the geometry numbers ride
        // the same opt-in debug line — a black panel with full DOM content
        // means the visible layer never laid out, and cols/rows/box tell us
        // which side (fit vs container) skipped it. rows = the DOM renderer's
        // row count; fit counters answer whether the reveal fit fired at all.
        // #143 adds the render LAYER: the cell the renderer actually uses
        // (private service — the same source FitAddon reads), the DPR it
        // measured under, and the active renderer, so a crooked grid names
        // its layer from one log line.
        const core = (
          term as unknown as {
            _core?: {
              _renderService?: {
                dimensions?: { css?: { cell?: { width?: number; height?: number } } }
              }
            }
          }
        )._core
        const cell = core?._renderService?.dimensions?.css?.cell
        void invoke('pty_debug_paint', {
          id: panelId,
          chars: text.length,
          visible,
          cols: term.cols,
          rows: term.rows,
          boxW: container.offsetWidth,
          boxH: container.offsetHeight,
          fitRan,
          fitSkipped,
          cellW: cell?.width,
          cellH: cell?.height,
          dpr: window.devicePixelRatio,
          renderer: rendererKind(navigator.userAgent),
        }).catch(() => {})
      }, 4000)

      const writeIfOurs = (payload: { id: number; data: string }) => {
        if (payload.id === panelId) {
          const bytes = base64ToBytes(payload.data)
          writeToTerm(bytes)
          // Byte-activity signal for the panel's status machine (#26): the
          // chunk's LENGTH is the whole signal — content is never inspected.
          onActivity?.(bytes.length)
        }
      }

      // Subscribe BEFORE opening the PTY: the backend starts emitting the moment
      // the shell spawns, so the listener must be registered first.
      const unlistenP = listen<{ id: number; data: string }>(outputEvent, (event) => {
        if (panelId == null) {
          pending.push(event.payload)
          return
        }
        writeIfOurs(event.payload)
      })

      // Per-panel completion signal (v0.2 Phase 2 / #26): the backend emits
      // `pty_completion` / `ssh_completion` when the OSC parser sees an AI-CLI
      // completion in THIS panel's stream (alongside — independent of — the
      // desktop notification). Same pending pattern as output: the id isn't
      // known until open resolves, so early payloads are buffered.
      const completionEvent = isRemote ? 'ssh_completion' : 'pty_completion'
      const pendingCompletions: Array<{ id: number }> = []
      const completionIfOurs = (payload: { id: number }) => {
        if (disposed) return
        if (payload.id === panelId) onCompletion?.()
      }
      const unlistenCompletionP = listen<{ id: number }>(completionEvent, (event) => {
        if (panelId == null) {
          pendingCompletions.push(event.payload)
          return
        }
        completionIfOurs(event.payload)
      })

      // Remote panels also listen for `ssh_exit`: when the ssh process dies, the
      // backend reports whether it was a connection failure (error message) or a
      // clean/remote-command exit (error=null). Only an error for OUR panel id
      // surfaces a diagnostic; clean exits leave the surface as-is.
      const unlistenExitP = isRemote
        ? listen<{ id: number; error: string | null }>('ssh_exit', (event) => {
            if (disposed) return
            if (event.payload.id !== panelId) return
            if (event.payload.error != null) setError(event.payload.error)
          })
        : Promise.resolve(() => {})

      // Open the PTY (or SSH session) at xterm's measured size so the shell agrees
      // with the renderer from the first byte (see lib.rs pty_open / ssh_open).
      // term.cols/rows are already set by the fit() above. A remote panel passes
      // its target string and NEVER a shell; a local one passes the configured
      // shell (#77) — the key is simply absent when unset (Auto), matching the
      // pre-#77 invoke shape.
      const openArgs = isRemote
        ? { target: sshTarget, cols: term.cols, rows: term.rows, label }
        : {
            cwd,
            ...(shell != null ? { shell } : {}),
            cols: term.cols,
            rows: term.rows,
            label,
            // #86: the rebind ids — present only when the caller knows them.
            ...(context != null
              ? {
                  workspaceId: context.workspaceId,
                  tabId: context.tabId,
                  panelId: context.panelId,
                }
              : {}),
          }
      const opened = invoke<number>(openCmd, openArgs).then((id) => {
        if (disposed) {
          void invoke(closeCmd, { id })
          return
        }
        panelId = id
        // Tell the shell which backend handle this panel owns (#28 close
        // confirmations, #29 cwd snapshots).
        onOpened?.(id)

        // Flush anything that arrived before we knew our id, keeping only ours.
        for (const payload of pending) writeIfOurs(payload)
        pending.length = 0
        for (const payload of pendingCompletions) completionIfOurs(payload)
        pendingCompletions.length = 0

        // Keystrokes from xterm -> backend PTY. Each keystroke is also a user
        // acknowledgement of the panel (clears needs-attention); one carrying
        // Enter additionally reports a PROMPT SUBMITTED (model v2: a present
        // AI CLI is now working on it, even while thinking silently).
        term.onData((data) => {
          onUserInput?.(/[\r\n]/.test(data))
          void invoke(writeCmd, { id: panelId, data })
        })

        // Report terminal geometry changes so the shell re-wraps correctly.
        // Also tell the status machine a resize happened: the repaint the shell
        // does in response is mechanical, not agent activity.
        term.onResize(({ cols, rows }) => {
          onViewportResize?.()
          sendResize(cols, rows)
        })

        // Re-fit now that resize reporting is live, then force one explicit
        // resize with the CURRENT dimensions. Any fit that ran between the first
        // fit (before open) and the onResize registration above changed xterm's
        // geometry without reaching the shell — the handler did not exist yet —
        // leaving it at stale open-time dimensions for the panel's whole life
        // (Windows/ConPTY showed it as lines cut off at the right edge, output
        // overwriting mid-screen, and `clear` clearing only part of the view).
        // The explicit call closes that race: after open, shell and renderer
        // agree, whatever happened while the open was in flight — and if THIS
        // send drops, the paint-tick reconciler re-sends (see sendResize).
        fitIfVisible()
        sendResize(term.cols, term.rows)
      }).catch((e: unknown) => {
        // Synchronous failure (bad target, empty host/user, spawn error): the
        // backend rejects ssh_open with a friendly message. Catch it so the panel
        // shows a diagnostic instead of swallowing an unhandled rejection and
        // leaving a blank, hung surface (AC1 + AC2).
        if (!disposed) {
          setError(e instanceof Error ? e.message : String(e))
        }
      })

      const onWindowResize = () => fitIfVisible()
      window.addEventListener('resize', onWindowResize)

      // Re-fit whenever the container itself resizes — most importantly when the
      // panel is split (or later, when the divider is dragged): the container
      // shrinks/grows inside the window, so the window 'resize' event never
      // fires. Without this xterm keeps the old cols/rows, so a split panel
      // wraps at the wrong width and a vertical split miscounts rows.
      const resizeObserver = new ResizeObserver(() => fitIfVisible())
      resizeObserver.observe(container)

      teardown = () => {
        disposed = true
        cancelAnimationFrame(rafId)
        window.clearInterval(paintTimer)
        window.clearTimeout(resizeTimer)
        pendingResize = null
        // Flush any output still buffered from the last frame so closing a panel
        // never silently drops bytes.
        const remaining = batcher.flush()
        if (remaining.byteLength > 0) term.write(remaining)
        window.removeEventListener('resize', onWindowResize)
        window.removeEventListener('umux:menu-clipboard', onMenuClipboard)
        resizeObserver.disconnect()
        void unlistenP.then((fn) => fn())
        void unlistenExitP.then((fn) => fn())
        void unlistenCompletionP.then((fn) => fn())
        void opened.then(() => {
          // Sleep (v2.1.0 PO round 4, ref #162): a panel that reads asleep at
          // teardown was SLEPT, not closed — Sleep removed the element
          // through the plain close ops, but the PTY is SUSPENDED and must
          // stay that way in the background. Skip the close; the backend
          // keeps the frozen process (and reaps it at app exit).
          if (panelId != null && asleep?.() !== true) {
            void invoke(closeCmd, { id: panelId })
          }
        })
        term.dispose()
        termRef.current = null
      }
    }
    void boot()

    return () => {
      cancelled = true
      teardown?.()
    }
    // The deps carry the #144 restart token: a flip tears the panel down and
    // boots it fresh (the cleanup above closes the old PTY; the body opens a
    // new one) — "restart this terminal completely" without remount tricks.
  }, [restartToken])

  // Keyboard handoff (HITL): every flip of `focused` to true pulls focus
  // into this terminal, so switching workspace or tab makes it typable
  // immediately. One animation frame of delay lets the reveal settle (the
  // freshly revealed tab/workspace just left display:none; xterm cannot
  // focus a hidden textarea). A focused INPUT (rename/create field) keeps
  // the keyboard — only inputs, never the previous terminal's own textarea.
  useEffect(() => {
    if (focused !== true) return
    if (document.activeElement instanceof HTMLInputElement) return
    const id = requestAnimationFrame(() => termRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [focused])

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <div
        ref={containerRef}
        style={{ width: '100%', height: '100%', background: '#000' }}
      />
      {/* PO round 3: the sleep wears NO badge and NO placeholder — a frozen
          pane looks exactly like any pane; the view switches away instead. */}
      {error != null && (
        <div
          role="alert"
          style={{
            position: 'absolute',
            inset: 0,
            padding: '1rem',
            boxSizing: 'border-box',
            background: 'rgba(0,0,0,0.9)',
            color: '#ff6b6b',
            fontFamily: terminalFontFamily(navigator.userAgent),
            fontSize: 14,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
          }}
        >
          {error}
        </div>
      )}
    </div>
  )
}
