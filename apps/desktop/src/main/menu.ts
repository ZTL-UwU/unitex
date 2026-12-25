import { Menu, type MenuItemConstructorOptions } from "electron"

import { isDevelopment } from "./address.ts"
import { text } from "./text.ts"

/**
 * On macOS the menu bar, without which not even copying works. Elsewhere the
 * window shows no menu, and this is only for the shortcuts. The editor uses
 * Ctrl+M, and people who close a file with Ctrl+W must not lose the window, so
 * these are not here.
 */
export function createMenu(onAbout: () => void): Menu {
  const isMac = process.platform === "darwin"
  const about: MenuItemConstructorOptions = {
    label: text.about,
    click: onAbout,
  }
  const separator: MenuItemConstructorOptions = { type: "separator" }
  const view: MenuItemConstructorOptions[] = [
    { role: "resetZoom" },
    { role: "zoomIn" },
    // The first needs Shift where the plus sign does.
    { role: "zoomIn", accelerator: "CommandOrControl+=", visible: false },
    { role: "zoomOut" },
    separator,
    { role: "togglefullscreen" },
  ]
  if (isDevelopment) {
    view.push(separator, { role: "reload" }, { role: "toggleDevTools" })
  }
  const shared: MenuItemConstructorOptions[] = [
    { role: "editMenu" },
    { role: "viewMenu", submenu: view },
  ]
  return Menu.buildFromTemplate(
    isMac
      ? [
          {
            role: "appMenu",
            submenu: [
              about,
              separator,
              { role: "services" },
              separator,
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              separator,
              { role: "quit" },
            ],
          },
          ...shared,
          { role: "windowMenu" },
        ]
      : [
          { role: "fileMenu", submenu: [{ role: "quit" }] },
          ...shared,
          { role: "help", submenu: [about] },
        ]
  )
}

/** For text fields. The editor has a menu of its own. */
export const textMenu = () =>
  Menu.buildFromTemplate([
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
    { type: "separator" },
    { role: "selectAll" },
  ])
