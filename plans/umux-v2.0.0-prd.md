# umux v2.0.0 — PRD (Agents View, unread markers, the sidebar switcher & umux Livebar)

**Status:** planned — was the core of v1.8.0 ("agent UX & convenience"); **renumbered 2026-09-12** into its own release after the TUI (v1.9.0). The Agents View stories were added 2026-09-08; the placement setting (#135) and the sidebar switcher (#130) come from the 2026-09-12 SSH View discovery. The **umux Livebar** section (stories #177–#184) was added **2026-12-14**, transcribed from the 2026-10-28 discovery recorded in the repo CLAUDE.md roadmap and the v2.0.0 implementation plan — transcription only, no new scope (see that section's notes).
**Source of truth:** master PRD [`umux-prd.md`](./umux-prd.md) — on any conflict the master wins.
**Note:** the *Ecosystem* PRD lives on the `development` branch (as `umux-v3.0.0-prd.md` there); this file is the main-branch extract for roadmap v2.0.0.

## Problem Statement

When several agents run at once, finished panels are easy to miss — the user hunts tab-by-tab to find who is done. The agents themselves are invisible as a group: there is no single place that says "these three CLIs are running right now, here is where each one lives". And as umux grows three sidebar surfaces (workspaces, agents, SSH), the sidebar needs one obvious structure instead of an ever-longer single list.

## Solution

Finished/waiting panels carry **unread markers** (ring around the panel, badge on its tab and workspace row) that clear only when viewed, plus a **jump-to-unread** shortcut. The **Agents View** lists every currently running agent — as a docked split at the bottom of the sidebar *or* as a separate full view, per a Settings choice. And the sidebar gets a **view switcher — [Local][Agents][SSH]** — with **renameable tab labels**; the SSH tab itself arrives in v2.5.0. The version also ships the **umux Livebar** — the umux logo in the system bar opening a small panel that lists every running agent (see the [umux Livebar](#umux-livebar-177184-added-2026-12-14) section at the end).

## User Stories

*(story numbers match the master PRD)*

- **56.** As a developer, I want a finished or waiting panel to carry a visible marker (ring around the panel, badge on its tab and workspace row) that clears only when I view that panel, so that I never hunt tab-by-tab for who finished.
- **57.** As a developer, I want a shortcut that jumps to the most recent unviewed finished/waiting panel, so that one keypress takes me where attention is needed.
- **128.** *(added 2026-09-08)* As a developer running several AI CLIs at once, I want an **Agents View** listing every currently running agent as one row showing its agent-status chip, its folder, and its tab name, so that I see all running agents at a glance. Entries appear the moment a CLI agent (Claude Code, Codex, Grok, …) is detected and disappear the moment it exits; ordering is by most recent signal, newest first.
- **129.** *(added 2026-09-08)* As a user, I want clicking an Agents View row to take me straight to that agent — expand its group if collapsed, switch to its workspace, activate its tab, and focus its panel, also clearing that panel's unread badge (story #56) — while the section is a collapsed dark **AGENTS** header whose chevron is visible only when agents are running; **local panels only** for now (SSH later).
- **135.** *(added 2026-09-12)* As a user, I want the Agents View placement in Settings — **off by default** (story #129 stands) / docked split at the bottom of the Local view / a separate full **[Agents]** tab — so that I choose how agents surface; the [Agents] tab appears in the switcher only in the separate-tab mode.
- **130.** *(added 2026-09-12)* As a user, I want a view switcher at the top of the sidebar — **[Local][Agents][SSH]** — where Local is today's workspace view, Agents lists every running agent, and SSH manages remote machines (from v2.5.0), so that the three surfaces share one sidebar. *(Names are defaults only — every tab label can be renamed in place and the custom names persist.)*

## Implementation Decisions

- **Unread markers** — derived from the same OSC-derived agent-state stream (working → finished/waiting); cleared on panel view; never from screen-content reading.
- **Agents View detection** *(decided 2026-09-08)* — membership comes from the same OSC-derived agent-state stream plus PTY lifetime (panel gets an exit signal / tab closed), staying within the "no process polling" hard constraint. **Alternative noted:** OS-level process detection would catch agents more literally but breaks the standing constraint — revisit only if OSC-based membership proves insufficient.
- **Docked layout** *(decided 2026-09-08)* — in the split mode the section sits at the bottom of the sidebar behind a vertical (up-down) drag-resizable split; rows sorted by most recent agent signal, newest first; each row = agent-status chip + folder + tab name; the collapsed dark **AGENTS** header shows its chevron only while agents are running (no EmptyState when the list is empty). Local panels only; SSH later.
- **Placement setting (#135, 2026-09-12)** — one Settings choice: *off (default)* / *docked split* / *separate tab*. In the separate-tab mode the section renders as a full view behind the **[Agents]** switcher tab; in the docked mode the [Agents] tab is not shown; with *off* neither appears and the sidebar is exactly today's.
- **Switcher labels (#130)** — the three tab labels ("Local", "Agents", "SSH") are defaults; each can be renamed in place and the custom names persist in settings.
- **Menu entries** — per the story #84 standing rule, all new controls get registry-driven menu entries when the menu registry lands (v2.3.0).

## Assumptions

- Users accept that markers clear only on actually viewing the panel (not on window focus).
- The OSC/PTY-based detection is sufficient to list running agents without process polling.

## Tradeoffs Considered

- **Deriving "unread" from terminal output content** — rejected: unread state comes from OSC-derived agent state only, consistent with the standing detection rules.
- **Clearing markers on window focus** — rejected: passive focus would silently mark work as seen; clearing happens on viewing the panel itself.
- **Agents View via OS process detection** — rejected for now (breaks the "no process polling" constraint); noted as the fallback.
- **A single fixed placement** — superseded 2026-09-12: the PO chose the three-way Settings choice (off / split / separate tab) over the original single switch.

## Validation Strategy

- **Unread markers (#56):** an agent finishes in a background panel → ring + badges appear; they clear only after Adam views that panel.
- **Jump-to-unread (#57):** with several unread panels, one shortcut lands on the most recent one.
- **Agents View (#128–#129):** in the docked mode, launching `claude` in a background tab makes a row appear under AGENTS within a moment; clicking it lands in that exact workspace/tab/panel and clears its unread badge; exiting the CLI removes the row; with several agents, newest signal is on top; dragging the split changes the section's height and persists.
- **Placement (#135):** switching between off / split / separate tab changes only what the setting promises; the default leaves the sidebar exactly as before.
- **Switcher (#130):** labels rename and persist across restarts; the [SSH] tab is present but shows the coming-soon state until v2.5.0 (or ships hidden until then — decided at /carve).

## Out of Scope

- Agents View for **SSH/remote panels** — deferred (2026-09-08: local panels only for now).
- The SSH view itself — v2.5.0.
- Background daemon — v1.7.0. Command palette and shortcut editor — v2.2.0. Native menus — v2.3.0.

---

## umux Livebar (#177–#184, added 2026-12-14)

> Transcribed from the **2026-10-28 discovery** recorded in the repo CLAUDE.md roadmap and the v2.0.0 implementation plan ([`umux-v2.0.0-plan.md`](./umux-v2.0.0-plan.md), carve decisions 5–8) — **no new scope invented**. The record assigned the range #177–#184 without splitting it into numbered stories; the per-story mapping below is the transcription's reading (aligned with the plan's citations and the shipped implementation) and is flagged as a HITL question. On any conflict the master PRD wins.

### Problem

umux lives in a window the user may be nowhere near. When agents churn across workspaces, the only way to see them all today is the sidebar of a visible main window. A system-bar presence — the umux logo — gives the agents a one-click surface visible no matter which window has focus, without any daemon keeping umux alive.

### User stories

*(same numbers as the master PRD, transcribed verbatim-in-meaning from the CLAUDE.md record)*

- **177.** The umux logo in the system bar — the macOS menu bar, the Windows tray, and the GNOME top bar — so the running agents are one click away at all times. *(A static icon; on macOS a monochrome template icon.)*
- **178.** On GNOME, clicking the AppIndicator icon opens the **native menu** — AppIndicator has no popover API — listing one item per running agent (labels from the shared segment config) plus a persistent **"Open Livebar"** item that opens the panel near the cursor.
- **179.** On macOS, Windows, and KDE, a click on the icon opens the Livebar panel right by the icon/cursor; right-click opens the menu everywhere; KDE behaves like macOS/Windows.
- **180.** The Livebar lives with the app window — no system-bar icon while umux is closed, none left behind after a runtime switch-off, **no Storestation involvement**; the main window's X behavior stays unchanged (no close-to-tray).
- **181.** The panel mirrors the agent-status stream — one row per running agent panel, same latency as the sidebar chips, newest signal first — and closes on an outside click or Esc.
- **182.** Each row is composed from a **9-segment pool** — agent status, workspace, folder, tab, agent type, git branch, worktree, time running (since detection), unread (whole-row underline while needs-input & unviewed, dropping on view) — with the default row **Agent Status | Workspace | Folder**, git metadata read async with cache and never under the PTY lock, branch/worktree hidden without a git repo.
- **183.** Clicking a row jumps straight to that agent — the main window opens first if closed, then group → workspace → tab → panel, clearing that panel's unread marker.
- **184.** A Livebar section in Settings — **on by default** (the PO's recorded exception to the off-by-default rule) — with a drag&drop segment configurator and a live preview row; one configuration drives the panel rows, the tray menu labels, and the preview alike. *(Livebar-only — the Agents View stays untouched.)*

### Implementation decisions (mirroring the carve decisions)

- **Segment pool = 9** (plan decision 5): `agent-status`, `workspace`, `folder`, `tab`, `agent-type`, `git-branch`, `worktree`, `time-running`, `unread` — git branch and worktree count separately (a folder inside a linked worktree would show the worktree name); the default row is **agent-status | workspace | folder**; `unread` renders as the whole-row underline while `needs-attention` & unviewed, dropping on view. *(Risk-registered in the plan: if HITL reads "git branch/worktree" as one segment, the pool becomes 8 — the configurator's data model absorbs either without schema churn.)*
- **Livebar on by default** (`livebar.enabled: true`) — the recorded PO exception to the off-by-default rule; the Agents View placement itself stays off by default (#135).
- **One config drives three surfaces** (plan decision 8): one row model feeds the panel rows, the native menu labels, and the Settings preview; the frontend pushes a rows+config snapshot to Rust for the menu, rebuilt coalesced (the agent stream can churn).
- **GNOME is the constraint platform** (plan risk): no popover API in the AppIndicator — the click opens the native menu; Wayland positioning of the panel near the cursor is best-effort (sizes and presence are the contract, per the Agent Wall precedent).
- **Local panels only; no daemon:** rows mirror the Agents View's local-panels-only rule; the Livebar lives with the app window — not Storestation — so with umux closed there is no tray icon, and the main window's X behavior stays unchanged.
- **Shared unread model:** the same unread set as story #56 feeds the row underline (and the Agents View's).

### Validation (per platform — HITL)

- **GNOME AppIndicator:** the click opens the native menu listing the agents; **"Open Livebar"** opens the panel near the cursor.
- **macOS menu bar / Windows tray / KDE:** the click opens the panel (mac icon monochrome template).
- Row click jumps (the main window opens first if closed); Esc and an outside click each close the panel; the panel never appears in the taskbar.
- Configurator changes reflect in the panel, the menu labels, and the preview (one config, three surfaces); the main window's X behavior unchanged.

### HITL questions surfaced by the transcription (listed, not smoothed over)

1. **`worktree` renders blank in the shipped build.** The backend `git_branches` wire resolves a worktree checkout to its branch label but carries no worktree name, so the `worktree` segment (in the pool per the record) renders empty today — the plan's "a folder inside a linked worktree shows the worktree name" is not yet true. HITL decides: extend the wire to carry the worktree name, or merge branch+worktree into one segment (the pre-registered 8-segment reading). Recorded in `src/livebarSegments.ts`; the segment stays in the pool meanwhile.
2. **The per-story mapping of #177–#184** is the transcription's reading — the discovery recorded facts, not numbered stories. HITL confirms the mapping at release; the content itself is exactly the record's.
3. **GNOME/Wayland panel positioning** is best-effort (the plan's risk note) — sizes and presence are the contract, positions belong to the compositor.

### Out of Scope

- **"Host SSH" segment** — deferred by the PO (2026-10-28; the deferral is recorded in the CLAUDE.md roadmap only and was never part of the PRD's 9-segment pool).
- **Agent Wall note:** the record adds that the Livebar row listing works **also in Agent Wall mode** (v2.8.0) — a forward note for that version's carve; the wall itself is v2.8.0 scope and out of this version.
- **No Storestation involvement** — the Livebar is a window-lives feature: it never runs headless and never outlives the app.
