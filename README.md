<p align="center">
  <img src="landing/assets/umux-logo-hero.png" alt="umux — terminal workspace manager" width="620">
</p>

A terminal workspace manager for **Linux, Windows, and macOS** — a lightweight, project-oriented alternative to terminal multiplexers like tmux, built as a single native desktop app. Group your terminals into named **workspaces** (one per project), split each into **multiple resizable panels**, connect to remote machines over **SSH**, and get a **desktop notification** when a long-running task finishes.

umux watches the terminal byte stream for the completion signals emitted by AI CLI tools (Claude Code, Aider, etc.) — the standard `OSC 9;9` / `OSC 99` / `OSC 777` escape sequences — and fires a native desktop notification when such a task completes, so you can step away while code is being generated.

> **Platform:** Linux (Ubuntu/Wayland), Windows 10+, and macOS 11+. Releases carry installers for all three platforms: Linux (`.deb` / `.AppImage` / `.rpm`), a universal macOS `.dmg`, and a Windows NSIS `.exe`.
>
> **Stack:** [Tauri v2](https://tauri.app) (Rust backend) + React + TypeScript (frontend), rendering its own embedded terminal via [xterm.js](https://xtermjs.org).

---

## Features

- **Workspaces** — create, rename, delete, close, pin (pinned workspaces stay on top), and reorder named workspace collections. Each workspace typically maps to one project, and your setup **persists across restarts** (stored under the per-OS config directory — see [Configuration](#configuration)).
- **Tabs & panels** — every workspace keeps its terminals in **tabs** (separate terminal windows within the project; `Ctrl+Shift+T` adds one, double-click renames, right-click pins), and any tab's area splits into **as many resizable panels as you need** (drag the dividers). A sensible minimum size is enforced so no panel can collapse to nothing. Expand any panel to fill its tab with **pane zoom** — `Ctrl+Shift+Z` or the zoom button in the panel's corner; the same action restores the exact previous layout, and the covered panels keep running underneath.
- **Embedded terminal** — a real terminal surface (colors, cursor movement, alternate screen) so tools like `vim`, `htop`, and `fzf` render correctly. Each panel opens an interactive shell (your `$SHELL` by default; PowerShell on Windows).
- **SSH panels** — open a panel connected to a remote machine over SSH, using your local agent and keys. Remote panels look and behave exactly like local ones. (Linux/macOS; Windows support is planned for v2.0.)
- **Completion notifications** — when an AI CLI tool signals that a long-running task is done, umux fires a desktop notification. On **Windows** it appears as umux's own clickable banner in the bottom-right corner: it never steals focus while you work, and clicking it brings umux to the front and switches to the exact workspace and tab the notification came from. On **macOS and Linux** umux uses the native notification center. Notifications can be toggled on/off app-wide.
- **Agent status** — each panel shows a live status indicator: **working** while an AI CLI (Claude Code, Codex, Gemini CLI, Aider…) streams or thinks, **needs-attention** the moment it waits for you (opened, finished a task, or asking a question), and idle once you exit it. Detected from OSC completion signals plus the panel's foreground process name — never from terminal content.
- **Unread markers & jump-to-unread (v2.0.0)** — a panel that finished or waits for you while you are elsewhere carries a **ring** around it plus badges on its tab and workspace row until you actually view that panel (focusing the window alone never clears them); `Ctrl+Shift+U` jumps to the most recently signaled unread panel — press again to cycle. See [Agents View, unread markers & the sidebar switcher](#agents-view-unread-markers--the-sidebar-switcher-v200).
- **Agents View & sidebar switcher (v2.0.0)** — see every running AI CLI agent in one list (a docked split or a separate tab, your choice), and split the sidebar into renameable **[Local][Agents][SSH]** views. See [Agents View, unread markers & the sidebar switcher](#agents-view-unread-markers--the-sidebar-switcher-v200).
- **umux Livebar (v2.0.0)** — the umux logo in your system bar: one click lists every running agent, a row click jumps straight to it, and a drag&drop configurator shapes the rows. On by default; see [umux Livebar](#umux-livebar-v200).
- **Settings & toggles** — turn optional features (agent status, notifications) on or off; your choices persist across restarts.
- **Session restore** — reopening umux brings back your workspaces, panels, layout, working directories, and shells.
- **In-app updates** — umux checks quietly on startup and via **Settings → App updates → Check for updates**. When a new release is found, one click downloads, applies, and relaunches. Updates come from GitHub Releases only and are signature-verified — a tampered or unsigned bundle is rejected.
- **Keyboard-first** — switch workspaces, split/close panels, and more without leaving the keyboard.
- **Command palette & shortcut rebinding (v2.2.0)** — `Ctrl+Shift+P` opens a searchable palette that lists and runs every app action; rebind any shortcut in **Settings → Shortcuts** (terminal-safe chord families, conflicts blocked with a warning, per-action reset) or from the CLI. See [Command palette & keyboard shortcuts](#command-palette--keyboard-shortcuts-v220).
- **Menus (v2.3.0)** — every app action in one place: a native **menu bar** on macOS (File / Edit / View / Help) and a **☰ menu** beside the sidebar header on Windows/Linux, with shortcut lines that follow your rebinding. See [Menus](#menus-v230).
- **Pinned tabs (v2.3.0)** — pin a tab and it leads the tab bar, unclosable until you unpin it: the pin replaces the close button, batch close spares it, and the pinned-first order survives drags and restarts. See [Pinned tabs](#pinned-tabs-v230).
- **umux Terminal (v1.9.0)** — the same workspaces, tabs, and unlimited panes as a **full-screen terminal UI**: `umux --term` runs umux inside any terminal, over SSH, or headless, with full mouse support (buttons, context menus, drag-resize), the same agent statuses, and Core attach. See [umux Terminal](#umux-terminal-v190).

---

## Installation

umux runs on **Linux (Ubuntu/Wayland)** and **macOS** (11+, universal binary); **Windows** (`.exe` installer) arrives with the v1.0.0 release. There are two ways to install it:

- **Option A — Download a prebuilt package** (recommended for most users). Grab a ready `.deb` or `.AppImage` from GitHub Releases — no compiler or toolchain needed.
- **Option B — Build from source**. Clone the repo and compile it yourself. Useful if you want the latest unreleased code or want to contribute.

### Option A — Download a prebuilt package (recommended)

Prebuilt packages are published on the GitHub **Releases** page:

👉 **<https://github.com/CrystalPlatforms/umux/releases>**

Each release provides two Linux package formats. Pick one:

#### A.1 — Install via `.deb` (integrates with the system)

The `.deb` is the native Ubuntu package. It installs umux into your application menu, adds the `umux` command, and registers the desktop icon.

1. Download the `umux_<version>_amd64.deb` file from the release.
2. Install it (and its dependency, WebKit):

   ```bash
   sudo apt update
   sudo apt install -y ./umux_*_amd64.deb
   ```

   > Installing via `apt` (instead of `dpkg`) lets the system pull in the required `libwebkit2gtk-4.1` dependency automatically. If you used `dpkg -i` and hit dependency errors, run `sudo apt --fix-broken install`.

3. Launch **umux** from your application menu, or run `umux` in a terminal.

To **update** later, just download the new `.deb` and repeat step 2.

To **uninstall**:

```bash
sudo apt remove umux
```

#### A.2 — Run via `.AppImage` (portable, no install)

The `.AppImage` is a single portable file — no installation, no root permissions. It runs on most modern Linux distributions.

1. Download the `umux_<version>_amd64.AppImage` file from the release.
2. Make it executable:

   ```bash
   chmod +x umux_*_amd64.AppImage
   ```

3. Run it:

   ```bash
   ./umux_*_amd64.AppImage
   ```

   > **First run:** if nothing happens or you see a dialog about "AppImage" support, install AppImageLauncher or run it from a terminal to see the error. On Ubuntu you may also need `libwebkit2gtk-4.1-0` installed (`sudo apt install libwebkit2gtk-4.1-0`).

To **update**, just download the new `.AppImage` and replace the old file. To **uninstall**, simply delete the file.

#### A.3 — Windows & macOS

Each release ships a universal macOS image (`umux_<version>_universal.dmg`, Apple Silicon + Intel in one file) and a Windows installer (`umux_<version>_x64-setup.exe`). Download, run the installer / drag to Applications, done.

> **Unsigned builds — ActivatePresto:** umux is free open source and uses no paid signing certificates, so your system blocks the first launch once. Skip the click-through — run one command and umux starts:
>
> - **macOS** (after dragging umux to Applications):
>
>   ```sh
>   xattr -cr /Applications/umux.app && open /Applications/umux.app
>   ```
>
> - **Windows** (in PowerShell, not the old cmd):
>
>   ```powershell
>   Unblock-File "$env:USERPROFILE\Downloads\umux_x64-setup.exe"; Start-Process "$env:USERPROFILE\Downloads\umux_x64-setup.exe"
>   ```
>
> The manual way still works too: macOS right-click the app → **Open** (or System Settings → Privacy & Security → **Open Anyway**); Windows SmartScreen → **More info → Run anyway**. This only happens once.

---

### Option B — Build from source

This is a one-time setup — follow the steps in order. Every command below is run in a terminal. If a step fails, read the error message; the most common problems (missing `pkg-config`, wrong WebKit version) are flagged in the notes.

#### Step 1 — System libraries

The Tauri v2 backend compiles against native WebKit/GTK libraries, so first install the build dependencies. Update the package index, then install everything in one go:

```bash
sudo apt update
sudo apt install -y \
  pkg-config \
  libwebkit2gtk-4.1-dev \
  build-essential \
  libssl-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  libxdo-dev \
  libnotify-bin
```

What each one is for:

- **`pkg-config`** — lets Rust locate the native libraries below. This is the single most common missing piece on a fresh clone; without it the build fails with `The pkg-config command could not be found`.
- **`libwebkit2gtk-4.1-dev`** — the web engine Tauri renders into. ⚠️ Tauri v2 needs **`4.1`**, *not* `4.0` (that was Tauri v1). Installing the wrong one produces cryptic linker errors.
- **`build-essential`** — C/C++ compiler (`gcc`, `g++`, `make`) needed to compile native crates.
- **`libssl-dev`** — OpenSSL headers for TLS support.
- **`libayatana-appindicator3-dev`** — system-tray support.
- **`librsvg2-dev`** — SVG rendering (app icons).
- **`libxdo-dev`** — input simulation for keyboard shortcuts.
- **`libnotify-bin`** — provides `notify-send`, used for desktop completion notifications. (Usually preinstalled, but listed for completeness.)

#### Step 2 — Rust toolchain

umux needs a stable Rust toolchain (1.77.2 or newer). Check whether you already have it:

```bash
rustc --version
```

If that prints a version ≥ 1.77.2, skip to Step 3. If it says `command not found`, install Rust via [rustup](https://rustup.rs) (the official installer):

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

Follow the prompts (the defaults are fine), then load Rust into your current shell:

```bash
source "$HOME/.cargo/env"
```

Verify it works:

```bash
rustc --version     # should now print a version number
cargo --version     # Rust's build tool
```

#### Step 3 — Node.js

The frontend needs [Node.js](https://nodejs.org/) 18 or newer. Ubuntu's default `node` is often older, so check first:

```bash
node --version
npm --version
```

If Node is missing or older than 18, install it via [NodeSource](https://github.com/nodesource/distributions) (recommended over the Ubuntu package, which tends to be outdated):

```bash
curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -
sudo apt install -y nodejs
```

Re-run `node --version` to confirm you're on 18+.

#### Step 4 — Get the source

Clone the repository (or `fork` it first if you plan to contribute):

```bash
git clone https://github.com/CrystalPlatforms/umux.git
cd umux
```

#### Step 5 — Install JavaScript dependencies

Pull in the frontend libraries once:

```bash
npm install
```

This creates `node_modules/`. You only need to re-run it after updating dependencies (`package.json` changes).

#### Step 6 — Build and run

To launch the desktop window with hot-reloading (this compiles the Rust backend and starts the Vite dev server together — the first build can take several minutes):

```bash
npm run tauri dev
```

The umux window should appear. You're set up.

For a **production / release build** (an installable Ubuntu package):

```bash
npm run tauri build
```

Artifacts land in `src-tauri/target/release/bundle/`. **Note:** because releases now carry signed update bundles, a local `tauri build` requires the signing key — export `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` first (one-time setup: [Updates → Maintainers](#maintainers-signing-keys-and-secrets)). `tauri dev` needs no key. Install the `.deb` with:

```bash
sudo apt install ./src-tauri/target/release/bundle/deb/*.deb
```

Then launch umux from your application menu, or run `umux` in a terminal.

#### Troubleshooting (build from source)

- **`The pkg-config command could not be found`** — you skipped Step 1. Run the `apt install` line again.
- **Linker errors mentioning `webkit2gtk`** — you installed the `4.0` version instead of `4.1`. Remove it and install `libwebkit2gtk-4.1-dev` (Step 1).
- **`error: failed to run custom build command for ... openssl`** — install `libssl-dev` and `pkg-config` (Step 1).
- **`npm: command not found`** — Node.js isn't installed or your shell didn't pick it up. Re-run Step 3 and open a new terminal.
- **Blank/white window on startup** — make sure you're on a Wayland session (log out, click the gear on the login screen, choose "Ubuntu on Wayland"). X11 sessions are not tested.

---

## Build & run (quick reference)

Already set up? These are the everyday commands:

```bash
npm install             # one-time, after cloning or pulling dependency updates

npm run tauri dev       # development: desktop window with hot-reload
npm run dev             # frontend only (Vite dev server, http://localhost:5173)

cd src-tauri
cargo check             # fast Rust type-check (no binary produced)
cargo test              # backend unit tests
```

### Tests

The frontend test suite uses Vitest + Testing Library:

```bash
npm test             # single run
npm run test:watch   # watch mode
```

---

## How it works

umux is a two-process Tauri app. The **Rust backend** (`src-tauri/src/`) owns everything OS- and I/O-bound:

- **`pty_service`** — pseudoterminal lifecycle (`open`/`write`/`resize`/`close`) and a per-handle output stream.
- **`osc_parser`** — a stateful byte-stream parser that recognizes completion sequences (across chunk boundaries) and passes all other bytes through untouched. Normal terminal output is **byte-identical** whether or not the parser is active.
- **`ssh_manager`** — PTY-backed shells over SSH, reusing the same output-stream abstraction so local and remote panels are indistinguishable to the frontend.
- **`notification_service`** — turns parsed OSC events into desktop notifications (debounced, mute-aware).
- **`workspace_store`** — reads/writes workspace definitions to the per-OS config directory; a corrupted config falls back to defaults rather than crashing.
- **`livebar`** — the system-bar side of the umux Livebar (v2.0.0): the tray/menu-bar icon (GNOME AppIndicator included), the native menu mirrored from the frontend's agent snapshot, and the frameless Livebar panel window.

The **React + TypeScript frontend** (`src/`) renders the terminal and workspace UI and talks to the backend through Tauri commands and event channels.

---

## Configuration

Workspace definitions (names, order, panel layout, working directories, SSH targets) are persisted to:

```
Linux:   $XDG_CONFIG_HOME/umux/workspaces.json
         ~/.config/umux/workspaces.json   (default, when XDG_CONFIG_HOME is unset)
Windows: %APPDATA%\umux\workspaces.json   (from v1.0.0)
macOS:   ~/Library/Application Support/umux/workspaces.json
```

On macOS the config directory is `~/Library/Application Support/umux`; on first launch after the change, umux automatically moves `workspaces.json` and `settings.json` from the old `~/.config/umux` location, so nothing is lost.

If the file is missing, umux starts fresh. If it is corrupt, umux falls back to default workspaces and shows a warning rather than failing to launch.

### Enabling completion signals from Claude Code

umux detects finished AI-CLI tasks purely through OSC escape sequences in the terminal stream (OSC 9 / 99 / 777). Claude Code emits those notification sequences **automatically only in Ghostty, Kitty, and iTerm2** — in any other terminal (umux panels included) it stays silent by default, so you get neither the desktop notification nor the *needs-attention* status dot.

To turn the signals on, set Claude Code's notification channel to `iterm2` (it emits the iTerm2-style OSC 9 sequence, which umux parses directly):

```json
// ~/.claude/settings.json
{ "preferredNotifChannel": "iterm2" }
```

This is machine-local and reversible (`"auto"` restores the default). Other AI CLIs that print OSC 99 / 777 notifications work with no configuration.

### Privacy & analytics

The full privacy policy (what stays on your device, what the launch counter and update checks touch, your rights) lives at **[umux.pages.dev/privacy.html](https://umux.pages.dev/privacy.html)** — available in English and Polish on one page.

umux counts a **single anonymous event** — one counter increment at startup — on [CounterAPI](https://counterapi.dev) (public counter `crystals-team-5978/umux`), so development is guided by how often the app is actually launched. **Nothing else is ever sent**: no terminal content, commands, workspace names, file paths, or any other user data — the request carries no payload and no identifiers, and needs no API key because the counter is public (umux ships no secrets). Dev builds (`tauri dev`), unit tests and plain browser tabs never count — only a packaged launch inside the Tauri shell does. The counter runs by design on every packaged launch and is not a setting (deliberate product decision, 2026-09-12: the old `analyticsEnabled` kill switch was removed from the settings schema — a stale key in an old `settings.json` is simply ignored).

---

## umux Storestation (v1.7.0)

**umux Storestation** is an **optional background daemon** — **off by default** — that owns umux's terminal sessions. With it on, closing every umux window no longer kills your work: agents and long jobs keep running headlessly, and `umux attach` brings the view back. With it off, the desktop app behaves exactly like it always has.

- **Enable it** in **Settings → Storestation**: a daemon on/off switch, an **autostart at login** switch, and a live status line — styled like the import wizard.
- **`umux attach`** launches (or focuses) the umux app bound to Storestation's living sessions. Storestation must be running — offline `attach` tells you so and exits.
- **Clean lifecycle** by design: stopping Storestation terminates its shells cleanly (no orphan processes), a hard-killed daemon's leftovers are detected and cleaned on the next start, and a second daemon instance refuses to start (exit code `4`).
- **Ships inside every installer** (`.deb` / `.AppImage` / `.rpm` / NSIS `.exe` / `.dmg`) beside the `umux` CLI — enabling Storestation never means installing something extra. A normal app update replaces the daemon binary too; its version stays locked to the app's.

### Storestation from the CLI

The `umux` CLI drives Storestation headlessly — these commands talk to the daemon's local socket (see the [protocol spec](plans/umux-storestation-cli-protocol.md)):

```bash
umux status                       # daemon health — offline is a state, not an error (exit 0)
umux status --json                # machine-readable: running, version, pid, uptime, sessions, attachedClients
umux sessions list                # the live sessions Storestation owns (offline → empty list)
umux sessions list --json --limit 50
umux agent-context                # machine-readable description of this CLI (schema 1)
umux attach                       # relaunch/focus the app on Storestation's sessions
umux attach --dry-run             # print the resolved app path, launch nothing

umux-storestation run             # serve the socket in the foreground (what autostart launches)
umux-storestation stop            # graceful shutdown — idempotent (offline exits 0)
```

Where the daemon binary lives mirrors the CLI exactly: `/usr/bin` on `.deb` systems, the NSIS install directory (already on your user PATH) on Windows, and beside the app inside `umux.app/Contents/MacOS/` on macOS — one PATH line covers both (see [`umux` on your PATH](#umux-on-your-path); the plain-CLI `install.sh` installs the daemon alongside too). Exit codes follow the shared catalog (`0` ok/offline, `2` usage, `3` unreachable, `4` already running, `5` internal).

> **Trying it out:** point `UMUX_CONFIG_DIR` at a scratch directory to isolate the test daemon's store, socket and PID files from your daily umux — see the [Storestation protocol spec](plans/umux-storestation-cli-protocol.md) for the full walkthrough.

Zero-cost policy unchanged: builds stay unsigned, so the SmartScreen / Gatekeeper first-run notes in [Option A](#option-a--download-a-prebuilt-package-recommended) apply to the daemon binary exactly as to everything else.

---

## CLI (`umux`)

umux ships a small command-line tool for scripting and offline work. It reads and writes the **same store files as the app** through the same library, so a CLI write and an app write can never disagree about the format.

### `umux` on your PATH

The CLI ships **inside the same installers as the app** — how you get it on your PATH depends on how you installed umux:

| Install method | `umux` availability |
| --- | --- |
| **Windows** (NSIS `.exe`) | **Automatic.** The installer adds the install directory to your user PATH — open a **new** terminal and `umux --version` works. (Terminals that were already open keep their old PATH.) Uninstalling removes the PATH entry. |
| **Linux** (`.deb`) | **Automatic.** The package installs `/usr/bin/umux` — works in any fresh shell. |
| **macOS** (`.dmg`) | One line. The CLI lives beside the app binary inside the bundle; add it to your PATH once: |
| **Linux** (`.AppImage`) | Not persistent by design — an AppImage cannot modify your PATH. See the workaround below. |

macOS PATH setup (then open a new terminal):

```bash
echo 'export PATH="/Applications/umux.app/Contents/MacOS:$PATH"' >> ~/.zshrc
```

AppImage workaround (extract once, link the binary somewhere already on your PATH):

```bash
./umux_*_amd64.AppImage --appimage-extract          # → squashfs-root/
mkdir -p ~/.local/bin
ln -sf "$PWD/squashfs-root/usr/bin/umux" ~/.local/bin/umux
# make sure ~/.local/bin is on your PATH (add to ~/.bashrc if needed):
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
```

Build it from source instead (it is part of the Cargo workspace). Or install it **without the app** straight from the latest release (macOS, Linux x86_64 — review with `-- --dry-run` appended):

```bash
curl -fsSL https://raw.githubusercontent.com/CrystalPlatforms/umux/main/install.sh | sh
```

Note for contributors: `src-tauri/binaries/` (the sidecar copies used by the installers — the `umux` CLI and the `umux-storestation` daemon) is a gitignored build artifact — if `tauri dev` ever complains about them, generate them once with `node scripts/bundle-cli.mjs`:

```bash
cd src-tauri
cargo build --release --package umux --package umux-storestation
# → src-tauri/target/release/umux + umux-storestation
```

The umux Terminal itself needs **no separate build**: it lives in the `umux-tui` crate under `src-tauri/tui/`, a member of the same Cargo workspace, and compiles into the same `umux` binary (`umux --term` runs it in-process). `cargo test --workspace` covers its pure modules too.

Every command that touches a store needs a target: `--desk` (the desktop app's store) or `--term` (the terminal-UI store, whose TUI is [umux Terminal](#umux-terminal-v190)).

```bash
umux list --desk                    # saved workspaces as JSON
umux new myproject --desk           # create an empty workspace
umux rename old new --desk          # rename a workspace
umux rm myproject --desk            # delete a workspace
umux split myproject --desk         # split its layout side-by-side (add --vertical for top/bottom)
umux config get --desk              # all settings as JSON
umux config set notifications-enabled true --desk

umux export --desk -o backup.json   # export the store (see Exchange format below)
umux export --desk                  # …or print the document to stdout

umux import cmux                    # import from the cmux app's saved files
umux import cmux --dry-run          #   …preview the plan, write nothing
umux import herdr                   # import from the herdr app's saved session
umux import herdr --dry-run         #   …preview the plan, write nothing
umux import umux backup.json --desk # restore an export (REPLACES the store)

umux notify "build finished"        # desktop notification, no app needed
```

`umux notify` uses the same notification mechanism as the app (`notify-send` on Linux, Notification Center via `osascript` on macOS, a Windows toast). If the platform's notification system is unavailable, it prints a clear error and exits non-zero. Point `UMUX_CONFIG_DIR` at a directory to move the whole store root (handy for testing).

> **macOS note (CLI only):** a banner from `umux notify` is attributed to **Script Editor** — macOS attributes every AppleScript-sent notification to its runtime, and a bare CLI process cannot use the native Notification Center (the system refuses unbundled processes). Title and text are correct; on Linux the sender shows as **umux**. **The umux app itself shows proper umux attribution on macOS** (native Notification Center from the bundled app, with an automatic `osascript` fallback during `tauri dev`). Shipping a tiny helper `.app` for the CLI (the terminal-notifier approach) was evaluated and deliberately deferred — it adds a second bundle to every install path plus a permission prompt for a cosmetic gain.

### Exchange format

`umux export` writes a **neutral, self-describing JSON document** — the format `umux import umux` restores and Desktop↔Terminal transfer (v1.9.0) reads back. Settings are deliberately not part of it: they are per-app configuration, not state you move between surfaces.

```json
{
  "format": "umux-exchange",
  "version": 1,
  "kind": "workspaces",
  "data": { "workspaces": [ ... ], "groups": [ ... ], "order": [ ... ] }
}
```

| Field      | Meaning                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------- |
| `format`   | Always `"umux-exchange"` — anything else is not an umux exchange document.                                            |
| `version`  | Format version, currently `1`. **Readers must refuse unknown versions with a clear message** — never guess.            |
| `kind`     | What `data` holds: `"workspaces"` (the store's workspace state: workspaces, groups, order).                            |
| `data`     | The store's own serialized shape — the exact JSON `workspaces.json` uses — so export → import round-trips unchanged.   |

`umux import umux <file> [--desk|--term]` **replaces** the chosen store with the document's state — export → import into a fresh store reproduces the original state exactly (id for id). Use `--dry-run` to preview. Malformed documents and unknown versions are refused with a clear error and the store is left untouched.

`umux import cmux` reads the cmux app's saved files (its `cmux.json` config and live session store) and imports them into the chosen store: workspaces, sidebar order, groups with membership, working directories, and one named tab per cmux surface. Nothing is ever overwritten — a name that already exists gets a ` from cmux` suffix (numbered further when taken: `X from cmux`, `X from cmux 2`, …). The cmux files are read strictly read-only. `--dry-run` prints the plan (the collision-resolved tree) and writes nothing. Not available on Windows. The same import powers the in-app wizard (Settings → Import from cmux); a shared-fixture test suite keeps the two implementations at parity.

`umux import herdr` (v2.1.0) imports the herdr app's saved session state into the chosen store: one umux workspace per herdr workspace, in source order, **one named tab per herdr pane**, with each pane's working directory carried onto its panel. Nothing is ever overwritten — a name that already exists gets a ` from herdr` suffix (numbered further when taken: `X from herdr`, `X from herdr 2`, …). Two extras are **opt-in, both off by default** — `--worktrees` (worktree checkouts) and `--agent-sessions` (agent sessions): each matching entry adds one more named **tab** whose recorded path becomes its working directory, imported as layout only — nothing is spawned and no agent session is created. `--dry-run` prints the plan (the collision-resolved tree) and writes nothing; `--session FILE` reads that file instead of the standard store, and `--json` prints the machine-readable result.

The same import powers the in-app wizard — **Settings → Import → from herdr** — where the two extras appear as checkboxes beside the scope picker, both off by default; what you preview is what Apply lands. herdr's live `session.json` store (backups like `session-previous.json` are skipped) is read **strictly read-only** from herdr's data directory (`~/.config/herdr/` on Linux, `~/Library/Application Support/herdr/` on macOS): nothing there is ever written, renamed, or deleted — checksum-tested before and after an import in the test suite — and a missing or unreadable store simply imports nothing. Like the cmux import, herdr import is **not available on Windows** (herdr's file layout has not been observed there); run it on macOS or Linux, or move your workspaces with `umux workspaces import umux <file>`.

> herdr's session format is **unofficial** — it can change without notice. The importer is best-effort, and a fix for a changed format lands after the fact, in a later release.

---

## Live CLI (v1.8.0)

Everything above works **offline** (nothing running). Since v1.8.0 the same `umux` binary also drives the **live app**: when umux is open, layout changes, terminal I/O and the system actions execute in the running app and you see the result immediately — no restart, no double entry.

### The three worlds

Every command answers in exactly one of three worlds, and you never have to guess which:

| World | What it means | What happens |
| --- | --- | --- |
| **App alive** | the umux window is open | the command runs **live** — the UI updates instantly |
| **Daemon only** | umux Storestation is ON but the app is closed | app-domain commands refuse (`appNotRunning`, see `umux attach`); session and Storestation commands keep working |
| **Nothing alive** | no app, no daemon | the offline behavior — saved definitions only (`--desk`/`--term` required, exactly as always) |

A few commands are **live-only** by nature — there is no offline answer to give: `tabs send`, `update check/install`, `open …`, `window …`, `tabs ports/branches` (exit 3 when nothing can serve them). `umux reset` is special: live it resets and relaunches through the app; offline it wipes both store files (`workspaces.json`, `settings.json`) but **only with `--yes`** — without it you get the enumerated refusal.

Single-writer guarantee: while the app or daemon is alive, the CLI never writes the store files behind its back — every mutation rides the socket to the side that owns the live state.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | ok — "offline" answers from `status`/`workspaces list` are a state, not an error |
| `2` | usage (missing flag, bad params, `reset` without `--yes`) |
| `3` | required target unreachable (`attach` offline; live-only commands with nothing alive; `appNotRunning`) |
| `4` | conflict (daemon already running) |
| `5` | internal/unexpected |

Every `--json` failure prints ONE error object: `{"code","message","next":[…],"retryable"}` — `code` from the documented catalog, `next` naming what to do about it.

### Driving umux from scripts and agents

`umux agent-context` prints the whole surface as ONE machine-readable document (every command, alias, limit, plus worked examples) — point your agent at it instead of this README. Three shapes it covers:

Inspect what is running (all of it is safe offline except the two live reads):

```bash
umux status --json                  # who serves the socket ("app" or "daemon") and its version
umux workspaces list --json         # live + saved state (live when the app is open)
umux sessions list --json           # the live panels
umux tabs ports <tabId> --json      # the tab's listening ports — the tooltip's data (app open)
umux tabs branches <tabId> --json   # the tab's git branch labels — the sidebar's data (app open)
```

Drive the layout (live when the app is open; offline it saves the definitions):

```bash
umux workspaces create myproject --json          # → {"created":{"id":…,"tabId":…,"panelId":…}}
umux tabs create --workspace myproject --json    # another tab in it
umux panes split --workspace myproject --vertical --json
umux workspaces color myproject red
umux groups create web --json
```

Steer a terminal and the system (live-only — the app must be open):

```bash
umux tabs send <tabId> "cargo test" --json   # lands in that tab's shell and executes
umux open port <tabId> 5173                  # the browser opens http://localhost:5173
umux open folder /home/me/myproject          # the file manager opens it
umux update check --json                     # the Settings row's result, on your CLI
umux window minimize                         # the header menu's minimize
```

Created ids are echoed in every result document — that is how one command's output becomes the next command's `<tabId>`.

### The socket (security note)

The live CLI talks to the app/daemon over **one local, per-user transport** — a Unix socket with `0600` permissions, or a per-user named pipe on Windows. There is **no auth, no token, and no network listener** — nothing ever binds a TCP port; another machine cannot reach it, and on your machine the socket belongs to your user alone. Its path derives from the config directory, so `UMUX_CONFIG_DIR` isolates store, socket and sessions together (that is how tests stay hermetic).

---

## umux Terminal (v1.9.0)

**umux Terminal** is umux's terminal-native face: a full-screen TUI — sidebar, tabs, **unlimited panes** — rendered in pure Rust (ratatui + crossterm, no webview). It runs inside any terminal, over SSH, or on a headless machine, and it ships inside the same installers as everything else: the TUI compiles into the same `umux` binary, so there is nothing extra to install. Per the release gate, it works with the same feature set on **all three platforms** — Linux, macOS, and Windows (ConPTY, the same path the desktop app already rides).

### Launching it

```bash
umux --term         # launch umux Terminal right here (also spelled --terminal)
umux                # plain `umux` prints the command help
```

If you live in the Terminal, flip the default. Both ways read and write the same `default-launch-mode` setting in the desktop store:

```bash
umux config set default-launch-mode tui --desk    # bare `umux` now launches the Terminal
umux config set default-launch-mode gui --desk    # back to the help screen
```

or flip the **"Plain umux opens the Terminal"** switch in the desktop app's Settings. `umux --term` always launches the Terminal regardless of the setting, and a flag on a subcommand (`umux list --term`) is store targeting, never a launch.

### Separate state

Desktop and Terminal keep **separate saved states** — the `--desk` and `--term` stores from the [CLI](#cli-umux) section. Neither mode surprises the other, and **Settings are not exchanged**: each surface carries its own. Moving workspace state between them is always explicit (see [Moving state between Desktop and Terminal](#moving-state-between-desktop-and-terminal)).

### Chrome: buttons and context menus

The Terminal has no reserved keyboard shortcuts — **every keystroke reaches the focused pane** (emacs-style bindings, `Ctrl+C`, everything). All Terminal actions live on the chrome, the way the desktop app arranges them:

| Where | What |
| ----- | ---- |
| Tab bar | titles switch tabs (each carries the tab's agent-status glyph), the inline **`x`** closes a tab, **`+`** opens a new tab, **`v`** opens the shell picker |
| Shell picker (`v`) | **Auto** (the backend's fallback chain) or any shell found on your `PATH` — a pick spawns **one new tab in that shell** (spawn-time only, nothing persists) |
| Sidebar | the header **`+`** creates a workspace, **`Q`** quits; group headers collapse/expand; clicking a workspace row switches to it; each row carries the workspace's aggregate status |
| Right-click a **pane** | focus, split horizontal / vertical, zoom, close |
| Right-click a **tab** | rename, pin / unpin, new tab, split horizontal / vertical, zoom, color (the eight-color palette), separate (a split tab's panes become their own tabs), close |
| Right-click a **workspace row** | rename, move to group, close workspace — with a confirmation dialog when it holds live panes |
| Right-click a **group header** | collapse / expand, delete the group (its workspaces return to the top level) |
| Right-click the **header/footer** | new workspace, new group, the agent-statuses toggle, quit |

Context menus navigate with the mouse or the **arrow keys + Enter** (`Esc` closes). **`Esc`** also restores the chrome when a zoomed pane fills the screen. New tabs and panels **inherit the focused pane's folder** (the same `OSC 9;9` tracking the desktop uses). Minimum pane sizes are enforced — no pane collapses to nothing — and narrow terminals degrade gracefully (sections shrink instead of crashing).

### Agent status

The sidebar and pane titles carry the same live agent statuses as the desktop app — **working** while an AI CLI streams or thinks, **needs-attention** the moment it waits for you, **idle** after exit. Detection is the same OSC parsing (`OSC 9;9` / `99` / `777`) plus the foreground-process check — never screen-content classification — so statuses match across both surfaces for the same sessions.

### Core attach: where sessions live

The footer's first token shows which driver answered at startup:

- **`local`** (default) — the session engine runs in-process. **Closing the terminal ends its sessions.**
- **`daemon`** — with umux Core ([Storestation](#umux-storestation-v170)) enabled, the Terminal attaches to the **same living sessions** as the desktop app: closing the Terminal only **detaches**, agents and long jobs keep running headlessly, and the desktop app can reattach.

The choice is one startup decision: a dead, unreachable, or incompatible daemon falls back to the in-process local driver — never a crash, never a gate card.

### Moving state between Desktop and Terminal

Two merge commands move saved workspace state between the stores in both directions. They **merge, never replace** — the source store is never written, and a name that already exists gets a ` from desk` / ` from term` suffix (numbered further when taken):

```bash
umux workspaces import desk --term             # pull the desktop store into the Terminal's
umux workspaces import term --desk             # push the Terminal's store into the desktop's
umux workspaces import desk --term --dry-run   # preview what would land, write nothing
umux workspaces import desk --term --json      # machine-readable result document
```

(`umux import desk --term` is the same command — `workspaces import` and `import` are aliases. These are the same invocations the desktop Settings' export/import buttons run.) For full backups, `umux export --term -o backup.json` and `umux import umux backup.json --term` read and write the exchange format from [Exchange format](#exchange-format) — note that import `umux` **replaces** the chosen store, unlike the merges above.

---

## Agents View, unread markers & the sidebar switcher (v2.0.0)

### Unread markers

When a panel finishes or waits for your input while you are somewhere else, umux marks it so you cannot miss it:

- a **ring** around the panel itself,
- a **badge on its tab**, and
- a **badge on its workspace row** (a badge — the agent-status chip stays where it has always been, on workspace rows).

Markers clear **only when you actually view the panel** — activating it or typing into it. Merely bringing the umux window into focus never clears anything, so "unread" always means "you have not looked yet". Markers are runtime state: a restart starts clean.

### Jump-to-unread

`Ctrl+Shift+U` jumps straight to the **most recently signaled unread panel** — umux expands its group if collapsed, switches to its workspace, activates its tab, and focuses the panel (clearing its marker). Press it again to cycle to the next unread panel. With nothing unread, the shortcut does nothing.

### The sidebar switcher

The top of the sidebar carries three views — **[Local][Agents][SSH]**:

- **Local** is today's workspace view (the default on launch);
- **Agents** appears as a switcher tab only when the Agents View placement (below) is set to a separate tab;
- **SSH** shows a quiet placeholder — remote machines arrive in umux v2.5.0.

Every label is just a default: **double-click a label (or use its context menu → Rename) to rename it in place**, and your names persist across restarts.

### The Agents View

The Agents View lists every running AI CLI agent — one row per agent with its status chip, its folder, and its tab name (plus the workspace name when rows span workspaces), newest signal first. Rows appear the moment an agent is detected and disappear the moment it exits. Clicking a row lands you on that exact workspace/tab/panel and clears that panel's unread badge.

Its placement is a Settings choice (**Settings → Agents View**):

- **off (default)** — nothing renders; the sidebar behaves exactly as before the feature existed;
- **docked split** — the view docks to the bottom of the Local sidebar behind a drag-resizable split (its height persists across restarts);
- **separate tab** — the view takes over the whole sidebar behind the [Agents] switcher tab.

The collapsed dark **AGENTS** header shows its chevron only while agents are actually running — an empty section is just the header line, never a large empty state. The Agents View covers **local panels only** for now (SSH agents arrive with the SSH view in v2.5.0).

---

## umux Livebar (v2.0.0)

The **umux Livebar** puts the umux logo in your system bar and turns it into a one-click roster of your running agents. It ships **on by default** — a deliberate product exception, unlike the rest of the v2.0.0 features, which start off — and **Settings → umux Livebar** switches it off or reshapes it.

### Where the logo lives, and what clicking does

| Platform | Where | Left click | Right click |
|---|---|---|---|
| macOS | menu bar (monochrome template icon) | opens the panel | opens the menu |
| Windows | system tray | opens the panel | opens the menu |
| Linux / GNOME | top bar (AppIndicator) | opens the native menu | opens the native menu |
| Linux / KDE | system tray | opens the panel | opens the menu |

GNOME's AppIndicator has no popover API, so there a click opens the **native menu** — one item per running agent plus a persistent **"Open Livebar"** entry that opens the panel near your cursor. Everywhere else the click opens the panel directly.

### The panel

The panel is a small frameless popover next to the icon/cursor — it never appears in the taskbar and closes on **Esc** or a click outside it. It lists **one row per running agent**, newest signal first, mirroring the sidebar's agent-status stream within a moment of any change. **Clicking a row jumps to that agent**: umux opens the main window first if it was closed, then lands on the exact workspace/tab/panel and clears the row's unread underline.

### Rows and segments

Each row is composed from a **9-segment pool** — agent status, workspace, folder, tab, agent type, git branch, worktree, time running (since the agent was detected), and unread. The default row is **Agent Status | Workspace | Folder**. Git metadata is read asynchronously with a cache — never blocking the terminal stream — and hidden when a tab's folder is not a git repo; `unread` renders as a whole-row underline while the agent needs input and you have not viewed the panel yet, dropping the moment you do.

> **Known limitation:** the `worktree` segment is in the pool but currently renders blank — the backend answers with the branch label only and does not carry a worktree name yet.

### Configuring it

In **Settings → umux Livebar**:

- the **switch** turns the Livebar off (the system-bar icon disappears within a moment; switching it on restores it);
- the **drag&drop configurator** builds your row from the segment pool — drag to reorder, add or remove segments; at least one segment always stays;
- the **live preview** row re-renders your row with sample data as you configure. It is the same renderer the panel and the tray menu use, so **one configuration drives all three surfaces** — the panel rows, the menu labels, and the preview.

### Boundaries

- The Livebar **lives with the app window**: close umux and the system-bar icon is gone — there is no daemon behind it and no umux Storestation involvement.
- The **main window's X behavior is unchanged**: closing umux still closes it — no close-to-tray.

---

## Command palette & keyboard shortcuts (v2.2.0)

### The command palette

Press **`Ctrl+Shift+P`** to open the **command palette** — a search box over every app action: new workspace, new tab, panel splits, zoom, close, workspace cycling, jump-to-unread, the palette itself, and Settings. On macOS **`Cmd+Shift+P`** also opens it, as long as the palette is still on its default binding (rebind it and the alias retires with the default).

Type to filter, pick a row, and umux executes it through the exact same code path the keyboard shortcut uses — so an action whose moment isn't right (say, a new tab with no active workspace) stays a no-op, just as it would from the keyboard.

- **ArrowUp / ArrowDown** move the selection, wrapping at the ends; **Enter** (or a click) executes and closes; **Esc** or a click outside the box closes.
- No matches just say so — *No matching actions*.
- Each row shows its current chord on the right (⌃⇧-style glyphs on macOS).

### The default bindings

| Action | Default chord |
| --- | --- |
| New workspace | `Ctrl+Shift+N` |
| New terminal tab | `Ctrl+Shift+T` |
| Split panel horizontally | `Ctrl+Shift+H` |
| Split panel vertically | `Ctrl+Shift+E` |
| Close panel | `Ctrl+Shift+W` |
| Toggle panel zoom | `Ctrl+Shift+Z` |
| Jump to unread | `Ctrl+Shift+U` |
| Next / previous workspace | `Ctrl+Shift+→` / `Ctrl+Shift+←` |
| Command palette | `Ctrl+Shift+P` |
| Open settings | `Cmd+,` on macOS (stored as `Meta+,`) |

(Split vertical is `E`, not `V`: `Ctrl+Shift+V` is the universal terminal paste chord, and it must stay one.)

### Rebinding: Settings → Shortcuts

**Settings → Shortcuts** lists every action with its current chord, grouped Workspace → Panels → Navigation → App. **Change** puts the row into capture mode — *press the new shortcut…* (**Esc** or a click elsewhere cancels). **Reset** returns one action to its default; **Reset all** clears every override at once. A rebinding applies immediately and survives a full app restart.

#### The valid chord families — and why so narrow

A binding can only be one of:

- `Ctrl+Shift+<letter>`,
- `Ctrl+Shift+<digit>`,
- `Ctrl+Shift+<arrow key>`, or
- `Meta+,` (the Open-settings slot — on macOS, the standard preferences chord).

That is deliberate, not a limitation. umux is a terminal manager, and **plain `Ctrl+letter` chords belong to the terminal** — `Ctrl+C`, `Ctrl+D`, `Ctrl+Z`, `Ctrl+W` and friends must reach the shell, never the app. Rebinding changes the **key**, never the **modifier family**: capture refuses plain-Ctrl, bare-key, and Alt/Meta chords with a message that names the rule.

#### Conflicts

A chord another action already uses is **not applied**. The editor shows a warning naming the other action and keeps the capture open until you pick a free chord, cancel, or reset the other action first. Last write never silently wins — and the CLI refuses a conflict the same way.

### Persistence

Bindings live in the app's `settings.json` as a `shortcuts` map (action id → chord); no entry means that action's default. A hand-edited entry with an unknown id or a malformed chord is dropped on load — that one action falls back to its default and the rest of the map is untouched.

### The CLI surface

The CLI is the editor's twin — same grammar, same refusals. With the umux window open the change applies live; offline, `--desk` (or `--term`) picks the store, as everywhere in the CLI:

```bash
umux settings get shortcut-split-vertical --desk                  # the effective chord (default or override)
umux settings set shortcut-split-vertical "Ctrl+Shift+Q" --desk   # rebind — exact chord shape required
umux settings set shortcut-split-vertical default --desk          # back to the default binding
```

`umux config` is the same command under its older spelling. Every action's key is `shortcut-` plus its id (`shortcut-new-workspace`, `shortcut-open-command-palette`, `shortcut-open-settings`, …). The CLI refuses a malformed chord, an unknown action id (naming the known ones), and a conflicting chord (naming the action that already binds it) — exactly like the editor.

### Boundaries

The palette launches the app's registered actions and reads your effective bindings — it adds no new commands and does no theming. The editor accepts only the chord families above; arbitrary chords such as plain `Ctrl+K` are out by design, for the terminal's sake.

---

## Menus (v2.3.0)

Every app action lives in one menu, rendered per platform:

- **macOS** — a native **menu bar**: **File / Edit / View / Help** under the app menu (umux). The Edit section carries the system roles — **Undo, Redo, Cut, Copy, Paste, Select All** — which route into the focused panel, so they work on real terminal text. The app menu itself holds About, Hide and Quit.
- **Windows / Linux** — no native bar; instead a **☰ button in the sidebar header** (beside the notification-mute and Settings buttons) opens the menu as one dropdown with the same sections. Its Edit section carries **Copy / Paste** acting on the focused panel, through the same clipboard paths the terminal surface already uses — `Ctrl+Shift+C` / `Ctrl+Shift+V` keep working as always.

### What the menus list

Everything the command palette lists — the menus are the same map of the app:

- **File** — new workspace, new terminal tab, **New tab in shell** (a submenu of every shell umux detected on your machine), split panel horizontally / vertically, toggle pane zoom, close panel.
- **Edit** — the per-platform clipboard entries above.
- **View** — the sidebar switches (**tab branch labels**, **tab folders** — with checkmarks tracking the live settings), **Agents View placement** (Off / Docked / Separate), next / previous workspace, jump-to-unread, the command palette, **Shortcuts** (opens Settings → Shortcuts), the switcher-labels editor, and Settings.
- **Help** — the website, the GitHub repo, the changelog.

### Shortcut lines follow your rebinding

Menu shortcut lines are drawn from your **effective bindings**: rebind an action in **Settings → Shortcuts** (or `umux settings set shortcut-…`) and the menus update immediately — the native labels on macOS, the right-hand column in the dropdown — no restart.

In the dropdown, **Esc** closes (an open submenu first), a click outside closes, **ArrowUp / ArrowDown** walk the items and **Enter** runs the focused one; submenus (shells, Agents View placement) open as flyouts. On macOS the bar behaves like any native menu.

---

## Pinned tabs (v2.3.0)

Right-click a tab and choose **Pin tab** (**Unpin tab** reverses it):

- **The pin replaces the close button.** A pinned tab shows the pin glyph where the X used to be — a plain indicator, not a button: clicking it does nothing. Unpinning brings the X back. On a colored tab the pin takes the tint the color dot carried, and the dot still renders on unpinned colored tabs only.
- **Pinned tabs are unclosable until unpinned.** *Close tab* is disabled while pinned (*Unpin the tab to close it*), and batch **Close selected** / **Sleep selected** skip pinned tabs — a mixed selection closes only the unpinned ones, and the confirmation names how many were spared. Closing a whole workspace with pinned tabs inside still closes them, as before.
- **Pinned tabs stay at the front.** Drag an unpinned tab above the pinned block and it lands right below it; drag a pinned one down and it snaps back into the block. The bar reads pinned-first after a restart too — the saved order is never rewritten, the display sorts.
- **Scripting: close unchanged, reorder zoned.** The CLI's `tabs close` still closes a pinned tab deliberately (the unclosable rule guards the UI against accidents), and `tabs reorder` respects the pinned-first zones exactly like a drag in the app.

---

## Updates

umux keeps itself current through **GitHub Releases only** — there is no update server (zero-cost policy). The flow:

1. **Startup check (quiet).** On launch, umux asks the release feed whether a newer version exists. Nothing is downloaded without your consent; offline, a release without update metadata, or a missing configuration never surfaces as an error at startup.
2. **Manual check.** **Settings → App updates → Check for updates** runs the same check on demand and reports honestly: up to date, update available, offline, a missing feed ("No update information published yet"), or — until the signing key below is set up — **"Updates are not configured yet"** (the expected state before the maintainer step runs; the app never mistakes that for being offline).
3. **One-click install.** When an update is found, a small banner appears and the Settings row offers **Download & restart**. One click downloads, applies, and relaunches the app at the new version.

Signature verification is **enforced**: every update bundle is signed, and umux refuses to install anything whose signature does not verify against its built-in public key. This is why update bundles can be trusted even though the regular installers are unsigned (first-run warnings still apply to those — see [A.3](#a3--windows--macos)).

Supported update channels per platform: **macOS** (universal `.app` bundle), **Windows** (NSIS installer), **Linux** (`.AppImage`). The `.deb` package updates the classic way — install the newer `.deb` over the old one.

### Maintainers: signing keys and secrets

The release pipeline signs update bundles automatically. One-time setup (done once per machine that builds releases):

1. Generate the free signing key (no paid certificate involved):

   ```bash
   npm run tauri signer generate -- -w ~/.tauri/umux.key
   ```

   This prints a **public key** and writes the private key to `~/.tauri/umux.key` (the public key is saved right next to it as `~/.tauri/umux.key.pub`, so it is never lost). The password is optional — an empty password keeps CI simpler. Re-running the command needs `--force` (Tauri refuses to overwrite an existing key).

2. Paste the **public key** into `src-tauri/tauri.conf.json` under `plugins.updater.pubkey` (it replaces the `PASTE_PUBLIC_KEY_FROM_TAURI_SIGNER_GENERATE` placeholder).

3. Add two repository secrets on GitHub (**Settings → Secrets and variables → Actions**):

   - `TAURI_SIGNING_PRIVATE_KEY` — the *contents* of `~/.tauri/umux.key`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — the password (empty is fine, set it to the empty string's secret)

   Until these exist, the release workflow fails at the signing step — that is intentional; an unsigned update bundle would be rejected by every client.

4. **Local `tauri build` also needs the key** (bundling now produces signed update artifacts). Export both variables in your shell before building locally:

   ```bash
   export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/umux.key)"
   export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
   ```

   `npm run tauri dev` needs no key — development never bundles.

### Staged-release test (how to verify an update end-to-end)

With the secrets in place: publish release `vX`, then cut `vX+1` as a draft/prerelease and install `vX` from it. The `vX` app should detect `vX+1` on startup and from Settings, apply it in one click, and relaunch showing `vX+1` (About/window title). Going offline and pressing **Check for updates** must show a clear offline message, not a crash.

---

## Contributing

umux is open source and contributions are welcome. To get started:

1. Fork and clone the repository, then follow the **Prerequisites** and **Build & run** steps above.
2. Create your changes on a branch, keeping commits focused.
3. Make sure the test suites pass before opening a PR:
   ```bash
   npm test
   cd src-tauri && cargo test
   ```
4. Open a pull request describing what you changed and why.

Please keep changes within the project's scope (Linux/Windows/macOS desktop app, OSC-sequence-only completion detection; see the Roadmap in the spec for what is planned next). See the full product spec in [`plans/umux-prd.md`](./plans/umux-prd.md) for the design rationale and constraints.

---

## License

See [LICENSE](./LICENSE).
