// platform — the user agent's OS (the gpuRenderer precedent: one pure
// function, the UA injected so the tests pin real user agents).
//
// The one consumer today is the Livebar's macOS mirror (PO 2026-12-19): on
// macOS the native popover has NO panel window behind it, so the MAIN window
// pushes the menu snapshot itself — gated on this check.

export function isMacOS(userAgent: string): boolean {
  // WKWebView's macOS UA carries "Macintosh"; iPadOS 13+ can too, but then
  // the UA says "Mobile" — excluded explicitly, never guessed.
  return userAgent.includes('Macintosh') && !/iPhone|iPad|iPod/.test(userAgent)
}
