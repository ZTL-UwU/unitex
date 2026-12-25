import { join } from "node:path"
import {
  app,
  BrowserWindow,
  dialog,
  nativeTheme,
  type BrowserWindowConstructorOptions,
} from "electron"

import { pageUrl } from "./address.ts"
import { shorten } from "./link.ts"
import { textMenu } from "./menu.ts"
import { text } from "./text.ts"

/** `--sidebar` and `--foreground` of `packages/ui`. Electron reads no oklch. */
const colours = {
  light: { window: "#fafafa", symbols: "#0a0a0a" },
  dark: { window: "#171717", symbols: "#fafafa" },
}
const coloursNow = () =>
  nativeTheme.shouldUseDarkColors ? colours.dark : colours.light

/** The height of `TopBar`, which is the title bar. The page shows through. */
const overlay = () => ({
  height: 44,
  color: "#00000000",
  symbolColor: coloursNow().symbols,
})

/**
 * Chromium's platform without a screen, which the tests run on, has no window
 * buttons and crashes when it should draw some.
 */
const hasScreen = () =>
  app.commandLine.getSwitchValue("ozone-platform") !== "headless"

export function openWindow(): BrowserWindow {
  const titleBar: BrowserWindowConstructorOptions = hasScreen()
    ? { titleBarStyle: "hidden", titleBarOverlay: overlay() }
    : {}
  const window = new BrowserWindow({
    ...titleBar,
    title: "unitex",
    width: 1366,
    height: 850,
    minWidth: 480,
    minHeight: 360,
    // Electron finds the window's last size and place by this name.
    name: "main",
    windowStatePersistence: true,
    // Without a page in it, it would flash.
    show: false,
    backgroundColor: coloursNow().window,
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      // These are the defaults. The app is not safe without them.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  })
  const { webContents } = window

  // This waits for text, which the page draws once it has its theme.
  window.once("ready-to-show", () => window.show())

  const followTheme = () => {
    window.setBackgroundColor(coloursNow().window)
    if (hasScreen() && process.platform !== "darwin") {
      window.setTitleBarOverlay(overlay())
    }
  }
  nativeTheme.on("updated", followTheme)
  window.once("closed", () => nativeTheme.off("updated", followTheme))

  webContents.on("context-menu", (_, { isEditable, selectionText }) => {
    if (isEditable || selectionText) textMenu().popup({ window })
  })
  // The page saves before it goes. It only objects if it could not.
  webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: "warning",
      message: text.leaveUnsaved,
      detail: text.leaveUnsavedDetail,
      buttons: [text.stay, text.leave],
      defaultId: 0,
      cancelId: 0,
    })
    if (choice === 1) event.preventDefault()
  })
  webContents.on("render-process-gone", (_, { reason }) => {
    if (reason === "clean-exit") return
    console.error("The page's process ended:", reason)
    // It may never have been shown.
    window.show()
    const choice = dialog.showMessageBoxSync(window, {
      type: "error",
      message: text.crashed,
      detail: text.crashedDetail,
      buttons: [text.reload, text.quit],
      defaultId: 0,
      cancelId: 0,
    })
    // It may stop again each time, so there has to be a way out.
    if (choice === 1) app.quit()
    else webContents.reload()
  })

  void window.loadURL(pageUrl)
  return window
}

/**
 * Asks before a link opens in the browser. This is the system's own dialog, so
 * no script in the page can answer it.
 */
export async function askToOpen(
  window: BrowserWindow,
  address: string,
  site: string
): Promise<boolean> {
  // Or the question would wait forever for a window that is gone.
  const closed = new AbortController()
  const onClosed = () => closed.abort()
  window.once("closed", onClosed)
  const { response } = await dialog.showMessageBox(window, {
    type: "question",
    message: text.openLink,
    detail: text.openLinkDetail(shorten(address, site), site),
    buttons: [text.cancel, text.open],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    signal: closed.signal,
  })
  window.off("closed", onClosed)
  return response === 1
}
