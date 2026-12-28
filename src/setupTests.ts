// The /vitest entry registers the jest-dom matchers with vitest's expect AND
// augments vitest's Assertion types. The bare import stopped type-augmenting
// when vitest 5 moved Assertion off chai (toBeInTheDocument disappeared from
// tsc, 2026-12-19).
import '@testing-library/jest-dom/vitest'

// jsdom does not ship ResizeObserver. TerminalSurface uses it to re-fit xterm
// when its container resizes (split / divider drag). Stub it as a no-op so the
// component mounts under test; the real behavior is verified manually on
// Ubuntu/Wayland.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver

// jsdom does not implement scrollIntoView either. The command palette keeps
// its highlighted row in view through it (#175); under test the call is a
// no-op — the real scrolling is browser behavior, verified manually.
if (typeof Element !== 'undefined' && typeof Element.prototype.scrollIntoView === 'undefined') {
  Element.prototype.scrollIntoView = function scrollIntoViewStub(
    _arg?: boolean | ScrollIntoViewOptions,
  ) {}
}

// jsdom does not ship PointerEvent either (live pointer drag & drop, round
// 3): stand in with a MouseEvent subclass so fireEvent's init props —
// button, clientX, clientY — actually reach the handlers. Real browsers
// have PointerEvent natively; only the test environment needs this.
if (typeof window !== 'undefined' && typeof window.PointerEvent === 'undefined') {
  class PointerEventStub extends MouseEvent {
    pointerId: number
    pointerType: string
    isPrimary: boolean
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 0
      this.pointerType = init.pointerType ?? ''
      this.isPrimary = init.isPrimary ?? false
    }
  }
  window.PointerEvent = PointerEventStub as unknown as typeof PointerEvent
}
