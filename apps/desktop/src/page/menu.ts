import { useShellMenu } from "@unitex/workspace/shell"
import { useEffect, useState } from "react"

import { desktop } from "./desktop.ts"

/** For the top bar's menus. The system's menu opens the same About dialog. */
export function useDesktopMenu(onComputerSettings: () => void) {
  const [version, setVersion] = useState("")
  useEffect(() => void desktop.getVersion().then(setVersion, console.error), [])
  const menu = useShellMenu(version)
  const { onAbout } = menu.app
  useEffect(() => desktop.onAboutChosen(onAbout), [onAbout])
  return { ...menu, app: { ...menu.app, onComputerSettings } }
}
