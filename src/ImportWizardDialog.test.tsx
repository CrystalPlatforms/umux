// ImportWizardDialog — component suite (the #59 wizard generalized, 2026-11-22).
//
// ONE dialog serves every layout move: cmux import (#59) and the
// Desktop↔Terminal import + export (#80 rework). The source of the data is a
// DESCRIPTOR prop ({ title, scan, preview, apply, … }) — the component knows
// nothing about cmux files or Tauri stores; the descriptors are built by the
// shell (WorkspaceShell) and by the cmux factory tested here end-to-end.
//
// (File named ImportWizardDialog — ImportWizard would collide with
// importWizard.ts on case-insensitive filesystems.)
//
// Tests through the public interface (props + DOM): scan → choose with a
// LIVE preview → apply. The pure math beneath the cmux descriptor (scope
// filter, dry run, tree shaping) is covered in importWizard.test.ts; the
// Terminal descriptors' invoke wiring is WorkspaceShell glue.
//
// Assumptions encoded:
//  - The scan runs ONCE on mount and lands the phase on ready / error /
//    empty. The scanning / empty / failure WORDS come from the descriptor.
//  - The preview recomputes on every scope flip WITHOUT an intermediate
//    "Preview" press; a slow preview resolves out of order safely (the LAST
//    call wins) and a FAILED preview lands the error phase — nothing writes.
//  - Apply may be async: while it runs the button disables; resolve closes,
//    reject shows the failure state and keeps the dialog open.
//  - Grouped workspaces render NESTED under their group row; flat workspaces
//    sit at top level (the indented tree).

import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, waitFor, act, screen } from '@testing-library/react'
import {
  ImportWizard,
  cmuxImportSource,
  type ImportWizardSource,
} from './ImportWizardDialog'
import type { ImportPreview } from './importWizard'
import { createWorkspace, emptyState, type WorkspaceState } from './workspaces'
import sessionFixture from './fixtures/cmux-session.json'
import configFixture from './fixtures/cmux-config.json'

const configText = JSON.stringify(configFixture)
const sessionText = JSON.stringify(sessionFixture)

// --- synthetic source (the generic mechanics) --------------------------------

type FakeSelection = { rows: number; tag: string }

function fakePreview(tag: string, rows = 2): ImportPreview {
  const planned = createWorkspace(emptyState, `row-1-${tag}`) as WorkspaceState
  return {
    planned,
    workspaces: Array.from({ length: rows }, (_, i) => ({
      name: `row-${i + 1}-${tag}`,
      groupName: null,
      tabCount: 1,
    })),
    groups: [],
  }
}

function renderFake(overrides: Partial<ImportWizardSource<FakeSelection>> = {}) {
  const onApply = vi.fn()
  const onClose = vi.fn()
  const preview = vi.fn(async (_sel: FakeSelection, _scope: unknown) => fakePreview('a'))
  const scan = vi.fn(async () => ({ kind: 'ready' as const, selectable: { rows: 2, tag: 'a' } }))
  const source: ImportWizardSource<FakeSelection> = {
    title: 'Export to Terminal',
    scanningText: 'Reading this app…',
    emptyText: 'Nothing to move.',
    failureLabel: 'Export',
    scan,
    preview,
    apply: onApply,
    onClose,
    ...overrides,
  }
  const view = render(<ImportWizard source={source} />)
  return { ...view, onApply, onClose, preview, scan, source }
}

describe('ImportWizard: shared mechanics', () => {
  it('scans on mount with the descriptor words, then shows the tree', async () => {
    const { getByTestId } = renderFake()
    expect(getByTestId('wizard-scanning').textContent).toBe('Reading this app…')
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())
    expect(getByTestId('import-wizard-dialog').getAttribute('aria-label')).toBe(
      'Export to Terminal',
    )
  })

  it('recomputes the preview live on a scope flip — the LAST call wins', async () => {
    let resolveFirst: (p: ImportPreview) => void = () => {}
    const first = new Promise<ImportPreview>((res) => {
      resolveFirst = res
    })
    const preview = vi
      .fn()
      .mockImplementationOnce(() => first)
      .mockResolvedValueOnce(fakePreview('b', 1))
    const { getByTestId, getAllByTestId } = renderFake({ preview })
    await waitFor(() => expect(getByTestId('wizard-preview-loading')).toBeTruthy())
    expect(preview).toHaveBeenCalledTimes(1)

    fireEvent.click(getByTestId('wizard-scope-tabs'))
    expect(preview).toHaveBeenCalledTimes(2)

    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())
    expect(getAllByTestId('wizard-preview-row')[0].textContent).toContain('row-1-b')

    // The stale first response lands late; it must NOT repaint the tree.
    resolveFirst(fakePreview('stale', 9))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2))
    await new Promise((r) => setTimeout(r, 0))
    expect(getAllByTestId('wizard-preview-row')).toHaveLength(1)
    expect(getAllByTestId('wizard-preview-row')[0].textContent).toContain('row-1-b')
  })

  it('shows the descriptor empty state when the scan finds nothing', async () => {
    const { getByTestId, queryByTestId } = renderFake({
      scan: vi.fn(async () => ({ kind: 'empty' as const })),
    })
    await waitFor(() => expect(getByTestId('wizard-empty')).toBeTruthy())
    expect(getByTestId('wizard-empty').textContent).toBe('Nothing to move.')
    expect(queryByTestId('wizard-preview-tree')).toBeNull()
  })

  it('a failed scan lands the failure state with nothing to press', async () => {
    const onApply = vi.fn()
    const { getByTestId, queryByTestId } = renderFake({
      failureLabel: 'Import',
      scan: vi.fn(async () => {
        throw new Error('store unreadable')
      }),
      apply: onApply,
    })
    await waitFor(() => expect(getByTestId('wizard-error')).toBeTruthy())
    expect(getByTestId('wizard-error').textContent).toContain(
      'Import failed: store unreadable. Nothing was changed.',
    )
    expect(queryByTestId('wizard-apply')).toBeNull()
  })

  it('a failed PREVIEW lands the failure state too — a preview never writes', async () => {
    const preview = vi.fn(async () => {
      throw new Error('merge refused')
    })
    const { getByTestId, queryByTestId, onApply } = renderFake({
      failureLabel: 'Export',
      preview,
    })
    await waitFor(() => expect(getByTestId('wizard-error')).toBeTruthy())
    expect(getByTestId('wizard-error').textContent).toContain(
      'Export failed: merge refused. Nothing was changed.',
    )
    expect(queryByTestId('wizard-preview-tree')).toBeNull()
    expect(onApply).not.toHaveBeenCalled()
  })

  it('Apply awaits an async apply; resolve closes, reject shows the failure', async () => {
    let resolveApply: () => void = () => {}
    const gate = new Promise<void>((res) => {
      resolveApply = res
    })
    const onApply = vi.fn().mockReturnValueOnce(gate)
    const { getByTestId, onClose } = renderFake({ apply: onApply })
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())

    fireEvent.click(getByTestId('wizard-apply'))
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(getByTestId('wizard-apply')).toBeDisabled()

    resolveApply()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('a rejected apply keeps the dialog open in the failure state', async () => {
    const onApply = vi.fn().mockRejectedValueOnce(new Error('term store locked'))
    const { getByTestId, onClose } = renderFake({ failureLabel: 'Export', apply: onApply })
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())

    fireEvent.click(getByTestId('wizard-apply'))
    await waitFor(() => expect(getByTestId('wizard-error')).toBeTruthy())
    expect(getByTestId('wizard-error').textContent).toContain('term store locked')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes on Escape', () => {
    const { onClose } = renderFake()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

// --- the cmux source (the #59 pipeline, end to end) ---------------------------

// vitest 5: a bare vi.fn() carries the wide Mock<Procedure | Constructable>
// type that no longer fits a concrete slot — hand vi.fn a typed async
// implementation so inference produces the narrow shape cmuxImportSource wants.
type ReadSources = () => Promise<{ config: string | null; session: string | null }>

function renderCmux(
  overrides: { onReadSources?: ReadSources } = {},
) {
  const onApply = vi.fn()
  const onClose = vi.fn()
  const onReadSources =
    overrides.onReadSources ??
    vi.fn(async (): Promise<{ config: string | null; session: string | null }> => ({
      config: configText,
      session: sessionText,
    }))
  const liveState = createWorkspace(emptyState, 'Project A') as WorkspaceState
  const source = cmuxImportSource({ liveState, onReadSources, onApply, onClose })
  const view = render(<ImportWizard source={source} />)
  return { ...view, onApply, onClose, onReadSources, liveState }
}

describe('ImportWizard: cmux source', () => {
  it('scans cmux on mount, then shows the chooser with the live preview', async () => {
    const { getByTestId, queryByTestId } = renderCmux()
    expect(getByTestId('wizard-scanning')).toBeTruthy()
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())
    expect(queryByTestId('wizard-scanning')).toBeNull()
  })

  it('updates the preview live when a category is toggled', async () => {
    const { getByTestId, getAllByTestId } = renderCmux()
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())
    expect(getAllByTestId('wizard-preview-row').length).toBeGreaterThan(0)
    expect(getAllByTestId('wizard-preview-row').some((row) => row.textContent?.includes('2 tabs'))).toBe(true)

    // The preview is one microtask behind the flip (the descriptor's preview
    // is async-shaped for every source) — the flip resolves inside act.
    await act(async () => {
      fireEvent.click(getByTestId('wizard-scope-tabs'))
    })

    const rows = getAllByTestId('wizard-preview-row').filter(
      (row) => !row.textContent?.includes('group with'),
    )
    expect(rows).toHaveLength(11)
    for (const row of rows) expect(row.textContent).toMatch(/1 tab/)
  })

  it('nests group members under their group row', async () => {
    const { getByTestId, getAllByTestId } = renderCmux()
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())

    const groups = getAllByTestId('wizard-preview-group')
    expect(groups).toHaveLength(3)
    const one = groups.find((g) => g.textContent?.startsWith('Group One'))
    expect(one?.querySelectorAll('[data-testid="wizard-preview-row"]')).toHaveLength(2)
    expect(one?.textContent).toContain('Project C')
  })

  it('applies exactly the previewed state, then closes', async () => {
    const { getByTestId, onApply, onClose } = renderCmux()
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())
    expect(onApply).not.toHaveBeenCalled()

    fireEvent.click(getByTestId('wizard-apply'))

    expect(onApply).toHaveBeenCalledTimes(1)
    const applied = onApply.mock.calls[0][0] as WorkspaceState
    expect(applied.workspaces.map((w) => w.name)).toContain('Project A from cmux')
    expect(applied.workspaces).toHaveLength(1 + 11)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('disables Apply when no category is checked', async () => {
    const { getByTestId } = renderCmux()
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())

    for (const id of [
      'wizard-scope-workspaces',
      'wizard-scope-grouping',
      'wizard-scope-directories',
      'wizard-scope-tabs',
    ]) {
      // Each flip's preview lands before the next flip (async descriptors).
      await act(async () => {
        fireEvent.click(getByTestId(id))
      })
    }

    expect(getByTestId('wizard-apply')).toBeDisabled()
  })

  it('reports a malformed cmux source as an error with no chooser', async () => {
    const { getByTestId, queryByTestId, onApply } = renderCmux({
      onReadSources: vi.fn(async () => ({ config: null, session: '{broken' })),
    })

    await waitFor(() => expect(getByTestId('wizard-error')).toBeTruthy())
    expect(getByTestId('wizard-error').textContent).toContain('not valid JSON')
    expect(queryByTestId('wizard-preview-tree')).toBeNull()
    expect(onApply).not.toHaveBeenCalled()
  })

  it('shows the empty state when cmux has no data', async () => {
    const { getByTestId, queryByTestId } = renderCmux({
      onReadSources: vi.fn(async () => ({ config: null, session: null })),
    })
    await waitFor(() => expect(getByTestId('wizard-empty')).toBeTruthy())
    expect(queryByTestId('wizard-preview-tree')).toBeNull()
  })
})

// --- the herdr source (v2.1.0, #65: the descriptor's second tenant) -----------
//
// The herdr descriptor mirrors cmuxImportSource's contract (scan → choose →
// live preview → apply) with TWO additions under test here: the two
// DESCRIPTOR-DECLARED extra checkboxes (worktree checkouts + agent sessions,
// both DEFAULT OFF, layout-only — one more named tab per matching entry) and
// the `from herdr` collision suffix riding the SAME shared preview machinery.
// A malformed PRESENT session store lands the failure state naming herdr;
// the extras ride the PREVIEW (parse-time flags), never a second apply pass.

import { herdrImportSource } from './ImportWizardDialog'
import { leafIds } from './PaneLayout'
import herdrSessionFixture from './fixtures/herdr-session.json'

const herdrSessionText = JSON.stringify(herdrSessionFixture)

function renderHerdr(
  overrides: {
    onReadSources?: () => Promise<{ session: string | null }>
    liveName?: string
  } = {},
) {
  const onApply = vi.fn()
  const onClose = vi.fn()
  const onReadSources =
    overrides.onReadSources ?? vi.fn(async () => ({ session: herdrSessionText }))
  const liveState = createWorkspace(emptyState, overrides.liveName ?? 'Alpha') as WorkspaceState
  const source = herdrImportSource({ liveState, onReadSources, onApply, onClose })
  const view = render(<ImportWizard source={source} />)
  return { ...view, onApply, onClose, onReadSources, liveState }
}

describe('ImportWizard: herdr source (#65, v2.1.0)', () => {
  it('scans herdr on mount, then previews with the collision suffixed `from herdr`', async () => {
    const { getByTestId, getAllByTestId } = renderHerdr()
    expect(getByTestId('wizard-scanning').textContent).toBe('Scanning herdr…')
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())

    const names = getAllByTestId('wizard-preview-row').map((r) => r.textContent)
    expect(names.some((n) => n?.startsWith('Alpha from herdr'))).toBe(true)
    expect(names.some((n) => n?.startsWith('Beta'))).toBe(true)
    expect(names.some((n) => n?.startsWith('Gamma'))).toBe(true)
    // The dialog announces itself as herdr's.
    expect(getByTestId('import-wizard-dialog').getAttribute('aria-label')).toBe(
      'Import from herdr',
    )
  })

  it('renders BOTH extra checkboxes, DEFAULT OFF (the base import is layout-only)', async () => {
    const { getByTestId } = renderHerdr()
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())

    for (const id of ['wizard-extra-worktrees', 'wizard-extra-agent-sessions']) {
      const box = getByTestId(id) as HTMLInputElement
      expect(box.getAttribute('type')).toBe('checkbox')
      expect(box.checked).toBe(false)
    }
    // The labels read as the two opt-in extras.
    expect(getByTestId('wizard-extra-worktrees').closest('label')?.textContent).toContain(
      'Worktree checkouts',
    )
    expect(getByTestId('wizard-extra-agent-sessions').closest('label')?.textContent).toContain(
      'Agent sessions',
    )
  })

  it('renders NO extras for the cmux source (cmux stays byte-identical to before)', async () => {
    const onApply = vi.fn()
    const onClose = vi.fn()
    const onReadSources = vi.fn().mockResolvedValue({ config: configText, session: sessionText })
    const liveState = createWorkspace(emptyState, 'Project A') as WorkspaceState
    const source = cmuxImportSource({ liveState, onReadSources, onApply, onClose })
    render(<ImportWizard source={source} />)
    await waitFor(() => expect(screen.getByTestId('wizard-preview-tree')).toBeTruthy())

    expect(screen.queryByTestId('wizard-extra-worktrees')).toBeNull()
    expect(screen.queryByTestId('wizard-extra-agent-sessions')).toBeNull()
  })

  it('flipping Worktree checkouts re-runs the preview and adds the worktree tab', async () => {
    const { getByTestId, getAllByTestId } = renderHerdr()
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())

    // Base: Alpha carries 3 pane tabs.
    const alphaRow = getAllByTestId('wizard-preview-row').find((r) =>
      r.textContent?.startsWith('Alpha from herdr'),
    )
    expect(alphaRow?.textContent).toContain('3 tabs')

    await act(async () => {
      fireEvent.click(getByTestId('wizard-extra-worktrees'))
    })
    await waitFor(() =>
      expect(
        getAllByTestId('wizard-preview-row')
          .find((r) => r.textContent?.startsWith('Alpha from herdr'))
          ?.textContent?.includes('4 tabs'),
      ).toBe(true),
    )
    // Beta's bare checkout (no branch) names the tab from its PATH.
    expect(
      getAllByTestId('wizard-preview-row').find((r) => r.textContent?.startsWith('Beta')),
    ).toBeTruthy()
  })

  it('flipping Agent sessions adds the agent tabs; BOTH extras stack worktrees first', async () => {
    const { getByTestId, onApply } = renderHerdr()
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())

    await act(async () => {
      fireEvent.click(getByTestId('wizard-extra-agent-sessions'))
    })
    await act(async () => {
      fireEvent.click(getByTestId('wizard-extra-worktrees'))
    })

    fireEvent.click(getByTestId('wizard-apply'))
    expect(onApply).toHaveBeenCalledTimes(1)
    const applied = onApply.mock.calls[0][0] as WorkspaceState
    const alpha = applied.workspaces.find((w) => w.name === 'Alpha from herdr')
    // 3 pane tabs + the worktree (worktrees FIRST) + the agent session.
    expect(alpha?.tabs?.map((t) => t.name)).toEqual([
      'shell',
      'dev',
      'logs',
      'feature/extract',
      'Claude on Alpha',
    ])
    // The worktree's recorded path lands on the tab's PANEL record (the
    // apply machinery's directory contract — the tab itself carries none).
    const wtTab = alpha?.tabs?.find((t) => t.name === 'feature/extract')
    const wtLeaf = wtTab?.layout ? leafIds(wtTab.layout)[0] : null
    expect(
      alpha?.panels?.find((p) => p.id === wtLeaf)?.workingDirectory,
    ).toBe('~/work/alpha-feature')

    const beta = applied.workspaces.find((w) => w.name === 'Beta')
    // Beta's bare checkout (no branch) names the tab from its PATH; the
    // blank-title agent session falls back to its cli name. The unnamed
    // fallback tab keeps umux's positional seed name (a null plan name
    // renames nothing).
    expect(beta?.tabs?.map((t) => t.name)).toEqual([
      'Tab 1',
      '~/work/beta-experiment',
      'codex',
    ])
  })

  it('applies exactly the previewed state (suffixed, live tree untouched), then closes', async () => {
    const { getByTestId, onApply, onClose, liveState } = renderHerdr()
    await waitFor(() => expect(getByTestId('wizard-preview-tree')).toBeTruthy())

    fireEvent.click(getByTestId('wizard-apply'))
    expect(onApply).toHaveBeenCalledTimes(1)
    const applied = onApply.mock.calls[0][0] as WorkspaceState
    expect(applied.workspaces.map((w) => w.name)).toEqual([
      'Alpha', // the live row, first, renamed nowhere
      'Alpha from herdr',
      'Beta',
      'Gamma',
    ])
    expect(onClose).toHaveBeenCalledTimes(1)
    // The live state object itself was never mutated.
    expect(liveState.workspaces).toHaveLength(1)
  })

  it('a malformed PRESENT herdr store lands the failure state naming herdr', async () => {
    const { getByTestId, queryByTestId, onApply } = renderHerdr({
      onReadSources: vi.fn().mockResolvedValue({ session: '{broken' }),
    })
    await waitFor(() => expect(getByTestId('wizard-error')).toBeTruthy())
    expect(getByTestId('wizard-error').textContent).toContain('Import failed')
    expect(getByTestId('wizard-error').textContent).toContain('herdr')
    expect(getByTestId('wizard-error').textContent).toContain('not valid JSON')
    expect(getByTestId('wizard-error').textContent).toContain('Nothing was changed.')
    expect(queryByTestId('wizard-preview-tree')).toBeNull()
    expect(onApply).not.toHaveBeenCalled()
  })

  it('shows the empty state when herdr has no data', async () => {
    const { getByTestId, queryByTestId } = renderHerdr({
      onReadSources: vi.fn().mockResolvedValue({ session: null }),
    })
    await waitFor(() => expect(getByTestId('wizard-empty')).toBeTruthy())
    expect(getByTestId('wizard-empty').textContent).toBe(
      'Nothing to import — no herdr data found.',
    )
    expect(queryByTestId('wizard-preview-tree')).toBeNull()
  })
})
