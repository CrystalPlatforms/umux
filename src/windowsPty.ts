// windowsPty — the ConPTY compatibility option for xterm (#143, "term bug 2").
//
// Windows panels' bytes come out of ConPTY, which is NOT a Unix pty: the app
// that draws a TUI positions its cursor against ConPTY's own buffer and
// ConPTY emits redraws in its own dialect. xterm.js carries workarounds for
// exactly this — but they activate ONLY when the app declares the pty host
// through the `windowsPty` option. Without it (umux before this fix) xterm
// interpreted ConPTY's stream with Unix pty semantics and TUIs drew crooked
// on Windows: the app's redraws landed on rows xterm had wrapped or shifted,
// overprinting the screen. VS Code sets this option from its pty host; umux's
// host is always portable-pty → ConPTY on every supported Windows, so the
// declaration is static per platform.
//
// WHICH branch: xterm gates its ConPTY behavior on `buildNumber >= 21376`.
// The 2026-12-12 live bisection settled the branch the hard way — WITHOUT the
// option: crooked; WITH the modern branch (reflow ON, 22000): still crooked;
// the remaining branch is the LEGACY one, and it is the semantically right
// one for a ConPTY stream: ConPTY reflows its own buffer already, so xterm
// re-wrapping on top of that double-wraps long lines — the "piece of content
// shifts left and lands on the other side" of the bug report. Legacy turns
// xterm-side reflow OFF, turns ON the "a line ends wrapped iff its last
// character is not whitespace" assumption (matching how ConPTY actually
// emits redraws), and keeps the rows-increase→scrollback correction.
//
// Remote panels are excluded by the caller: an SSH panel's bytes come from
// the server's Unix pty, and declaring ConPTY for them would corrupt the
// interpretation of a perfectly ordinary Unix terminal stream.

/** The shape xterm's `windowsPty` option expects (subset umux needs). */
export interface WindowsPtyOption {
  backend: 'conpty'
  buildNumber: number
}

// The legacy-branch key (see the header): < 21376 → reflow off + wrap
// heuristic on. Deliberately fixed — ConPTY is ConPTY, whatever the OS build.
const LEGACY_CONPTY_BUILD = 19045

export function windowsPtyOption(userAgent: string): WindowsPtyOption | undefined {
  // WebView2 (and Chromium at large) announce Windows via "Windows NT"; the
  // WebKit webviews (macOS WKWebView, Linux WebKitGTK) never do.
  if (!userAgent.includes('Windows NT')) return undefined
  return { backend: 'conpty', buildNumber: LEGACY_CONPTY_BUILD }
}
