import { readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { presets } from "@unitex/compiler-node"
import { projectRecordSchema } from "@unitex/project-model"
import { app, Menu, nativeTheme, protocol, session, shell } from "electron"

import { isDevelopment, scheme } from "./address.ts"
import { serveBundle } from "./bundle.ts"
import {
  keyOf,
  partsOf,
  projectKeySchema,
  type ProjectKey,
  type ServerId,
} from "../project-key.ts"
import { createBrowserSignIn } from "./browser-sign-in.ts"
import { createChoices } from "./choices.ts"
import { createCompilerHost } from "./compilers.ts"
import {
  connectChoices,
  connectCompilers,
  connectSockets,
  onceGone,
} from "./connect-page.ts"
import { denyNavigation, denyNetwork, denyPermissions } from "./guard.ts"
import { createLinkOpener } from "./link-opener.ts"
import { createMenu } from "./menu.ts"
import { answerRequests, tell } from "./messages.ts"
import { projectsFile } from "./projects-file.ts"
import {
  askServer,
  clearSession,
  openServerSocket,
  storeCookies,
} from "./server-net.ts"
import { createServers } from "./servers.ts"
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

/**
 * Deletes what Chromium keeps of servers that were removed. While the app runs
 * it holds those files, so it can only empty them then.
 */
async function deleteSessions(folder: string, known: ReadonlySet<string>) {
  for (const name of await readdir(folder).catch(() => [])) {
    const [, server] = /^server-(.+)$/.exec(name) ?? []
    if (!server || known.has(server)) continue
    await rm(join(folder, name), { recursive: true, force: true })
  }
}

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
  // A server does not get to know which certificates this person has.
  app.on("select-client-certificate", (event, _page, _url, _list, answer) => {
    event.preventDefault()
    answer()
  })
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
    const servers = createServers({
      file: join(data, "servers.json"),
      ask: askServer,
      askToAdd: (origin) =>
        askToConfirm(window, {
          message: text.addServer(origin.replace(/^https:\/\//, "")),
          detail: text.addServerDetail,
          confirm: text.connect,
        }),
      storeCookies,
      clearSession,
      // One that was opened for the account before may run programs.
      onAccount: (server, hasEnded) => {
        void compilers.stop({ server })
        if (!hasEnded) void choices.close(server).catch(console.error)
      },
      onSignedOut: (server, account) => choices.forgetAccount(server, account),
    })
    const isKnownServer = (server: ServerId) =>
      servers.list().some(({ id }) => id === server)
    if (servers.isRead) {
      void deleteSessions(
        join(data, "Partitions"),
        new Set(servers.list().map(({ id }) => id))
      ).catch(console.error)
    }
    const browserSignIn = createBrowserSignIn({
      ask: askServer,
      originOf: servers.originOf,
      clientOf: servers.clientOf,
      openLink: links.openLink,
      changedAccount: servers.changedAccount,
      storeCookies,
      showWindow,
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
        if (!("value" in reply)) return null
        const records = projectRecordSchema.array().parse(reply.value)
        const own = new Set<string>(records.map(({ id }) => id))
        return (name) => {
          const key = projectKeySchema.safeParse(name).data
          const server = key && partsOf(key).server
          // Which projects a server has, only the page finds out.
          return server
            ? !servers.isRead || isKnownServer(server)
            : own.has(name)
        }
      })
      .catch(console.error)
    const choices = createChoices({
      data,
      file: join(data, "choices.json"),
      records: join(data, "folders"),
      accountOf: servers.accountOf,
      pickFolder: (before) => pickFolder(window, before),
      askToMix: (folder) =>
        askToConfirm(window, {
          message: text.mixFolder,
          detail: text.mixFolderDetail(folder),
          confirm: text.useFolder,
        }),
      askForShellEscape: async (key) => {
        const { project, server } = partsOf(key)
        if (server) {
          // Not from the page: a script in it could name another project.
          const signal = AbortSignal.timeout(10_000)
          const named = await servers
            .clientOf(server, signal)
            .getProject({ params: { project } })
            .catch(() => null)
          if (!named) return null
          const { host } = new URL(servers.originOf(server))
          return askToConfirm(window, {
            message: text.shellEscape(named.name),
            detail: `${text.shellEscapeOnServer(host)}\n\n${text.shellEscapeDetail}`,
            confirm: text.allow,
            isDangerous: true,
          })
        }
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
      askToRepair: () =>
        askToConfirm(window, {
          message: text.repairRecords,
          detail: text.repairRecordsDetail,
          confirm: text.repairRecordsConfirm,
          isDangerous: true,
        }),
      show: showFolder,
      onShellEscape: (project) => compilers.stop(project),
    })
    if (servers.isRead) {
      void choices.forgetUnknown(isKnownServer).catch(console.error)
    }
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
    const connections = connectCompilers(compilers)
    const chosen = connectChoices(choices)
    const sockets = connectSockets({
      originOf: servers.originOf,
      open: openServerSocket,
    })
    /** Throws if it is of a server that the person did not add. */
    const checked = <T extends { project: ProjectKey }>(input: T): T => {
      const { server } = partsOf(input.project)
      if (server) servers.originOf(server)
      return input
    }
    answerRequests({
      storage: async (request) => {
        const reply = await projects.ask(request)
        if (request.op === "deleteProject" && !("error" in reply)) {
          // The project is gone either way.
          const gone = keyOf(request.project)
          void Promise.all([
            choices.forgetProject(gone),
            compilers.forget(gone),
          ]).catch(console.error)
        }
        return reply
      },
      repairStorage: (how) => projects.repair(how),
      ...answerTexlab(() => [builds, ...choices.folders()]),
      getVersion: () => __APP_VERSION__,
      setTheme: (theme) => void (nativeTheme.themeSource = theme),
      getCompilers: async () => listCompilers(await toolchains),
      callCompiler: (input, page) => {
        const { project, call, isPast } = checked(input)
        // What comes back is `compilerSaid`.
        void connections.of(page).call(project, call, isPast)
      },
      choices: (input, page) =>
        chosen.of(page).ask(checked(input).project, input.ask),
      folder: (request, page) => chosen.of(page).folder(checked(request)),
      getServers: () => servers.list(),
      addServer: (address) => servers.add(address),
      removeServer: async (server) => {
        browserSignIn.cancel(server)
        for (const its of sockets.all()) its.end(server)
        await Promise.all([
          servers.remove(server),
          choices.forgetServer(server),
          compilers.forget({ server }),
        ])
      },
      askServer: (request) => servers.call(request),
      signInWithBrowser: async (input, page) => {
        const stop = onceGone(page, () => browserSignIn.cancel())
        try {
          return await browserSignIn.signIn(input)
        } finally {
          stop()
        }
      },
      cancelSignIn: () => void browserSignIn.cancel(),
      openSocket: (input, page) => void sockets.of(page).open(input),
      sendToSocket: (input, page) => void sockets.of(page).send(input),
      closeSocket: (socket, page) => void sockets.of(page).close(socket),
      // Never one of this computer, which only `deleteProject` ends.
      forgetServerProjects: async (which) => {
        if (typeof which === "string") {
          if (!partsOf(which).server) return
          await choices.forgetProject(which)
        }
        // What the account chose went when it signed out: see `onSignedOut`.
        await compilers.forget(which)
      },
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
