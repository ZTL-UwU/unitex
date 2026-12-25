import { stat } from "node:fs/promises"
import { extname, join } from "node:path"
import {
  app,
  BrowserWindow,
  dialog,
  nativeTheme,
  shell,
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
    // Not the kind that waits: its builds have to end meanwhile.
    const answer = dialog.showMessageBox(window, {
      type: "error",
      message: text.crashed,
      detail: text.crashedDetail,
      buttons: [text.reload, text.quit],
      defaultId: 0,
      cancelId: 0,
    })
    void answer.then(({ response }) => {
      // It may stop again each time, so there has to be a way out.
      if (response === 1) app.quit()
      else if (!window.isDestroyed()) webContents.reload()
    })
  })

  void window.loadURL(pageUrl)
  return window
}

/** One question at a time, so a script in the page cannot pile them up. */
let isAsking = false

/**
 * For questions whose answer the page must not give by itself. The dialogs of
 * the system are out of reach for its scripts. Null if there is no window, if
 * it closes, or if another question is open.
 */
async function askPerson<T>(
  window: BrowserWindow | null,
  ask: (window: BrowserWindow, signal: AbortSignal) => Promise<T>
): Promise<T | null> {
  if (!window || isAsking) return null
  isAsking = true
  // Or the question would wait forever for a window that is gone.
  const closed = new AbortController()
  const onClosed = () => closed.abort()
  window.once("closed", onClosed)
  try {
    return await ask(window, closed.signal)
  } finally {
    isAsking = false
    window.off("closed", onClosed)
  }
}

/** True only if the person chose `confirm`. Enter and Escape do not. */
export async function askToConfirm(
  window: BrowserWindow | null,
  question: {
    message: string
    detail: string
    confirm: string
    cancel?: string
    isDangerous?: boolean
  }
): Promise<boolean> {
  const { message, detail, confirm, cancel, isDangerous } = question
  const result = await askPerson(window, (window, signal) =>
    dialog.showMessageBox(window, {
      type: isDangerous ? "warning" : "question",
      message,
      detail,
      buttons: [cancel ?? text.cancel, confirm],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal,
    })
  )
  return result?.response === 1
}

export const askToOpen = (
  window: BrowserWindow | null,
  address: string,
  site: string
) =>
  askToConfirm(window, {
    message: text.openLink,
    detail: text.openLinkDetail(shorten(address, site), site),
    confirm: text.open,
  })

let lastShown = 0
/** One window a second, so a script in the page cannot fill the screen. */
function mayShow(): boolean {
  const now = Date.now()
  if (now - lastShown < 1000) return false
  lastShown = now
  return true
}

export function showFile(file: string): void {
  if (mayShow()) shell.showItemInFolder(file)
}

/** Never starts what is at that path now, such as a program with its name. */
export async function showFolder(folder: string): Promise<void> {
  if (!mayShow()) return
  if (!(await stat(folder)).isDirectory()) throw new Error("Not a folder")
  // On a Mac, programs are folders whose names have an ending.
  if (process.platform === "darwin" && extname(folder)) {
    return shell.showItemInFolder(folder)
  }
  const problem = await shell.openPath(folder)
  if (problem) throw new Error(problem)
}

export async function pickFolder(
  window: BrowserWindow | null,
  before: string | undefined
): Promise<string | null> {
  const result = await askPerson(window, (window) =>
    dialog.showOpenDialog(window, {
      title: text.pickFolder,
      buttonLabel: text.useFolder,
      defaultPath: before ?? app.getPath("documents"),
      properties: ["openDirectory", "createDirectory"],
    })
  )
  return result?.filePaths[0] ?? null
}
