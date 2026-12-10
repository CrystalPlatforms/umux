# umux privacy inventory — issue #142 (LEGAL.md §1 hard rule 1)

The real data inventory behind `landing/privacy.html`. Written BEFORE the
policy text; every claim in the policy traces to a row here. Audited
2026-12-10 against the source (not assumptions): `src/analytics.ts`,
`src-tauri/tauri.conf.json`, `src/WorkspaceShell.tsx` (quiet startup check),
`landing/index.html` (external requests), `landing/README.md` §4.

Method: every automatic outbound call was found by grepping the frontend,
the Rust backend and the Tauri config for `https://` endpoints; the landing's
external requests were read from its HTML (scripts + images). Nothing else
ships a network call.

## A. The umux app (desktop — Linux / Windows / macOS)

| # | Category | What exactly | Purpose | Lawful basis | Recipients | Retention |
|---|---|---|---|---|---|---|
| A1 | Workspace configuration | workspace/group names, order, tab & panel layout, working directories, SSH targets, chosen shells (`workspaces.json`, `settings.json` under the platform config dir) | restore your setup across restarts | legitimate interest (Art. 6(1)(f)) — the app cannot do its job without its own config | **none** — local disk only, never transmitted | until you delete it (in-app delete, factory reset, or uninstall) |
| A2 | Terminal content (scrollback, session rings, Storestation replay buffer) | everything your shells print, held in memory / on-device | display your terminals; session restore (optional daemon, local) | legitimate interest (Art. 6(1)(f)) — local operation | **none** — the OSC scan that detects AI-CLI completion produces a local desktop notification; no content ever leaves the device | rings live in memory while the session lives; config files until you delete them |
| A3 | Anonymous launch count | one `GET` to `https://api.counterapi.dev/v2/crystals-team-5978/umux/up`, fired once per packaged launch (`src/analytics.ts`, production builds only) | know roughly how many people run umux — one public number | legitimate interest (Art. 6(1)(f)) — no identifiers, no cookies, no storage; minimal further processing | CounterAPI — your request reveals your **IP address** and the time of the launch | kept per CounterAPI's own service practices (their infrastructure); umux stores nothing |
| A4 | Update check | startup quiet probe + manual check against `https://github.com/CrystalPlatforms/umux/releases/latest/download/latest.json` (Tauri updater, `tauri.conf.json`); installer download on your click | tell you a new version exists and deliver it | legitimate interest (Art. 6(1)(f)) — keeping the software current | GitHub, Inc. (Fastly CDN) — your request reveals your **IP address** | GitHub's standard request logs |
| A5 | Crash-recovery aids | `storestation.pids` (owned-shell pids), `.window-state.json` (window size/position) | restore sessions after a crash; reopen the window as you left it | legitimate interest (Art. 6(1)(f)) | **none** — local only | overwritten/deleted automatically |
| A6 | What you do inside umux | SSH connections to your servers; programs you run in panels | your own actions | n/a — user-initiated connections to servers **you** choose | the servers you connect to | umux keeps no record beyond the local rings (A2) |

Explicit negatives (verified, not assumed): **no accounts, no purchase data,
no advertising identifiers, no third-party SDKs, no AI training on user
data, no crash reporters, no output pattern matching** — completion
detection rides the shells' own OSC escape sequences on-device
(CLAUDE.md hard constraint). The only automatic network traffic the app
generates is A3 + A4.

## B. This website (umux.pages.dev — static landing)

| # | Category | What exactly | Purpose | Lawful basis | Recipients | Retention |
|---|---|---|---|---|---|---|
| B1 | Hosting request logs | standard CDN request data (IP, user agent, requested URL) | serve the site at all | legitimate interest (Art. 6(1)(f)) | Cloudflare (hosting/CDN) | per Cloudflare's standard practices |
| B2 | Page-view statistics | GoatCounter (`gc.zgo.at/count.v1.js`, account `crystalstudio`, active 2026-08-27): path, referrer, user agent, screen size — **cookie-free**, no localStorage | know roughly which sections people read | legitimate interest (Art. 6(1)(f)) | GoatCounter (goatcounter.com) — their no-cookie counting design; details in their privacy policy | per the GoatCounter account's retention settings |
| B3 | Badge images | `<img>` badges fetched from `img.shields.io` (release / license / downloads) and GitHub | show live project stats | legitimate interest (Art. 6(1)(f)) | shields.io and GitHub — your browser fetches the images, revealing your **IP address** to them | per their own practices |
| B4 | Negatives | **no cookies, no localStorage/sessionStorage, no forms, no accounts, no advertising, no trackers beyond B2** | — | — | — | — |

## People

- **Controller:** Crystal Platforms (the umux publisher; based in Poland, EU).
- **Contact:** crystalstudio200@gmail.com (PO-provided 2026-12-10).
- **Children:** umux is a developer tool, not directed at children; neither
  the app nor the site profiles anyone, and the site collects nothing that
  would identify a child.
- **International transfers:** GitHub (US), CounterAPI, Cloudflare (global
  network) — each processes under its own terms (DPF/SCCs where offered);
  GoatCounter hosts in the EU. The policy names the providers and links
  their policies instead of overclaiming specifics.

## Where the policy text must match this table

Every section of `landing/privacy.html` maps to rows above; the policy's
"What the app processes" table IS rows A1–A6 in user language, and its
website table IS B1–B3. The negatives sections mirror the "explicit
negatives" lines. If behaviour changes (a new endpoint, a new SDK), this
file and the policy page change in the same commit — LEGAL.md §4's
re-run rule.
