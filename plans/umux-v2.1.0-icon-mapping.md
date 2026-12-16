# umux v2.1.0 — Icon mapping table (#100 / issue #161)

**Library:** [`@tabler/icons-react`](https://tabler.io/icons) — pinned EXACT `3.59.0` in `package.json` (no `^`/`~`), named imports only (tree-shaking is a stated requirement; a barrel `import * as Icons` would drag the whole set into the bundle).
**PO review note:** Tabler's shapes are NOT pixel-identical to the hand-rolled set (the PRD accepts the closest equivalent on review). Every substitution that is not a same-metaphor match is flagged **[SUBST]** below — the PO reviews these at HITL.

## Shared defaults (set once, matching the old hand-rolled set)

- **Stroke:** Tabler's default `stroke={2}` — identical to the old `strokeWidth="2"`. Passed nowhere; one shared default.
- **Size:** every icon-bearing control already owns its size via a CSS descendant rule (`.icon-btn svg` 15px, `.menu-item svg` 15px, `.tab-close svg` 11px, `.panel-close svg` 12px, `.sidebar-expand svg` 16px, `.mute-button svg` 15px, `.livebar-config-remove svg` 11px, `.fallback-dismiss svg` 14px, `.row-pin`/`.row-folder`/`.tab-pin`/`.drag-ghost-icon` 11–12px, `.agents-header__chevron` 12px), and CSS `width`/`height` override the icons' width/height ATTRIBUTES — so the set stays exactly as sized before, with zero per-site `size` props. The pinned `--control-size`/`--close-size` suites in `apple-design.test.ts` / `design-tokens.test.ts` stay green untouched.
- **Color:** Tabler defaults to `stroke="currentColor"`; the tint paths (#69/#70) pass `style={{ color: … }}` / `className` through exactly as before — the icon still BECOMES the color marker.
- **Bundle:** `npm run build` with the 21 named icons lands the main chunk at ~322 kB (~95 kB gzip) — tree-shaking confirmed working.

## Hand-rolled → Tabler (all in `src/WorkspaceShell.tsx` unless noted)

| Hand-rolled (old inline SVG) | Tabler component | Match |
|---|---|---|
| PlusIcon | `IconPlus` | 1:1 |
| ChevronDownIcon | `IconChevronDown` | 1:1 |
| PencilIcon | `IconPencil` | 1:1 (same pencil-with-underline metaphor; Tabler's body geometry differs by a hair) |
| ColorIcon (half-filled dot) | `IconContrast` | **[SUBST]** — the filled right half becomes Tabler's stroked chord line; at menu size it still reads "half-filled circle" |
| MinimizeIcon (a line) | `IconMinus` | 1:1 |
| MaximizeIcon (rounded square) | `IconSquare` | 1:1 (same rounded-square glyph) |
| CloseIcon (X) | `IconX` | 1:1 |
| SidebarCollapseIcon | `IconLayoutSidebarLeftCollapse` | ~1:1 (panel, left rail, left chevron — same parts) |
| SidebarExpandIcon | `IconLayoutSidebarLeftExpand` | ~1:1 (same parts, right chevron) |
| PinIcon (vertical pushpin + stem) | `IconPinned` | ~1:1 — Tabler's vertical pushpin WITH the stem, chosen over `IconPin` (a diagonal pushpin without a stem) to keep the silhouette; the name says "pinned", the metaphor is the same pin |
| FolderIcon | `IconFolder` | ~1:1 (Tabler's folder tab geometry differs slightly) |
| FolderFilledIcon | `IconFolderFilled` | ~1:1 (the filled variant of the same folder) |
| FolderPlusIcon | `IconFolderPlus` | ~1:1 |
| SplitHorizontalIcon (rect + vertical divider) | `IconLayoutColumns` | ~1:1 |
| SplitVerticalIcon (rect + horizontal divider) | `IconLayoutRows` | ~1:1 |
| SeparateIcon (two detached rects) | `IconArrowsSplit2` | **[SUBST]** — Tabler has no "two detached rectangles"; the split-apart arrows carry the "pull the split into separate tabs" metaphor instead |
| RefreshIcon | `IconRefresh` | 1:1 |
| ZoomIcon (corners out) | `IconArrowsDiagonal` | ~1:1 (same two-corner expand arrows) |
| UnzoomIcon (corners in) | `IconArrowsDiagonalMinimize` | ~1:1 (same corners folding back) |
| SettingsIcon (gear) | `IconSettings` | ~1:1 (Tabler's gear-tooth curve differs from the feather-style teeth) |

## Duplicated inline close SVGs → `IconX`

| Site | File |
|---|---|
| Settings header close | `src/SettingsDialog.tsx` |
| Livebar segment remove × | `src/SettingsDialog.tsx` (livebar configurator) |
| Import wizard header close | `src/ImportWizardDialog.tsx` |
| Update banner dismiss | `src/WorkspaceShell.tsx` |

## Mute bell → the pair

| Old | New | Notes |
|---|---|---|
| Inline bell SVG + `.is-muted` strike-through intent | `src/NotificationMuteButton.tsx`: `IconBell` (audible) ⇄ `IconBellOff` (muted) | The CSS strike-through trick is dead — the muted state renders `IconBellOff` DIRECTLY; behavior (aria-pressed, label, toggle) unchanged |

## Scope note

In-app UI icons only. The Tauri bundle icons (app logo, installer art) are out of scope (#100). No raw `<svg` element remains anywhere in `src/` after this swap — the guard test added with this version keeps it that way (enforced going forward).
