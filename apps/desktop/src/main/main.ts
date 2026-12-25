import { join } from "node:path"
import type { ToolchainManifest } from "@unitex/compiler-api/toolchain"
import { projectRecordSchema } from "@unitex/project-model"
import { app, Menu, nativeTheme, protocol, session, shell } from "electron"

import { isDevelopment, scheme } from "./address.ts"
import { serveBundle } from "./bundle.ts"
import { createChoices } from "./choices.ts"
import { createCompilerHost } from "./compilers.ts"
import { connectPage } from "./connect-page.ts"
import { denyNavigation, denyNetwork, denyPermissions } from "./guard.ts"
import { createLinkOpener } from "./link-opener.ts"
import { createMenu } from "./menu.ts"
import { answerRequests, tell } from "./messages.ts"
import { projectsFile } from "./projects-file.ts"
import { createTexyonConsent, texyonSource } from "./texyon.ts"
import { answerTexlab } from "./texlab-answers.ts"
import { text } from "./text.ts"
import { findToolchains, listCompilers } from "./toolchains.ts"
import {
  askToConfirm,
  askToOpen,
  openWindow,
  pickFolder,
  showFile,
  showFolder,
} from "./window.ts"

/** Until the package has them (D5). */
const presets: ToolchainManifest[] = []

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
  const data = app.getPath("userData")
  const links = createLinkOpener({
    file: join(data, "sites.json"),
    ask: (address, site) => askToOpen(window, address, site),
    open: (address) => shell.openExternal(address),
    refused: (refusal) => {
      if (window) tell(window.webContents, "linkRefused", refusal)
    },
  })
  denyNavigation((url) => void links.openLink(url))
  app.on("second-instance", showWindow)
  app.on("activate", showWindow)
  app.on("window-all-closed", () => {
    // On macOS, an app stays without a window.
    if (process.platform !== "darwin") app.quit()
  })

  // With a language, Chromium downloads its dictionary from Google, even if the
  // spell checker is off. Each session does, also one that is only for downloads.
  app.on("session-created", (session) => session.setSpellCheckerLanguages([]))

  // Not a promise: Electron shows the person only what is thrown.
  app.once("ready", () => {
    denyPermissions(session.defaultSession)
    // Vite's server is one.
    if (!isDevelopment) {
      denyNetwork(session.defaultSession)
      protocol.handle(scheme, serveBundle(join(import.meta.dirname, "../page")))
    }
    const projects = projectsFile({
      folder: data,
      show: showFile,
      askToSetAside: () =>
        askToConfirm(window, {
          message: text.setAside,
          detail: text.setAsideDetail,
          confirm: text.setAsideConfirm,
          isDangerous: true,
        }),
    })
    const toolchains = findToolchains(join(data, "compilers"), presets)
    const builds = join(data, "builds")
    const compilers = createCompilerHost({
      manifests: toolchains.then(({ manifests }) => manifests),
      folder: builds,
      mayRunPrograms: (project) => choices.mayRunPrograms(project),
      projectFolders: () => choices.folders(),
    })
    void compilers
      .tidy(async () => {
        const reply = await projects.ask({ op: "projects" })
        return "value" in reply
          ? projectRecordSchema
              .array()
              .parse(reply.value)
              .map(({ id }) => id)
          : null
      })
      .catch(console.error)
    const choices = createChoices({
      data,
      file: join(data, "choices.json"),
      records: join(data, "folders"),
      pickFolder: (before) => pickFolder(window, before),
      askToMix: (folder) =>
        askToConfirm(window, {
          message: text.mixFolder,
          detail: text.mixFolderDetail(folder),
          confirm: text.useFolder,
        }),
      askForShellEscape: async (project) => {
        // The page can rename a project, but not name one that is not there.
        const reply = await projects.ask({ op: "project", project })
        const record = projectRecordSchema.safeParse(
          "value" in reply ? reply.value : null
        )
        if (!record.success) return false
        return askToConfirm(window, {
          message: text.shellEscape(record.data.name),
          detail: text.shellEscapeDetail,
          confirm: text.allow,
          isDangerous: true,
        })
      },
      show: showFolder,
      onShellEscape: (project) => compilers.stop(project),
    })
    const texyon = createTexyonConsent({
      source: texyonSource,
      file: join(data, "texyon.json"),
      ask: async (host) =>
        (await askToConfirm(window, {
          message: text.texyon,
          detail: text.texyonDetail(host),
          confirm: text.texyonDownload,
          cancel: text.notNow,
        }))
          ? "agreed"
          : "refused",
    })

    let isStored = false
    app.on("will-quit", (event) => {
      if (isStored) return
      event.preventDefault()
      void Promise.allSettled([
        projects.close(),
        choices.close(),
        compilers.stop(),
      ]).then(() => {
        isStored = true
        app.quit()
      })
    })
    const connectionOf = connectPage(compilers)
    answerRequests({
      storage: async (request) => {
        const reply = await projects.ask(request)
        if (request.op === "deleteProject" && !("error" in reply)) {
          const { project } = request
          // The project is gone either way.
          void Promise.all([
            choices.forget(project),
            compilers.forget(project),
          ]).catch(console.error)
        }
        return reply
      },
      repairStorage: (how) => projects.repair(how),
      ...answerTexlab(() => [builds, ...choices.folders()]),
      getVersion: () => __APP_VERSION__,
      setTheme: (theme) => void (nativeTheme.themeSource = theme),
      getCompilers: async () => listCompilers(await toolchains),
      callCompiler: ({ project, call }, page) =>
        // What comes back is `compilerSaid`.
        void connectionOf(page).call(project, call),
      choices: ({ project, ask }) => choices.ask(project, ask),
      folder: (request) => choices.folder(request),
      getSites: ({ forget }) => {
        if (forget !== undefined) links.forget(forget)
        return links.sites()
      },
      texyon: ({ offer }) => texyon(offer),
    })
    Menu.setApplicationMenu(
      createMenu(() => tell(showWindow().webContents, "aboutChosen", undefined))
    )
    showWindow()
  })
} else {
  app.quit()
}
