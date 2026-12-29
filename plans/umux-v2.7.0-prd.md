# umux v2.7.0 — PRD (landing-page redesign + full product documentation)
 
**Status:** discovery complete, confirmed by the PO on 2026-12-24.
**Scope:** one version, two parts: the landing redesign (stories LP-1 to LP-28) and the documentation at `/docs` (stories #152–#162). The redesign comes first, the docs are built on top of it. This file supersedes the earlier v2.7.0 landing decisions (shadcn, Crystal theme, light/dark toggle, GoatCounter; stories #149–#151).
**Note:** the master PRD [`umux-prd.md`](./umux-prd.md) and `CLAUDE.md` still describe the earlier v2.7.0 decisions. They need a sync, otherwise the "master wins" rule keeps the old decisions alive.
**Tracking:** this file only. No PRD issue on GitHub (PO rule).
 
## Problem Statement
 
A visitor cannot try umux before installing it. The current page is a long static list of screenshots and text, it does not present Agents View, Livebar or umux Terminal as their own features, and its roadmap still marks v2.0.1 as current while v2.0.4 is out. The goal of the update is to win new users.
 
## Solution
 
A full redesign in one release, built with Vite + React and Creu components in a mono look:
 
- **Main site** (`umux.pages.dev`): a clickable mockup of the app in the hero, a bento grid of features with a Windows 10 style cursor light, fixed headline numbers, a filterable roadmap, and every function the current page already has.
- **Terminal site** (`umux-terminal.pages.dev`): umux Terminal and the CLI together, with its own interactive terminal preview.
 
The same release adds a complete, searchable documentation set at `/docs` on the main site with four sections (Desktop, Terminal, CLI, Bugs), also built with Creu in mono.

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
- **LP-27.** As a reader of the code, I want the landing code marked GPL-3.0-or-later and umux marked GPL-3.0-or-later, so that the licences are clear.
- **LP-28.** As the PO, I want to preview both sites and accept them before anything is published, so that the storefront never changes without my OK.
 
### Documentation (`/docs`)

Numbers come from the master PRD.

- **152.** As a docs reader, I want a `/docs` overview with a card per section (Desktop / Terminal / CLI / Bugs), so I can orient before diving in.
- **153.** As a docs reader, I want stable per-doc URLs (`/docs/<section>/<doc>`), so I can bookmark and share exact topics.
- **154.** As a docs reader, I want the branched-tree sidebar (animated branches, active marker) listing sections and their documents, so I always know where I am and can jump in one click.
- **155.** As a docs reader, I want breadcrumbs and prev/next links on every doc page, so I can traverse the docs linearly without returning to the overview.
- **156.** As a docs reader on a phone, I want the sidebar replaced by a top dropdown (sections → documents), so the docs stay usable on narrow screens.
- **157.** As a docs reader, I want search via a magnifier icon that opens a command-palette-style modal with results listed under the input, so I find topics without browsing.
- **158.** As a docs reader, I want complete coverage — every Desktop/Terminal/CLI feature documented in English with its exact UI location and no screenshots — so I never wonder where a thing lives or what it does.
- **159.** As a docs reader hitting a problem, I want a Bugs section with known issues, workarounds, an FAQ, and a link to GitHub Issues, so I can self-solve or report cleanly.
- **160.** As an AI-assisted user, I want a "Copy for AI" control on every doc page that copies the document's markdown and offers the `.md` download, so I can hand exact instructions to my LLM.
- **161.** As an agent/LLM user, I want the raw `.md` files served as static assets plus a generated `llms.txt` index at the site root, so machines can consume the docs directly.
- **162.** As the PO, I want the docs always to describe the latest released version and to be refreshed as part of every release flow, so readers never see stale instructions.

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
- The app is GPL-3.0-or-later, the landing is GPL-3.0-or-later because Creu is GPL. `/landing` carries its own licence file. The PO changes the repository licence himself (in progress).
- Roadmap data and headline numbers are fixed values edited by hand, not fetched live.
- Page language is English.
- The PO supplies new screenshots (Livebar, Agents View, TUI).
- Both sites are Cloudflare Pages projects. The existing `umux` project switches from serving files to building them; `umux-terminal` is new. The PO makes the dashboard changes.
- The switch happens together with the merge, because every push to `main` under `/landing` publishes immediately.
 
**Carried over from the current page:** the content guard tests (including the rule that the page never mentions telemetry), version-less download aliases, Open Graph metadata, 44 px touch targets.
 
**Documentation**

- UI is built with Creu in mono; icons are Tabler.
- **Rendering (PO, Q24 = SSG):** every route pre-renders to real HTML at build; React hydrates afterwards. Reason: Pagefind indexes static HTML, and docs stay readable and SEO-able without JavaScript.
- **Docs single source (PO, Q21/Q14):** one markdown file per document inside the landing app. The same file is (a) rendered into the page at build and (b) served verbatim as a static asset (the download URL). Document metadata (title, section, order, description) lives in a separate manifest — **not frontmatter** — so a copied file is clean prose for LLMs.
- **Deep modules:** *DocsSource* — manifest + loader behind a narrow interface (ordered sections → documents with slug, title, raw markdown), validating integrity (unique slugs, non-empty files); *MarkdownRenderer* — markdown → renderable content with heading anchors and GFM (tables, fenced code). Both testable without a browser.
- **Copy for AI (PO, Q7/Q14):** per-doc control with two actions — copy the markdown to the clipboard and download the `.md` (the same served asset). One document = one `.md`.
- **Search (PO, Q12/Q26):** **Pagefind** builds its index from the pre-rendered HTML at each build; UI = a magnifier icon in the docs header opening a command-palette-style modal, results under the input; styled with Creu in mono, no third-party branding.
- **Docs IA (PO, Q6/Q19/Q18/Q23/Q25):** `/docs` overview with section cards; per-doc routes; the branched-tree sidebar ported 1:1 from the PO's component (Hugeicons swapped for Tabler, monochrome); breadcrumbs + prev/next derived from manifest order; mobile = top dropdown replacing the sidebar.
- **Docs content rules (PO, Q3/Q4/Q8/Q16/Q18):** English; complete coverage ("WSZYSTKO"); no screenshots — every feature documented with its exact UI location instead; Bugs = known issues + workarounds + FAQ + GitHub Issues link; docs describe the real product as of v2.7; always the **latest released version**.
- **`llms.txt` (PO, Q27):** generated at build from the docs manifest (title + URL per document) at the site root.
- **Maintenance (PO, Q10):** the docs refresh becomes part of the release flow; the **release-product skill gains the docs-update step when v2.7 enters carve/dispatch** (recorded in the project CLAUDE.md, 2026-10-27).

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
- At v2.7 build time, umux Terminal (v1.9.0) and the live CLI (v1.8.0) are shipped and stable enough that documenting them as real behavior is honest.
- The master + per-version PRDs and the running app fully describe the product — no external research is needed to reach "complete coverage".
- Pagefind's build-time static index stays adequate at this docs scale (a few dozen documents).
- Tabler icons, the markdown toolchain, and Pagefind stay free/open-source (zero-cost policy).
- Docs describing the *latest release* satisfies readers — nobody needs historical docs.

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
- **Algolia DocSearch** — rejected: the free tier requires visible Algolia branding; the PO wants none. Pagefind adds no service and no logo.
- **MDX for docs** — rejected: JSX inside the files would pollute the markdown handed to LLMs.
- **Frontmatter metadata inside doc files** — rejected: metadata would travel into the copied `.md`; a separate manifest keeps pasted docs clean.
- **Hugeicons (as in the original sidebar component)** — rejected: the PO chose Tabler icons (Q5).
- **Screenshots in docs** — rejected (PO, Q16): text with exact UI locations; images rot faster than words.
- **Docs version switcher** — rejected (PO, Q22): one live version, always the latest release.
- **Separate docs subdomain / second app** — rejected: one landing app keeps the deploy and review flow simple.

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
| LP-27 | Unit: `/landing` licence file is GPL-3.0-or-later and the footer names GPL-3.0-or-later |
| LP-28 | PO gives explicit OK on the preview before the push to `main` |
 
### Documentation

- **DocsSource / manifest integrity (automated):** a test asserts every manifest entry resolves to a non-empty markdown file, slugs are unique, section order matches the sidebar, all four sections exist, and every manifest route resolves in the built output. A render smoke test per document asserts heading anchors are generated and no raw markdown leaks into the HTML; the Bugs documents contain the FAQ and the GitHub Issues link.
- **Copy for AI (automated):** for every document, the copied string equals the raw file byte-for-byte; the download URL on the built site returns identical bytes; `llms.txt` lists every document with a URL that resolves in the built output.
- **Coverage "WSZYSTKO" (#158, HITL):** Adam reads the docs against the running app, section by section, and confirms every feature has an entry with the correct UI location; the per-version PRDs serve as the completeness checklist.
- **Search (#157, HITL):** the magnifier opens the palette; queries like "sleep", "notification", "import" land on the right documents.
- **Navigation (#152–#156, HITL + preview):** the overview cards, per-doc URLs, breadcrumbs, and prev/next follow the manifest order; at phone width the dropdown replaces the sidebar.
- **Maintenance (#162, process):** at the first release after v2.7, the docs diff shows the release's changes reflected — the release flow includes the docs refresh.

**Done when:** `npm test` passes, the build produces both sites, the PO accepts the local preview, and both Cloudflare Pages projects serve the accepted version.
 
Visual design is checked by hand. No browser screenshot tests.
 
## Out of Scope
 
- Docs version switcher; screenshots or video inside the docs; comments or accounts.
- Any change to the app, CLI or daemon.
- Changing the repository licence.
- Custom domains.
 
## Further Notes

- The sidebar is ported from `crs-assets/sidedocs.tsx`; its behaviour stays 1:1.
- At carve/dispatch time, update the release-product skill so every release also refreshes the docs.
- Until v2.7.0, the current landing keeps receiving normal updates.
- Suggested next step: `/carve`.
