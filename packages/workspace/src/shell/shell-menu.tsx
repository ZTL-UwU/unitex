import { AboutDialog, useDialog, type AppCommands } from "@unitex/app-ui"
import { useCallback, useMemo } from "react"

import { useTheme } from "./theme.tsx"

async function loadNotices(): Promise<string> {
  const response = await fetch("/third-party-notices.txt")
  if (!response.ok) throw new Error(`The answer was ${response.status}`)
  return response.text()
}

export type ShellMenu = ReturnType<typeof useShellMenu>

/**
 * What every page has in the menus of its top bar, and the dialog for it.
 * `version` is the app's own.
 */
export function useShellMenu(version: string) {
  const { theme, setTheme } = useTheme()
  const { open, show, close } = useDialog<true>()
  const showAbout = useCallback(() => show(true), [show])
  const app = useMemo<AppCommands>(
    () => ({ theme, onThemeChange: setTheme, onAbout: showAbout }),
    [theme, setTheme, showAbout]
  )
  return {
    app,
    dialog: (
      <AboutDialog
        open={open}
        version={version}
        loadNotices={loadNotices}
        onClose={close}
      />
    ),
  }
}
