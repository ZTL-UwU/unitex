import { join } from "node:path"
import { app, Menu, nativeTheme, protocol, session, shell } from "electron"

import { isDevelopment, scheme } from "./address.ts"
import { serveBundle } from "./bundle.ts"
import { denyNavigation, denyNetwork, denyPermissions } from "./guard.ts"
import { createLinkOpener } from "./link-opener.ts"
import { createMenu } from "./menu.ts"
import { answerRequests, tell } from "./messages.ts"
import { storageWorker } from "./storage.ts"
import { answerTexlab } from "./texlab-answers.ts"
import { askToOpen, openWindow } from "./window.ts"

/** From package.json, through `vite.main.config.ts`. */
declare const __APP_VERSION__: string

// Projects of people who also develop the app are not for experiments.
if (!app.isPackaged && !app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", join(app.getPath("appData"), "unitex-dev"))
}

// Storage in the page needs `standard`, and `secure` makes it a page over
// HTTPS, without which there are no locks and no hashes.
protocol.registerSchemesAsPrivileged([
  {
    scheme,
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
])
app.enableSandbox()

let window: Electron.BrowserWindow | null = null
function showWindow(): Electron.BrowserWindow {
  if (window) {
    if (window.isMinimized()) window.restore()
    window.focus()
  } else {
    window = openWindow()
    window.once("closed", () => (window = null))
  }
  return window
}

// Two processes cannot share the folder with people's projects.
if (app.requestSingleInstanceLock()) {
  const openLink = createLinkOpener({
    file: join(app.getPath("userData"), "sites.json"),
    ask: async (address, site) =>
      window !== null && (await askToOpen(window, address, site)),
    open: (address) => shell.openExternal(address),
  })
  denyNavigation((url) => void openLink(url))
  app.on("second-instance", showWindow)
  app.on("activate", showWindow)
  app.on("window-all-closed", () => {
    // On macOS, an app stays without a window.
    if (process.platform !== "darwin") app.quit()
  })

  // Not a promise: Electron shows the person only what is thrown.
  app.once("ready", () => {
    // With a language, Chromium downloads its dictionary from Google, even if
    // the spell checker is off.
    session.defaultSession.setSpellCheckerLanguages([])
    denyPermissions(session.defaultSession)
    // Vite's server is one.
    if (!isDevelopment) {
      denyNetwork(session.defaultSession)
      protocol.handle(scheme, serveBundle(join(import.meta.dirname, "../page")))
    }
    const storage = storageWorker(app.getPath("userData"))
    let isStored = false
    app.on("will-quit", (event) => {
      if (isStored) return
      event.preventDefault()
      void storage.close().then(() => {
        isStored = true
        app.quit()
      })
    })
    answerRequests({
      storage: storage.ask,
      ...answerTexlab(),
      getVersion: () => __APP_VERSION__,
      setTheme: (theme) => void (nativeTheme.themeSource = theme),
    })
    Menu.setApplicationMenu(
      createMenu(() => tell(showWindow().webContents, "aboutChosen", undefined))
    )
    showWindow()
  })
} else {
  app.quit()
}
