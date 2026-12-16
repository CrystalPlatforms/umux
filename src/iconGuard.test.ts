// iconGuard — the icon-set guard (#100, v2.1.0).
//
// The Tabler swap (issue #100) replaced every hand-rolled inline SVG with
// named `@tabler/icons-react` imports. Three invariants keep the set from
// re-diverging; each is a source-text assertion (design-tokens precedent —
// jsdom never renders the real icons, so the SOURCE is the contract):
//
//  1. NO raw `<svg` in any src/**/*.tsx — an inline svg sneaking back in
//     bypasses the icon set, the tree-shaking and the stroke-width tokens.
//     (The xterm/webgl surfaces never hand-write svg; the components all
//     import Tabler.)
//  2. NO barrel-style import (`import * as …`) of `@tabler/icons-react`
//     anywhere in src — it would drag the WHOLE icon set into the bundle
//     (the plan's bundle-size risk). Named imports only.
//  3. NO local icon components in WorkspaceShell — the shell is the file
//     the swap touched hardest (the plan's ~6.2k-line risk): a hand-rolled
//     `function Icon…`/`const Icon…` shim there would quietly reintroduce
//     the divergence the swap removed. Icons come from the package.

import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.join(here)

/** Every file under src/ matching an extension filter, recursively (the
 * fixtures/ and node_modules-like trees excluded — only real sources). */
function collectFiles(dir: string, exts: string[]): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'fixtures' || entry.name === '__snapshots__') continue
      out.push(...collectFiles(full, exts))
    } else if (exts.some((e) => entry.name.endsWith(e))) {
      out.push(full)
    }
  }
  return out
}

describe('icon guard (#100): the Tabler set is the only icon source', () => {
  const tsxFiles = collectFiles(srcDir, ['.tsx'])

  it('found the app components to guard', () => {
    expect(tsxFiles.length).toBeGreaterThan(0)
  })

  it.each(tsxFiles.map((f) => [path.relative(srcDir, f)] as const))(
    '%s has no raw inline <svg>',
    (rel) => {
      const text = fs.readFileSync(path.join(srcDir, rel), 'utf8')
      expect(text, `${rel} hand-writes an <svg>`).not.toMatch(/<svg[\s>]/)
    },
  )

  const sourceFiles = collectFiles(srcDir, ['.ts', '.tsx']).filter(
    (f) => !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'),
  )

  it('every @tabler/icons-react import is a NAMED import (no barrel `import * as`)', () => {
    for (const file of sourceFiles) {
      const text = fs.readFileSync(file, 'utf8')
      const barrel = text.match(/import\s+\*\s+as\s+\w+\s+from\s+['"]@tabler\/icons-react['"]/)
      expect(
        barrel,
        `${path.relative(srcDir, file)} barrel-imports the whole icon set — use named imports`,
      ).toBeNull()
    }
  })

  it('WorkspaceShell defines no local icon components (no Icon… shims)', () => {
    const text = fs.readFileSync(path.join(srcDir, 'WorkspaceShell.tsx'), 'utf8')
    // A local shim would declare (`function Icon…` / `const Icon… =`) or
    // import an internal svg module — everything must come from the package.
    expect(text).not.toMatch(/function\s+Icon[A-Z]/)
    expect(text).not.toMatch(/const\s+Icon[A-Z]\w*\s*=\s*[=(]/)
    expect(text).not.toMatch(/from\s+['"]\.\/[Ii]con/)
  })

  it('NotificationMuteButton renders the Tabler bell PAIR (IconBell / IconBellOff)', () => {
    const text = fs.readFileSync(path.join(srcDir, 'NotificationMuteButton.tsx'), 'utf8')
    expect(text).toMatch(/import\s+\{\s*IconBell,\s*IconBellOff\s*\}\s+from\s+['"]@tabler\/icons-react['"]/)
    expect(text).toMatch(/muted\s*\?\s*<IconBellOff\s*\/>\s*:\s*<IconBell\s*\/>/)
  })
})
