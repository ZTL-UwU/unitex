import {
  AboutDialog,
  ThemeMenu,
  useDialog,
  useText,
  type MenuItem,
} from "@unitex/app-ui"
import { InfoIcon } from "lucide-react"
import { useCallback } from "react"

import { useTheme } from "./theme.tsx"

async function loadNotices(): Promise<string> {
  const response = await fetch("/third-party-notices.txt")
  if (!response.ok) throw new Error(`The answer was ${response.status}`)
  return response.text()
}

export type ShellMenu = ReturnType<typeof useShellMenu>

/** What every page has in its top bar. `version` is the app's own. */
export function useShellMenu(version: string) {
  const text = useText()
  const { theme, setTheme } = useTheme()
  const { open, show, close } = useDialog<true>()
  const showAbout = useCallback(() => show(true), [show])
  const items: MenuItem[] = [
    {
      label: text.about,
      icon: <InfoIcon />,
      onSelect: showAbout,
    },
  ]
  return {
    items,
    showAbout,
    themeMenu: <ThemeMenu theme={theme} onThemeChange={setTheme} />,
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
