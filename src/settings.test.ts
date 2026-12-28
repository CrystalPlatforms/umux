// settings — coercion of the persisted wire shape (#43 adds the ports
// tooltip toggle). This module had no dedicated suite before; these tests
// pin the contract WorkspaceShell's boot path depends on: an unknown/partial
// payload can never introduce `undefined` into toggle state, and every
// missing key falls back to its default (matching the Rust Settings::default
// and the per-field serde defaults).
//
// Assumptions encoded:
//  - Input: anything the invoke boundary may hand over — a full settings
//    object, a partial one (pre-#43 settings.json without the new key), an
//    empty object, null/undefined.
//  - Output: a complete Settings object; explicit values survive, missing
//    ones take the defaults (portsTooltipEnabled defaults ON, #43).
//  - NOT tested here: persistence itself (Rust SettingsStore, cargo tests).

import { describe, it, expect } from 'vitest'
import { coerceSettings, defaultSettings, type Settings } from './settings'
import { SHORTCUT_ACTIONS } from './actionRegistry'

describe('coerceSettings', () => {
  it('fills a pre-#43 payload (no portsTooltipEnabled key) with the default ON', () => {
    const legacy = {
      notificationsEnabled: false,
      agentStatusEnabled: true,
      sessionRestoreEnabled: true,
    }

    const next = coerceSettings(legacy)

    expect(next.portsTooltipEnabled).toBe(true)
    expect(next.notificationsEnabled).toBe(false)
  })

  // Quickupdate 2026-09-12: analytics is ALWAYS on with no flag — the old
  // analyticsEnabled key is gone from the schema; a stale key in an old
  // settings.json is ignored, not coerced into a kill switch.
  it('ignores a stale analyticsEnabled key (always-on analytics)', () => {
    expect(coerceSettings({ analyticsEnabled: false } as unknown as Partial<Settings>)).not.toHaveProperty('analyticsEnabled')
    expect('analyticsEnabled' in coerceSettings({ analyticsEnabled: true })).toBe(false)
  })

  it('keeps an explicit portsTooltipEnabled=false (#43 toggle off survives load)', () => {
    const raw: Partial<Settings> = { portsTooltipEnabled: false }

    expect(coerceSettings(raw).portsTooltipEnabled).toBe(false)
  })

  it('falls back to every default for an empty payload', () => {
    expect(coerceSettings({})).toEqual(defaultSettings)
  })

  it('never returns undefined toggles for null/undefined input', () => {
    const next = coerceSettings(null)

    expect(Object.values(next)).toEqual(expect.arrayContaining([expect.any(Boolean)]))
    expect(Object.values(next).length).toBe(Object.keys(defaultSettings).length)
  })

  // #60: `umux config set default-launch-mode tui` writes defaultLaunchMode
  // straight into settings.json. coerceSettings is the app's load path — if
  // it dropped the key, the next app save would silently erase the CLI's
  // value, so it must carry through and default to "gui" (the Rust
  // Settings::default) when absent.
  it('carries a CLI-written defaultLaunchMode through and defaults to gui (#60)', () => {
    expect(coerceSettings({ defaultLaunchMode: 'tui' }).defaultLaunchMode).toBe('tui')
    expect(coerceSettings({}).defaultLaunchMode).toBe('gui')
    expect(defaultSettings.defaultLaunchMode).toBe('gui')
  })

  // #80 / #81: the two v1.6.0 sidebar-display switches. Branch labels are
  // ON by default (the fresh-install look keeps them); folder lines default
  // OFF (no change to the pre-v1.6.0 workspace rows). Missing keys in an old
  // settings.json coerce to those defaults.
  it('defaults showTabBranch ON and showTabFolders OFF (#80, #81)', () => {
    expect(defaultSettings.showTabBranch).toBe(true)
    expect(defaultSettings.showTabFolders).toBe(false)
    expect(coerceSettings({}).showTabBranch).toBe(true)
    expect(coerceSettings({}).showTabFolders).toBe(false)
  })

  it('keeps explicit showTabBranch / showTabFolders values through coerce (#80, #81)', () => {
    const next = coerceSettings({ showTabBranch: true, showTabFolders: true })
    expect(next.showTabBranch).toBe(true)
    expect(next.showTabFolders).toBe(true)
  })

  // #77 (v1.6.0): defaultShell — null is "Auto" (today's backend fallback
  // chain), a non-empty string is a concrete shell/custom command that must
  // survive save/reload verbatim (it later rides pty_open untouched).
  it('defaults defaultShell to null (Auto) for empty and legacy payloads (#77)', () => {
    expect(defaultSettings.defaultShell).toBe(null)
    expect(coerceSettings({}).defaultShell).toBe(null)
    expect(coerceSettings(null)?.defaultShell).toBe(null)
  })

  it('keeps an explicit defaultShell=null and a saved custom command through coerce (#77)', () => {
    expect(coerceSettings({ defaultShell: null }).defaultShell).toBe(null)
    expect(coerceSettings({ defaultShell: '/usr/bin/fish' }).defaultShell).toBe('/usr/bin/fish')
    expect(coerceSettings({ defaultShell: 'wsl.exe ~' }).defaultShell).toBe('wsl.exe ~')
  })

  // A hand-edited settings.json must never put a useless shell value on the
  // spawn path: junk types and blank strings coerce back to Auto.
  it('coerces a non-string or blank defaultShell back to Auto (#77)', () => {
    expect(coerceSettings({ defaultShell: 42 as unknown as string }).defaultShell).toBe(null)
    expect(coerceSettings({ defaultShell: '   ' }).defaultShell).toBe(null)
  })

  // Quickupdate 2026-09-12: the dragged sidebar width persists across
  // restarts. null = the CSS default; only a positive finite number is a
  // width — junk and legacy files without the key coerce back to null.
  it('defaults sidebarWidth to null for empty and legacy payloads', () => {
    expect(defaultSettings.sidebarWidth).toBe(null)
    expect(coerceSettings({}).sidebarWidth).toBe(null)
    expect(coerceSettings(null)?.sidebarWidth).toBe(null)
  })

  it('keeps a saved sidebarWidth and coerces junk back to null', () => {
    expect(coerceSettings({ sidebarWidth: 320 }).sidebarWidth).toBe(320)
    expect(coerceSettings({ sidebarWidth: null }).sidebarWidth).toBe(null)
    expect(coerceSettings({ sidebarWidth: 0 }).sidebarWidth).toBe(null)
    expect(coerceSettings({ sidebarWidth: -5 }).sidebarWidth).toBe(null)
    expect(
      coerceSettings({ sidebarWidth: 'wide' as unknown as number }).sidebarWidth,
    ).toBe(null)
  })

  it('rounds a fractional sidebarWidth to whole px (Rust u32 rejects floats)', () => {
    // The backend stores sidebar_width as u32 — serde rejects 600.5 and one
    // bad field fails the WHOLE save_settings write. A fractional value may
    // only ever come from a drag, so load-side coercion rounds it away.
    expect(coerceSettings({ sidebarWidth: 600.5 }).sidebarWidth).toBe(601)
    expect(coerceSettings({ sidebarWidth: 337.2 }).sidebarWidth).toBe(337)
  })

  // #89 (v1.7.0 phase 7): the autostart toggle rides the Storestation
  // block. Default OFF everywhere (opt-in like the daemon toggle), a pre-#89
  // file (the block without the flag, or no block at all) coerces to OFF,
  // and an explicit value survives — the setting only REMEMBERS the choice;
  // the mechanism itself lives in the OS.
  it('defaults the Storestation block to both toggles OFF, autostart included (#89)', () => {
    expect(defaultSettings.storestation).toEqual({ daemonEnabled: false, autostartEnabled: false })
    expect(coerceSettings({}).storestation).toEqual({
      daemonEnabled: false,
      autostartEnabled: false,
    })
  })

  it('coerces a pre-#89 Storestation block (no autostartEnabled) to autostart OFF (#89)', () => {
    expect(coerceSettings({ storestation: { daemonEnabled: true } }).storestation).toEqual({
      daemonEnabled: true,
      autostartEnabled: false,
    })
  })

  it('keeps an explicit autostartEnabled value through coerce (#89)', () => {
    expect(
      coerceSettings({ storestation: { daemonEnabled: false, autostartEnabled: true } })
        .storestation,
    ).toEqual({ daemonEnabled: false, autostartEnabled: true })
  })

  // --- v2.0.0 (#146): agents view, switcher labels, livebar --------------------

  // AC1: a pre-v2.0.0 settings.json (no new keys) loads with placement "off",
  // labels at their defaults and the livebar ON with the default row — the
  // additive rule, mirrored on the Rust side (settings_store round-trip).
  it('fills a pre-v2.0.0 payload with the v2 defaults (#146)', () => {
    const legacy = { notificationsEnabled: true, sidebarWidth: 320 }

    const next = coerceSettings(legacy)

    expect(next.agentsViewPlacement).toBe('off')
    expect(next.agentsViewSplitHeight).toBe(null)
    expect(next.switcherLabels).toEqual({ local: 'Local', agents: 'Agents', ssh: 'SSH' })
    expect(next.livebar).toEqual({
      enabled: true,
      segments: ['agent-status', 'workspace', 'folder'],
    })
  })

  it('defaults every new key for an empty/null payload (#146)', () => {
    const next = coerceSettings({})
    expect(next.agentsViewPlacement).toBe('off')
    expect(next.agentsViewSplitHeight).toBe(null)
    expect(next.switcherLabels).toEqual({ local: 'Local', agents: 'Agents', ssh: 'SSH' })
    expect(next.livebar.enabled).toBe(true)
    expect(next.livebar.segments).toEqual(['agent-status', 'workspace', 'folder'])
  })

  // AC2a: the placement enum whitelist — junk → "off", known values survive.
  it('coerces a junk agentsViewPlacement back to off and keeps the known ones (#146)', () => {
    expect(coerceSettings({ agentsViewPlacement: 'floating' }).agentsViewPlacement).toBe('off')
    expect(coerceSettings({ agentsViewPlacement: 42 }).agentsViewPlacement).toBe('off')
    expect(coerceSettings({ agentsViewPlacement: 'docked' }).agentsViewPlacement).toBe('docked')
    expect(coerceSettings({ agentsViewPlacement: 'separate' }).agentsViewPlacement).toBe('separate')
    expect(coerceSettings({ agentsViewPlacement: 'off' }).agentsViewPlacement).toBe('off')
  })

  // The split height — the sidebarWidth coercion verbatim.
  it('coerces agentsViewSplitHeight like sidebarWidth (#146)', () => {
    expect(coerceSettings({ agentsViewSplitHeight: 180 }).agentsViewSplitHeight).toBe(180)
    expect(coerceSettings({ agentsViewSplitHeight: 0 }).agentsViewSplitHeight).toBe(null)
    expect(coerceSettings({ agentsViewSplitHeight: -5 }).agentsViewSplitHeight).toBe(null)
    expect(coerceSettings({ agentsViewSplitHeight: 180.5 }).agentsViewSplitHeight).toBe(181)
    expect(
      coerceSettings({ agentsViewSplitHeight: 'tall' as unknown as number })
        .agentsViewSplitHeight,
    ).toBe(null)
  })

  // AC2b: labels fall back PER-LABEL when blank.
  it('falls back per-label for blank switcher labels, keeping the others (#146)', () => {
    const next = coerceSettings({ switcherLabels: { local: '  ', agents: 'Team', ssh: '' } })
    expect(next.switcherLabels).toEqual({ local: 'Local', agents: 'Team', ssh: 'SSH' })
    expect(
      coerceSettings({ switcherLabels: { agents: 7 as unknown as string } }).switcherLabels,
    ).toEqual({ local: 'Local', agents: 'Agents', ssh: 'SSH' })
    // Renames survive save/reload.
    const saved = coerceSettings({
      switcherLabels: { local: 'Work', agents: 'Team', ssh: 'Serwery' },
    })
    expect(saved.switcherLabels).toEqual({ local: 'Work', agents: 'Team', ssh: 'Serwery' })
  })

  // AC2c: the segment list — unknown filtered, duplicates dropped keeping
  // first-occurrence order, non-array (and an all-junk list) → default three.
  it('filters and dedupes livebar segments, defaulting on junk (#146)', () => {
    expect(
      coerceSettings({
        livebar: { enabled: true, segments: ['folder', 'bogus', 'agent-status', 'folder', 'unread'] },
      }).livebar.segments,
    ).toEqual(['folder', 'agent-status', 'unread'])
    expect(coerceSettings({ livebar: { segments: 'agent-status' } }).livebar.segments).toEqual([
      'agent-status',
      'workspace',
      'folder',
    ])
    expect(coerceSettings({ livebar: { segments: ['nope'] } }).livebar.segments).toEqual([
      'agent-status',
      'workspace',
      'folder',
    ])
    expect(coerceSettings({ livebar: { segments: [] } }).livebar.segments).toEqual([
      'agent-status',
      'workspace',
      'folder',
    ])
  })

  // The livebar gate: default ON (the recorded PO exception); only an
  // explicit false turns it off — a pre-v2.0.0 file keeps the tray.
  it('defaults livebar.enabled ON and keeps an explicit false (#146)', () => {
    expect(defaultSettings.livebar.enabled).toBe(true)
    expect(coerceSettings({}).livebar.enabled).toBe(true)
    expect(coerceSettings({ livebar: { enabled: false, segments: ['unread'] } }).livebar).toEqual({
      enabled: false,
      segments: ['unread'],
    })
  })

  // AC4 (the wire-shape parity pattern, TS half): defaultSettings serializes
  // to EXACTLY the wire JSON the Rust Settings::default test pins there.
  it('defaultSettings agree byte-for-byte with the Rust wire shape on every new key', () => {
    const wire = JSON.parse(JSON.stringify(defaultSettings))
    expect(wire.agentsViewPlacement).toBe('off')
    expect(wire.agentsViewSplitHeight).toBe(null)
    expect(wire.switcherLabels).toEqual({ local: 'Local', agents: 'Agents', ssh: 'SSH' })
    expect(JSON.stringify(wire.livebar)).toBe(
      '{"enabled":true,"segments":["agent-status","workspace","folder"]}',
    )
  })
})

// --- CLI-facing settings surface (#127) --------------------------------------
//
// The parity claim: `umux settings set <key> <value>` (live) lands the SAME
// patch applySettings receives from the matching UI toggle, because both go
// through applySettingByKey. These tests pin every app-domain key's patch —
// the Rust CLI side carries mirror tests over the same keys offline.

import { applySettingByKey, readAllSettings, readSettingByKey, SETTING_KEYS } from './settings'

describe('applySettingByKey: the CLI→UI shared path (#127)', () => {
  it('the four booleans map onto their camelCase fields', () => {
    expect(applySettingByKey('notifications-enabled', 'false')).toEqual({
      ok: true,
      patch: { notificationsEnabled: false },
      value: 'false',
    })
    expect(applySettingByKey('agent-status-enabled', 'true')).toEqual({
      ok: true,
      patch: { agentStatusEnabled: true },
      value: 'true',
    })
    expect(applySettingByKey('session-restore-enabled', 'false')).toEqual({
      ok: true,
      patch: { sessionRestoreEnabled: false },
      value: 'false',
    })
    expect(applySettingByKey('ports-tooltip-enabled', 'true')).toEqual({
      ok: true,
      patch: { portsTooltipEnabled: true },
      value: 'true',
    })
  })

  it('booleans are strict — anything but true/false is badParams', () => {
    for (const bad of ['yes', '1', 'TRUE', 'on', '']) {
      const out = applySettingByKey('notifications-enabled', bad)
      expect(out.ok).toBe(false)
      if (!out.ok) {
        expect(out.error.code).toBe('badParams')
        expect(out.error.message).toContain('true or false')
      }
    }
  })

  it('default-launch-mode accepts gui|tui and refuses the rest', () => {
    expect(applySettingByKey('default-launch-mode', 'tui')).toEqual({
      ok: true,
      patch: { defaultLaunchMode: 'tui' },
      value: 'tui',
    })
    const out = applySettingByKey('default-launch-mode', 'headless')
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.error.message).toContain('gui or tui')
  })

  it('show-tab-branch / show-tab-folders patch the display toggles', () => {
    expect(applySettingByKey('show-tab-branch', 'false')).toEqual({
      ok: true,
      patch: { showTabBranch: false },
      value: 'false',
    })
    expect(applySettingByKey('show-tab-folders', 'true')).toEqual({
      ok: true,
      patch: { showTabFolders: true },
      value: 'true',
    })
  })

  it('default-shell keeps a path verbatim and "auto" clears to null', () => {
    expect(applySettingByKey('default-shell', '/usr/bin/fish')).toEqual({
      ok: true,
      patch: { defaultShell: '/usr/bin/fish' },
      value: '/usr/bin/fish',
    })
    expect(applySettingByKey('default-shell', 'AUTO')).toEqual({
      ok: true,
      patch: { defaultShell: null },
      value: 'auto',
    })
    const out = applySettingByKey('default-shell', '   ')
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.error.code).toBe('badParams')
  })

  it('sidebar-width takes whole pixels only', () => {
    expect(applySettingByKey('sidebar-width', '280')).toEqual({
      ok: true,
      patch: { sidebarWidth: 280 },
      value: '280',
    })
    for (const bad of ['0', '-3', '12.5', 'wide']) {
      const out = applySettingByKey('sidebar-width', bad)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.error.code).toBe('badParams')
    }
    expect(applySettingByKey('sidebar-width', 'auto')).toEqual({
      ok: true,
      patch: { sidebarWidth: null },
      value: 'auto',
    })
  })

  it('an unknown key is settingNotFound with the enumerated key list', () => {
    const out = applySettingByKey('storestation-enabled', 'true')
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.error.code).toBe('settingNotFound')
      expect(out.error.next[0]).toContain('notifications-enabled')
    }
  })

  // --- the v2.0.0 keys (#146) — the same contracts the Rust settings_set
  // carries offline, so the CLI and the UI toggle cannot diverge ---------------

  it('agents-view-placement accepts off|docked|separate and refuses the rest (#146)', () => {
    expect(applySettingByKey('agents-view-placement', 'separate')).toEqual({
      ok: true,
      patch: { agentsViewPlacement: 'separate' },
      value: 'separate',
    })
    const out = applySettingByKey('agents-view-placement', 'floating')
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.error.message).toContain('off, docked or separate')
  })

  it('agents-view-split-height takes whole pixels or "auto" (#146)', () => {
    expect(applySettingByKey('agents-view-split-height', '180')).toEqual({
      ok: true,
      patch: { agentsViewSplitHeight: 180 },
      value: '180',
    })
    expect(applySettingByKey('agents-view-split-height', 'auto')).toEqual({
      ok: true,
      patch: { agentsViewSplitHeight: null },
      value: 'auto',
    })
    for (const bad of ['0', '-3', '12.5', 'tall']) {
      const out = applySettingByKey('agents-view-split-height', bad)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.error.code).toBe('badParams')
    }
  })

  it('switcher-label-* patch the WHOLE labels block from the current values (#146)', () => {
    // With the defaults as current, the other two labels stay at defaults.
    expect(applySettingByKey('switcher-label-local', 'Work')).toEqual({
      ok: true,
      patch: { switcherLabels: { local: 'Work', agents: 'Agents', ssh: 'SSH' } },
      value: 'Work',
    })
    // With saved renames as current, the siblings keep their saved names —
    // the shallow-merge safety that makes `settings set` and a UI rename
    // land the same patch.
    const current = { ...defaultSettings, switcherLabels: { local: 'Work', agents: 'Team', ssh: 'SSH' } }
    expect(applySettingByKey('switcher-label-ssh', 'Serwery', current)).toEqual({
      ok: true,
      patch: { switcherLabels: { local: 'Work', agents: 'Team', ssh: 'Serwery' } },
      value: 'Serwery',
    })
    // Blank is refused.
    const out = applySettingByKey('switcher-label-agents', '   ')
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.error.code).toBe('badParams')
  })

  it('livebar-enabled is a strict boolean patching the whole block (#146)', () => {
    const current = { ...defaultSettings, livebar: { enabled: true, segments: ['unread'] } }
    expect(applySettingByKey('livebar-enabled', 'false', current)).toEqual({
      ok: true,
      patch: { livebar: { enabled: false, segments: ['unread'] } },
      value: 'false',
    })
    const out = applySettingByKey('livebar-enabled', 'on')
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.error.message).toContain('true or false')
  })

  it('livebar-segments takes a comma-joined pool list, deduped (#146)', () => {
    expect(applySettingByKey('livebar-segments', 'folder, agent-status, folder, unread')).toEqual({
      ok: true,
      patch: { livebar: { enabled: true, segments: ['folder', 'agent-status', 'unread'] } },
      value: 'folder,agent-status,unread',
    })
    const unknown = applySettingByKey('livebar-segments', 'nope')
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error.message).toContain('agent-status, workspace, folder')
    const empty = applySettingByKey('livebar-segments', ',')
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error.message).toContain('at least one segment')
  })
})

describe('readSettingByKey: `settings get` agreement', () => {
  it('every key reads back what set wrote (one round trip per key)', () => {
    const s = { ...defaultSettings }
    for (const key of SETTING_KEYS) {
      const outcome = applySettingByKey(key, readSettingByKey(s, key) as string)
      expect(outcome.ok).toBe(true)
    }
    // Spot checks on the non-trivial coercions.
    expect(readSettingByKey(s, 'default-shell')).toBe('auto')
    expect(readSettingByKey(s, 'sidebar-width')).toBe('auto')
    expect(readSettingByKey({ ...s, sidebarWidth: 312 }, 'sidebar-width')).toBe('312')
    expect(readSettingByKey({ ...s, defaultShell: '/bin/zsh' }, 'default-shell')).toBe('/bin/zsh')
    // The v2.0.0 keys (#146): reads and writes agree per key.
    expect(readSettingByKey(s, 'agents-view-placement')).toBe('off')
    expect(readSettingByKey(s, 'agents-view-split-height')).toBe('auto')
    expect(
      readSettingByKey({ ...s, agentsViewSplitHeight: 180 }, 'agents-view-split-height'),
    ).toBe('180')
    expect(readSettingByKey(s, 'switcher-label-agents')).toBe('Agents')
    expect(
      readSettingByKey({ ...s, switcherLabels: { local: 'Local', agents: 'Team', ssh: 'SSH' } }, 'switcher-label-agents'),
    ).toBe('Team')
    expect(readSettingByKey(s, 'livebar-enabled')).toBe('true')
    expect(readSettingByKey(s, 'livebar-segments')).toBe('agent-status,workspace,folder')
    expect(
      readSettingByKey({ ...s, livebar: { enabled: true, segments: ['unread', 'folder'] } }, 'livebar-segments'),
    ).toBe('unread,folder')
  })

  it('readAllSettings covers exactly the documented keys', () => {
    const all = readAllSettings(defaultSettings)
    expect(Object.keys(all).sort()).toEqual([...SETTING_KEYS].sort())
    expect(all['show-tab-folders']).toBe('false')
    expect(all['notifications-enabled']).toBe('true')
  })

  it('an unknown key reads as null (the caller answers settingNotFound)', () => {
    expect(readSettingByKey(defaultSettings, 'analytics-enabled')).toBeNull()
  })
})

// --- v2.1.0 (#139): the accent key --------------------------------------------
//
// The value model is the Rust settings_store's (plan decision 8): 'default'
// (the Rust None — the stylesheet's blue) or a STRICT lowercase #rrggbb.
// SET is strict (junk refused naming the two valid shapes); LOAD is
// junk-tolerant (any junk coerces to 'default', never a broken accent) —
// exactly the Rust deserialize's split. One junk field never resets the
// other settings (the sidebarWidth lesson).
import { isStrictAccentHex } from './settings'

describe('the accent key (#139, v2.1.0)', () => {
  it('the default is the stylesheet\'s blue (the Rust None)', () => {
    expect(defaultSettings.accent).toBe('default')
  })

  it('isStrictAccentHex accepts ONLY a lowercase #rrggbb', () => {
    expect(isStrictAccentHex('#6aa0ff')).toBe(true)
    expect(isStrictAccentHex('#2f7d52')).toBe(true)
    expect(isStrictAccentHex('#6AA0FF')).toBe(false) // uppercase falls back…
    expect(isStrictAccentHex('#6aa0f')).toBe(false) // …a shorthand…
    expect(isStrictAccentHex('#6aa0ff0')).toBe(false) // …seven digits…
    expect(isStrictAccentHex('6aa0ff')).toBe(false) // …no hash…
    expect(isStrictAccentHex('')).toBe(false)
  })

  it('coerceSettings: a strict lowercase hex survives the load', () => {
    expect(coerceSettings({ accent: '#2f7d52' }).accent).toBe('#2f7d52')
    expect(coerceSettings({ accent: 'default' }).accent).toBe('default')
  })

  it('coerceSettings: ANY junk loads as default (never a broken accent)', () => {
    expect(coerceSettings({ accent: '#6AA0FF' }).accent).toBe('default')
    expect(coerceSettings({ accent: '#6aa0f' }).accent).toBe('default')
    expect(coerceSettings({ accent: 'blue' }).accent).toBe('default')
    expect(coerceSettings({ accent: 42 }).accent).toBe('default')
    expect(coerceSettings({ accent: null }).accent).toBe('default')
    expect(coerceSettings({}).accent).toBe('default') // a pre-#139 file
  })

  it('one junk accent never resets the other settings', () => {
    const loaded = coerceSettings({
      notificationsEnabled: false,
      showTabFolders: true,
      sidebarWidth: 312,
      accent: '#NOPE',
    })
    expect(loaded.accent).toBe('default')
    expect(loaded.notificationsEnabled).toBe(false)
    expect(loaded.showTabFolders).toBe(true)
    expect(loaded.sidebarWidth).toBe(312)
  })

  it("applySettingByKey: 'default' clears back to the stylesheet's blue", () => {
    expect(applySettingByKey('accent', 'default')).toEqual({
      ok: true,
      patch: { accent: 'default' },
      value: 'default',
    })
  })

  it('applySettingByKey: a strict lowercase hex persists verbatim', () => {
    expect(applySettingByKey('accent', '#2f7d52')).toEqual({
      ok: true,
      patch: { accent: '#2f7d52' },
      value: '#2f7d52',
    })
    // The value is trimmed — a CLI hand-typing spaces still lands strict.
    expect(applySettingByKey('accent', '  #2f7d52  ')).toEqual({
      ok: true,
      patch: { accent: '#2f7d52' },
      value: '#2f7d52',
    })
  })

  it('applySettingByKey: junk is REFUSED naming the two valid shapes (strict on SET)', () => {
    for (const junk of ['#2F7D52', 'blue', '#2f7d5', '']) {
      const out = applySettingByKey('accent', junk)
      expect(out.ok, JSON.stringify(junk)).toBe(false)
      if (!out.ok) {
        expect(out.error.code).toBe('badParams')
        expect(out.error.message).toContain('use default or #rrggbb')
      }
    }
  })

  it('the accent key joins the CLI/app mapping and round-trips through get', () => {
    expect(SETTING_KEYS).toContain('accent')
    const s = { ...defaultSettings, accent: '#2f7d52' }
    expect(readSettingByKey(s, 'accent')).toBe('#2f7d52')
    expect(readSettingByKey({ ...s, accent: 'default' }, 'accent')).toBe('default')
    expect(readAllSettings(s)['accent']).toBe('#2f7d52')
  })
})

// --- v2.1.0 PO round 3 (#166): the bg key -------------------------------------
//
// The accent's value model verbatim against an INDEPENDENT field: 'default'
// (the Rust None — the stylesheet's own surfaces) or a STRICT lowercase
// #rrggbb the --bg-* surface family blends toward (src/appBg.ts). SET is
// strict (junk refused naming the two valid shapes), LOAD is junk-tolerant
// (any junk coerces to 'default', never a broken wash) — the Rust split. The
// one thing this key adds over being a second accent: picking one NEVER
// touches the other.
describe('the bg key (#166, v2.1.0 PO round 3)', () => {
  it("the default is the stylesheet's own surfaces (the Rust None)", () => {
    expect(defaultSettings.bg).toBe('default')
  })

  it('coerceSettings: a strict lowercase hex survives; ANY junk loads as default', () => {
    expect(coerceSettings({ bg: '#2f7d52' }).bg).toBe('#2f7d52')
    expect(coerceSettings({ bg: 'default' }).bg).toBe('default')
    for (const junk of ['#6AA0FF', '#6aa0f', 'blue', 42, null]) {
      expect(coerceSettings({ bg: junk }).bg, JSON.stringify(junk)).toBe('default')
    }
    expect(coerceSettings({}).bg).toBe('default') // a pre-#166 file
  })

  it('junk bg never resets the other settings — the accent included', () => {
    const loaded = coerceSettings({ accent: '#2f7d52', bg: '#NOPE', showTabFolders: true })
    expect(loaded.bg).toBe('default')
    expect(loaded.accent).toBe('#2f7d52')
    expect(loaded.showTabFolders).toBe(true)
  })

  it("applySettingByKey: 'default' clears, a strict hex persists verbatim (trimmed)", () => {
    expect(applySettingByKey('bg', 'default')).toEqual({
      ok: true,
      patch: { bg: 'default' },
      value: 'default',
    })
    expect(applySettingByKey('bg', '#112233')).toEqual({
      ok: true,
      patch: { bg: '#112233' },
      value: '#112233',
    })
    // The value is trimmed — a CLI hand-typing spaces still lands strict.
    expect(applySettingByKey('bg', '  #112233  ')).toEqual({
      ok: true,
      patch: { bg: '#112233' },
      value: '#112233',
    })
  })

  it('applySettingByKey: junk is REFUSED naming the two valid shapes (strict on SET)', () => {
    for (const junk of ['#AABBCC', 'blue', '#11223', '']) {
      const out = applySettingByKey('bg', junk)
      expect(out.ok, JSON.stringify(junk)).toBe(false)
      if (!out.ok) {
        expect(out.error.code).toBe('badParams')
        expect(out.error.message).toContain('use default or #rrggbb')
      }
    }
  })

  it('the two keys are INDEPENDENT: one patch never carries the other field', () => {
    const accentPick = applySettingByKey('accent', '#2f7d52')
    expect(accentPick.ok).toBe(true)
    if (accentPick.ok) expect(accentPick.patch.bg).toBeUndefined()
    const bgPick = applySettingByKey('bg', '#112233')
    expect(bgPick.ok).toBe(true)
    if (bgPick.ok) expect(bgPick.patch.accent).toBeUndefined()
  })

  it('the bg key joins the CLI/app mapping and round-trips through get', () => {
    expect(SETTING_KEYS).toContain('bg')
    const s = { ...defaultSettings, bg: '#112233' }
    expect(readSettingByKey(s, 'bg')).toBe('#112233')
    expect(readSettingByKey({ ...s, bg: 'default' }, 'bg')).toBe('default')
    expect(readAllSettings(s)['bg']).toBe('#112233')
  })
})

// --- v2.2.0 (#172/#174): the shortcuts map + the shortcut-<id> keys -----------
//
// The FIRST map-valued settings field. The wire shape is ONE JSON object
// under `shortcuts` (action id -> canonical chord) on both sides. LOAD is
// junk-tolerant PER ENTRY (coerceShortcuts mirrors the Rust
// coerce_shortcuts_value): an unknown id or a chord failing the shared
// grammar drops ALONE — one bad entry never poisons the map. SET is strict
// through applySettingByKey('shortcut-<id>', …): 'default' clears the
// override, a valid chord persists (only after the conflict check passes),
// junk is refused naming the valid families, an unknown action id is
// refused naming the known ids, and a chord another action already binds
// is refused naming that action (decision 5 — the CLI's twin).

describe('coerceShortcuts / the shortcuts field (v2.2.0)', () => {
  it('the default is {} — every action on its registry default', () => {
    expect(defaultSettings.shortcuts).toEqual({})
    expect(coerceSettings({}).shortcuts).toEqual({})
    expect(coerceSettings({ shortcuts: {} }).shortcuts).toEqual({})
  })

  it('a pre-v2.2.0 file (no shortcuts key) loads unchanged', () => {
    const loaded = coerceSettings({
      notificationsEnabled: false,
      accent: '#2f7d52',
      bg: '#112233',
    })
    expect(loaded.shortcuts).toEqual({})
    expect(loaded.notificationsEnabled).toBe(false)
    expect(loaded.accent).toBe('#2f7d52')
    expect(loaded.bg).toBe('#112233')
  })

  it('a non-object shortcuts value loads as {} (never a crash)', () => {
    for (const junk of [5, 'x', [], null, true]) {
      expect(coerceSettings({ shortcuts: junk }).shortcuts, JSON.stringify(String(junk))).toEqual({})
    }
  })

  it('valid entries survive the load verbatim', () => {
    expect(
      coerceSettings({
        shortcuts: {
          'new-workspace': 'Ctrl+Shift+D',
          'split-vertical': 'Ctrl+Shift+Q',
          'open-settings': 'Meta+,',
        },
      }).shortcuts,
    ).toEqual({
      'new-workspace': 'Ctrl+Shift+D',
      'split-vertical': 'Ctrl+Shift+Q',
      'open-settings': 'Meta+,',
    })
  })

  it('junk drops PER ENTRY: the bad entry alone, the others survive', () => {
    const loaded = coerceSettings({
      shortcuts: {
        'new-workspace': 'Ctrl+Shift+D', // valid — survives
        'not-an-action': 'Ctrl+Shift+D', // unknown id — dropped
        'close-panel': 'Ctrl+W', // malformed chord — dropped
        'toggle-zoom': 'ctrl+shift+z', // wrong case — dropped
        'jump-to-unread': 'Ctrl+Shift+U', // valid — survives
      },
    })
    expect(loaded.shortcuts).toEqual({
      'new-workspace': 'Ctrl+Shift+D',
      'jump-to-unread': 'Ctrl+Shift+U',
    })
  })

  it('a non-string chord value drops alone', () => {
    expect(
      coerceSettings({ shortcuts: { 'close-panel': 42, 'new-tab': 'Ctrl+Shift+T' } }).shortcuts,
    ).toEqual({ 'new-tab': 'Ctrl+Shift+T' })
  })

  it('one junk shortcuts field never resets the other settings', () => {
    const loaded = coerceSettings({
      notificationsEnabled: false,
      sidebarWidth: 312,
      shortcuts: 7,
    })
    expect(loaded.shortcuts).toEqual({})
    expect(loaded.notificationsEnabled).toBe(false)
    expect(loaded.sidebarWidth).toBe(312)
  })
})

describe('the shortcut-<id> keys (v2.2.0): applySettingByKey', () => {
  it('every registry action has its key in the SETTING_KEYS mapping', () => {
    for (const id of SHORTCUT_ACTIONS) expect(SETTING_KEYS).toContain(`shortcut-${id}`)
    // …and nothing else smuggles in under the prefix.
    const shortcutKeys = SETTING_KEYS.filter((k) => k.startsWith('shortcut-'))
    expect(shortcutKeys).toHaveLength(SHORTCUT_ACTIONS.length)
  })

  it('a valid chord persists — the patch carries the WHOLE map', () => {
    const out = applySettingByKey('shortcut-split-vertical', 'Ctrl+Shift+Q')
    expect(out).toEqual({
      ok: true,
      patch: { shortcuts: { 'split-vertical': 'Ctrl+Shift+Q' } },
      value: 'Ctrl+Shift+Q',
    })
  })

  it('a set merges with the OTHER saved overrides (rebuilt from current)', () => {
    const current = {
      ...defaultSettings,
      shortcuts: { 'close-panel': 'Ctrl+Shift+Q' },
    }
    const out = applySettingByKey('shortcut-new-workspace', 'Ctrl+Shift+D', current)
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.patch.shortcuts).toEqual({
        'close-panel': 'Ctrl+Shift+Q',
        'new-workspace': 'Ctrl+Shift+D',
      })
    }
  })

  it('the chord value is trimmed — CLI hand-typed spaces still land strict', () => {
    const out = applySettingByKey('shortcut-new-tab', '  Ctrl+Shift+R  ')
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.patch.shortcuts).toEqual({ 'new-tab': 'Ctrl+Shift+R' })
  })

  it('"default" clears the override — only that action\'s key leaves the map', () => {
    const current = {
      ...defaultSettings,
      shortcuts: { 'new-workspace': 'Ctrl+Shift+D', 'close-panel': 'Ctrl+Shift+Q' },
    }
    const out = applySettingByKey('shortcut-new-workspace', 'default', current)
    expect(out).toEqual({
      ok: true,
      patch: { shortcuts: { 'close-panel': 'Ctrl+Shift+Q' } },
      value: 'default',
    })
    // Clearing an action with no override is a harmless no-op patch.
    const out2 = applySettingByKey('shortcut-new-tab', 'default', current)
    expect(out2.ok).toBe(true)
    if (out2.ok) expect(out2.patch.shortcuts).toEqual(current.shortcuts)
  })

  it('junk shapes are REFUSED naming the valid families (strict on SET)', () => {
    for (const junk of ['Q', 'Ctrl+Q', 'Ctrl+Shift+', 'ctrl+shift+a', 'Ctrl+Shift+AB', 'Alt+Shift+Q', '']) {
      const out = applySettingByKey('shortcut-new-workspace', junk)
      expect(out.ok, JSON.stringify(junk)).toBe(false)
      if (!out.ok) {
        expect(out.error.code).toBe('badParams')
        expect(out.error.message).toContain('Ctrl+Shift+<letter>')
        expect(out.error.message).toContain('Ctrl+Shift+<digit>')
        expect(out.error.message).toContain('Ctrl+Shift+<ArrowKey>')
        expect(out.error.message).toContain('Meta+,')
      }
    }
  })

  it('an unknown action id is REFUSED naming the known ids', () => {
    const out = applySettingByKey('shortcut-not-an-action', 'Ctrl+Shift+D')
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.error.code).toBe('settingNotFound')
      expect(out.error.message).toContain('unknown shortcut action "not-an-action"')
      for (const id of SHORTCUT_ACTIONS) expect(out.error.message).toContain(id)
    }
  })

  it('a chord another action binds is REFUSED naming that action (decision 5)', () => {
    // Against the DEFAULTS: Ctrl+Shift+N belongs to new-workspace.
    const out = applySettingByKey('shortcut-split-vertical', 'Ctrl+Shift+N')
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.error.code).toBe('badParams')
      expect(out.error.message).toContain('"Ctrl+Shift+N" is already bound to new-workspace')
    }
    // Against an OVERRIDE: close-panel rebound to Q makes Q taken everywhere.
    const current = {
      ...defaultSettings,
      shortcuts: { 'close-panel': 'Ctrl+Shift+Q' },
    }
    const out2 = applySettingByKey('shortcut-jump-to-unread', 'Ctrl+Shift+Q', current)
    expect(out2.ok).toBe(false)
    if (!out2.ok) expect(out2.error.message).toContain('already bound to close-panel')
  })

  it('re-saving an action its own chord is NOT a conflict', () => {
    const current = {
      ...defaultSettings,
      shortcuts: { 'split-vertical': 'Ctrl+Shift+Q' },
    }
    const out = applySettingByKey('shortcut-split-vertical', 'Ctrl+Shift+Q', current)
    expect(out.ok).toBe(true)
  })

  it('the Meta+, slot conflicts like any other chord', () => {
    const out = applySettingByKey('shortcut-new-tab', 'Meta+,')
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.error.message).toContain('already bound to open-settings')
  })

  it('a refused shortcut SET persists nothing — accent/bg untouched', () => {
    const current = {
      ...defaultSettings,
      accent: '#2f7d52',
      bg: '#112233',
      shortcuts: { 'new-tab': 'Ctrl+Shift+T' },
    }
    // Ctrl+Shift+T is new-tab's SAVED override — taken.
    const out = applySettingByKey('shortcut-new-workspace', 'Ctrl+Shift+T', current)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      // The patch is absent on a refusal — nothing to apply.
      expect(out.error.code).toBe('badParams')
      expect(out.error.message).toContain('already bound to new-tab')
    }
    // And the shortcut patch itself never carries the color fields.
    const okOut = applySettingByKey('shortcut-new-workspace', 'Ctrl+Shift+D', current)
    expect(okOut.ok).toBe(true)
    if (okOut.ok) {
      expect(okOut.patch.accent).toBeUndefined()
      expect(okOut.patch.bg).toBeUndefined()
      // The saved overrides survive a refused-then-accepted sequence.
      expect(okOut.patch.shortcuts).toEqual({
        'new-tab': 'Ctrl+Shift+T',
        'new-workspace': 'Ctrl+Shift+D',
      })
    }
  })
})

describe('the shortcut-<id> keys (v2.2.0): readSettingByKey', () => {
  it('reads the EFFECTIVE chord: the override when saved, else the default', () => {
    // Defaults.
    expect(readSettingByKey(defaultSettings, 'shortcut-new-workspace')).toBe('Ctrl+Shift+N')
    expect(readSettingByKey(defaultSettings, 'shortcut-open-command-palette')).toBe('Ctrl+Shift+P')
    expect(readSettingByKey(defaultSettings, 'shortcut-open-settings')).toBe('Meta+,')
    expect(readSettingByKey(defaultSettings, 'shortcut-next-workspace')).toBe('Ctrl+Shift+ArrowRight')
    // Overrides.
    const s = {
      ...defaultSettings,
      shortcuts: { 'new-workspace': 'Ctrl+Shift+D', 'open-settings': 'Meta+,' },
    }
    expect(readSettingByKey(s, 'shortcut-new-workspace')).toBe('Ctrl+Shift+D')
    expect(readSettingByKey(s, 'shortcut-close-panel')).toBe('Ctrl+Shift+W')
  })

  it('an unknown action id reads as null (the caller answers settingNotFound)', () => {
    expect(readSettingByKey(defaultSettings, 'shortcut-not-an-action')).toBeNull()
  })

  it('readAllSettings covers every shortcut key with the effective chords', () => {
    const all = readAllSettings({
      ...defaultSettings,
      shortcuts: { 'new-workspace': 'Ctrl+Shift+D' },
    })
    for (const id of SHORTCUT_ACTIONS) {
      const key = `shortcut-${id}`
      expect(key in all, key).toBe(true)
    }
    expect(all['shortcut-new-workspace']).toBe('Ctrl+Shift+D')
    expect(all['shortcut-split-vertical']).toBe('Ctrl+Shift+E')
  })
})
