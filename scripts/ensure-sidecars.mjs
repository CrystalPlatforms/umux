// ensure-sidecars.mjs — the `tauri dev` gate for the sidecar resources
// (2026-12-19). `externalBin` in tauri.conf.json makes tauri-build validate
// `binaries/<name>-<target triple>` inside the `app` crate's build script,
// but `src-tauri/binaries/` is a gitignored build artifact (like target/) —
// so a fresh clone dies on the first `npm run tauri dev` with
// "resource path binaries/umux-<triple> doesn't exist".
//
// beforeDevCommand runs this first: when both sidecars for the dev triple
// already exist it is two filesystem checks and nothing more; when they are
// missing it builds them once through scripts/bundle-cli.mjs (a release
// cargo build — the first run on a machine takes a few minutes).

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const srcTauri = path.join(repoRoot, 'src-tauri')

// Same fallback chain bundle-cli.mjs uses: the Tauri CLI exports the triple
// for its hooks; a manual `node scripts/ensure-sidecars.mjs` run falls back
// to the host triple, which is what a plain `tauri dev` builds for anyway.
function hostTriple() {
  const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch] ?? process.arch
  const os = {
    darwin: 'apple-darwin',
    linux: 'unknown-linux-gnu',
    win32: 'pc-windows-msvc',
  }[process.platform]
  if (os == null) throw new Error(`unsupported host platform: ${process.platform}`)
  return `${arch}-${os}`
}

const triple = process.env.TAURI_ENV_TARGET_TRIPLE ?? process.env.TAURI_TARGET_TRIPLE ?? hostTriple()
const SIDECARS = ['umux', 'umux-storestation']

const missing = SIDECARS.filter((name) => !existsSync(path.join(srcTauri, 'binaries', `${name}-${triple}`)))
if (missing.length === 0) {
  console.log('[ensure-sidecars] sidecars present, continuing')
  process.exit(0)
}

console.log(
  `[ensure-sidecars] missing ${missing.join(', ')} — building once via scripts/bundle-cli.mjs ` +
    `(release build; the first run on a machine takes a few minutes)`,
)
const res = spawnSync(process.execPath, [path.join('scripts', 'bundle-cli.mjs')], {
  cwd: repoRoot,
  stdio: 'inherit',
})
process.exit(res.status ?? 1)
