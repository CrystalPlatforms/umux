/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [react()],
  // Banner (#118): a second, dependency-free page for the umux notification
  // banner window (Windows) — small on purpose, its logic lives in
  // src/notificationBanner.ts. All entries land in dist/ (frontendDist in
  // tauri.conf.json).
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        banner: fileURLToPath(new URL('./banner.html', import.meta.url)),
        // Livebar panel (v2.0.0, #181–#183): the third dependency-free
        // entry — the frameless panel window the tray opens (the banner
        // page's pattern; livebar.rs points the window at this file).
        livebar: fileURLToPath(new URL('./livebar.html', import.meta.url)),
      },
    },
  },
  server: {
    // devUrl in tauri.conf.json is the FIXED http://localhost:5173, so if
    // vite silently fell over to 5174 (another project's dev server owns
    // 5173), the app window would load THAT project's page inside umux.
    // Fail loudly instead (2026-12-19).
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/target/**']
    }
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/setupTests.ts',
    globals: true,
  },
})
