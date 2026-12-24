# umux v2.7.0 — landing page redesign (LP update)
 
**Status:** discovery complete, confirmed by the PO on 2026-12-24.
**Replaces:** the *landing rebuild* part of [`umux-v2.7.0-prd.md`](./umux-v2.7.0-prd.md) (story #149, the refresh half of #150, and #151). The documentation scope (`/docs`, stories #152–#162) stays in v2.7.0 and is built later on top of this new base, **using Creu**.
**Note:** the master PRD [`umux-prd.md`](./umux-prd.md) and `CLAUDE.md` still describe the older v2.7.0 landing decisions (shadcn, Crystal theme, GoatCounter). They need a sync, otherwise the "master wins" rule keeps the old decisions alive.
**Tracking:** this file only. No PRD issue on GitHub (PO rule).
 
## Problem Statement
 
A visitor cannot try umux before installing it. The current page is a long static list of screenshots and text, it does not present Agents View, Livebar or umux Terminal as their own features, and its roadmap still marks v2.0.1 as current while v2.0.4 is out. The goal of the update is to win new users.
 
## Solution
 
A full redesign in one release, built with Vite + React and Creu components in a mono look:
 
- **Main site** (`umux.pages.dev`): a clickable mockup of the app in the hero, a bento grid of features with a Windows 10 style cursor light, fixed headline numbers, a filterable roadmap, and every function the current page already has.
- **Terminal site** (`umux-terminal.pages.dev`): umux Terminal and the CLI together, with its own interactive terminal preview.
 
## User Stories
 
Numbering is local to this PRD so it does not collide with the master PRD.
 
### Look and structure
- **LP-1.** As a visitor, I want a redesigned mono page, so that it matches umux's current brand.
- **LP-2.** As a visitor, I want the page readable and fast on a phone, so that I can judge the product anywhere.
- **LP-3.** As a visitor with reduced motion enabled, I want animations and cursor effects turned off, so that the page stays comfortable.
- **LP-4.** As a search engine or link preview bot, I want the content present in the delivered HTML, so that the page can be indexed and previewed.
 
### Interactive preview (main site)
- **LP-5.** As a visitor, I want a clickable mockup of the app in the hero, so that I can try umux before downloading it.
- **LP-6.** As a visitor, I want to switch workspaces and tabs in the mockup, so that I understand how projects are grouped.
- **LP-7.** As a visitor, I want to open Agents View and jump from an agent to its panel, so that I see how agents are tracked.
- **LP-8.** As a visitor, I want to type a command in a mockup panel and press Enter, so that the preview feels like a terminal. Every command answers with exactly: `This is your terminal output.`
- **LP-9.** As a phone visitor, I want a simplified one-panel mockup, so that it stays usable on a small screen.
 
### Features and numbers
- **LP-10.** As a visitor, I want features laid out in a bento grid, so that I can scan them quickly.
- **LP-11.** As a desktop visitor, I want a light that follows my cursor across the tiles, as in Windows 10, so that the grid feels responsive.
- **LP-12.** As a visitor, I want to see Agents View, Livebar and umux Terminal presented with real screenshots, so that I know what is new.
- **LP-13.** As a visitor, I want headline numbers (lines of code without tests, 3 systems, number of releases), so that I can see the project's size.
 
### Roadmap
- **LP-14.** As a visitor, I want to filter the roadmap by All Releases, Shipped and Upcoming, so that I find what exists and what is planned.
- **LP-15.** As the PO, I want to edit roadmap entries by hand in one place, so that updating it is simple.
 
### Existing functions (all kept)
- **LP-16.** As a visitor, I want download buttons for macOS, Windows and Linux that point at the latest release, so that I get the current build.
- **LP-17.** As a visitor, I want the after-download dialogs and Linux install commands, so that the first run succeeds.
- **LP-18.** As a visitor, I want the CLI install command with a Copy button, so that I can install it without typing.
- **LP-19.** As a visitor, I want the first-run (ActivatePresto) instructions, so that unsigned builds do not stop me.
- **LP-20.** As a visitor, I want the header links, badges, closing call to action and privacy policy, so that nothing I relied on disappears.
 
### Terminal site
- **LP-21.** As a terminal user, I want a separate site for umux Terminal and the CLI, so that I get only what concerns a server or SSH workflow.
- **LP-22.** As a terminal user, I want an interactive preview of the terminal UI where I can switch workspaces and tabs, open the agents list and type commands, so that I can try it before installing.
- **LP-23.** As a terminal user, I want the install and usage commands for `umux --term` and the CLI, so that I can start right away.
- **LP-24.** As a visitor, I want links between the two sites, so that I can move between desktop and terminal.
 
### Privacy, licence and release
- **LP-25.** As a visitor, I want no page statistics script, so that my visit is not counted. GoatCounter is removed.
- **LP-26.** As a visitor, I want the privacy policy (English and Polish) to match what the sites really do, so that it is accurate.
- **LP-27.** As a reader of the code, I want the landing code marked GPL-3.0-or-later and umux marked Apache 2.0, so that the licences are clear.
- **LP-28.** As the PO, I want to preview both sites and accept them before anything is published, so that the storefront never changes without my OK.
 
## Implementation Decisions
 
**Components**
 
1. **Content** — one source for download links, feature texts, roadmap entries (with shipped/upcoming state) and headline numbers. Both sites read from it.
2. **Mockup engine** *(deep, pure)* — state of workspaces, tabs, panels, agents and command history, driven by a small set of actions. The desktop mockup and the terminal mockup are two skins over this one engine.
3. **Downloads** — platform detection, dropdown, dialogs, copy to clipboard.
4. **Bento** — grid plus the cursor light, inactive on touch devices and with reduced motion.
5. **Build** — one project in `/landing`, two sites, both pre-rendered to static HTML at build time.
 
**Confirmed decisions**
 
- Vite + React. Creu components (`@crystalplatforms/creu`) used natively and unmodified.
- Mono look. It is applied through Creu's public colour tokens, not by editing components.
- The app is Apache 2.0, the landing is GPL-3.0-or-later because Creu is GPL. `/landing` carries its own licence file. The PO changes the repository licence himself (in progress).
- Roadmap data and headline numbers are fixed values edited by hand, not fetched live.
- Page language is English.
- The PO supplies new screenshots (Livebar, Agents View, TUI).
- Both sites are Cloudflare Pages projects. The existing `umux` project switches from serving files to building them; `umux-terminal` is new. The PO makes the dashboard changes.
- The switch happens together with the merge, because every push to `main` under `/landing` publishes immediately.
 
**Carried over from the current page:** the content guard tests (including the rule that the page never mentions telemetry), version-less download aliases, Open Graph metadata, 44 px touch targets.
 
## Assumptions
 
Confirm or correct these before `/carve`.
 
- The mockup only switches between prepared workspaces, tabs and panels. Creating, closing and splitting are not included.
- Dark mono is the only theme. No light/dark toggle (the older v2.7.0 plan had one).
- The install-CLI section stays on the main site and also appears on the Terminal site.
- Each site keeps a link to the single privacy policy on the main site.
- `umux-terminal.pages.dev` is available (not checked).
- Creu works with build-time pre-rendering. To be proven in the first phase.
- The PO holds all rights needed to license Creu and the landing code this way.
- Screenshots arrive before release; until then the existing placeholder mechanism is used.
 
## Tradeoffs Considered
 
- **Plain HTML/CSS/JS** — rejected: the PO chose Vite + React for ready components.
- **shadcn + Crystal theme** (v2.7.0 plan) — rejected: replaced by Creu in mono.
- **Client-only SPA** — rejected: search engines and link previews get little content.
- **Real xterm.js with a command set** — rejected: a mockup with one fixed answer is enough.
- **Screen recording with hotspots** — rejected: less interactive than a clickable mockup.
- **Live numbers from the GitHub API** — rejected: the PO wants fixed, large values.
- **Commit count as a headline number** — rejected: replaced by "3 systems".
- **Two separate sites for Terminal and CLI** — rejected: one site covers both.
- **Relicensing Creu to Apache 2.0** — rejected: the landing stays GPL instead.
- **Keeping GoatCounter** — rejected by the PO.
 
## Validation Strategy
 
"Unit" means an automated Vitest test. "PO check" means the PO verifies it on a local preview.
 
| Story | How it is verified |
|---|---|
| LP-1 | PO check: both sites are mono, Creu components look and behave as in Creu |
| LP-2 | PO check on a phone: no horizontal scroll, downloads reachable in two taps |
| LP-3 | Unit: effects disabled when reduced motion is set; PO check with the system setting on |
| LP-4 | Unit on build output: headline, feature texts and meta tags are present in the HTML |
| LP-5 | PO check: mockup is visible in the hero and reacts to clicks |
| LP-6 | Unit (engine): switching workspace and tab changes the visible panels |
| LP-7 | Unit (engine): choosing an agent selects its workspace, tab and panel |
| LP-8 | Unit (engine): any submitted command adds the command and `This is your terminal output.` |
| LP-9 | PO check at 390 px width: one panel, typing works |
| LP-10 | Unit: every feature in Content renders as a tile |
| LP-11 | PO check with a mouse; unit: inactive on touch devices |
| LP-12 | PO check: the three features show the supplied screenshots |
| LP-13 | Unit: the three numbers render from Content; the line count is produced by a command recorded in the landing README and excludes tests |
| LP-14 | Unit: each filter returns the matching entries |
| LP-15 | Unit: adding an entry to Content shows it in the right filter |
| LP-16 | Unit: links use `releases/latest/download/` and contain no version number |
| LP-17 | Unit: each platform opens its dialog with the right command |
| LP-18 | Unit: Copy places the exact command on the clipboard |
| LP-19 | Unit: the section and its three platform commands are present |
| LP-20 | Unit: links resolve to known destinations; badges and privacy link present |
| LP-21 | Build produces two separate outputs; PO check of both URLs after release |
| LP-22 | Unit (same engine tests); PO check of the terminal skin |
| LP-23 | Unit: commands match the ones in the repository README |
| LP-24 | Unit: each site links to the other |
| LP-25 | Unit: no GoatCounter and no other statistics script in the build output |
| LP-26 | Unit: the policy has no GoatCounter mention in either language |
| LP-27 | Unit: `/landing` licence file is GPL-3.0-or-later and the footer names both licences |
| LP-28 | PO gives explicit OK on the preview before the push to `main` |
 
**Done when:** `npm test` passes, the build produces both sites, the PO accepts the local preview, and both Cloudflare Pages projects serve the accepted version.
 
Visual design is checked by hand. No browser screenshot tests.
 
## Out of Scope
 
- `/docs`, search, "Copy for AI" and `llms.txt` (v2.7.0, later, also in Creu).
- Any change to the app, CLI or daemon.
- Changing the repository licence.
- Custom domains.
 
## Further Notes
 
- When v2.7.0 docs are carved, replace shadcn, the Crystal theme and GoatCounter in that PRD with Creu mono and no statistics. The PO's branched sidebar stays part of that scope unless he says otherwise.
- Suggested next step: `/carve`.
 
