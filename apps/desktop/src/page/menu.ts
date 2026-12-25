import { useShellMenu } from "@unitex/workspace/shell"
import { useEffect, useState } from "react"

import { desktop } from "./desktop.ts"

/** The menu of the top bar, whose About dialog the system's menu opens too. */
export function useDesktopMenu() {
  const [version, setVersion] = useState("")
  useEffect(() => void desktop.getVersion().then(setVersion, console.error), [])
  const menu = useShellMenu(version)
  const { showAbout } = menu
  useEffect(() => desktop.onAboutChosen(showAbout), [showAbout])
  return menu
}
