// devTitle — the dev window title (see devTitle.test.ts).
export function devWindowTitle(isDev: boolean): string | null {
  return isDev ? 'umux DEV — okno testowe' : null
}
