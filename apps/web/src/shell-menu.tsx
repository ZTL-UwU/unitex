import {
  AboutDialog,
  ThemeMenu,
  useDialog,
  useText,
  type MenuItem,
} from "@unitex/app-ui"
import { InfoIcon } from "lucide-react"

import { useTheme } from "@/components/theme-provider.tsx"

async function loadNotices(): Promise<string> {
  const response = await fetch("/third-party-notices.txt")
  if (!response.ok) throw new Error(`The answer was ${response.status}`)
  return response.text()
}

/** What every page has in its top bar. */
export function useShellMenu() {
  const text = useText()
  const { theme, setTheme } = useTheme()
  const about = useDialog<true>()
  const items: MenuItem[] = [
    {
      label: text.about,
      icon: <InfoIcon />,
      onSelect: () => about.show(true),
    },
  ]
  return {
    items,
    themeMenu: <ThemeMenu theme={theme} onThemeChange={setTheme} />,
    dialog: (
      <AboutDialog
        open={about.open}
        version={__APP_VERSION__}
        loadNotices={loadNotices}
        onClose={about.close}
      />
    ),
  }
}
