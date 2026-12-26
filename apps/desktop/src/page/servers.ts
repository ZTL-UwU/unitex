import { englishOfComputer } from "@unitex/app-ui"
import { ApiError } from "@unitex/server-api"
import { createStore } from "@unitex/workspace"
import {
  accountCopies,
  connectToServer,
  createProjectList,
  finishForgetting,
  forgetServer,
} from "@unitex/workspace/server"
import type { PageAddress, Site } from "@unitex/workspace/site"

import { keyOf, type ServerId } from "../project-key.ts"
import type { AddedServer } from "../servers.ts"
import { desktop } from "./desktop.ts"
import { fetchThrough, noAnswer, socketsThrough } from "./server-bridge.ts"

/** A server that the person added. */
export interface DesktopSite extends Site {
  id: ServerId
  name: string
}

/** The addresses of a server's pages: see `app.tsx`. */
export const pagesOf = (id: ServerId) => ({
  signIn: (search?: Record<string, string | undefined>): PageAddress => ({
    to: `/servers/${id}/sign-in`,
    search: { ...search },
  }),
  signUp: (search?: Record<string, string | undefined>): PageAddress => ({
    to: `/servers/${id}/sign-up`,
    search: { ...search },
  }),
  project: (project: string): PageAddress => ({
    to: `/servers/${id}/projects/${project}`,
  }),
  invitation: { to: `/servers/${id}/invite` } satisfies PageAddress,
})

const socketsOf = socketsThrough(desktop)

/** The server whose sign-in goes on in the browser, for the dialog. */
export const inBrowser = createStore<{ server: string | null }>({
  server: null,
})

/** The tokens of links that people pasted. They stay out of addresses. */
export const invitationTokens = new Map<ServerId, string>()

function createSite(server: AddedServer): DesktopSite {
  const { id, origin } = server
  const connection = connectToServer({
    origin,
    fetch: fetchThrough(desktop, server),
    socket: socketsOf(server),
    isKnown: true,
  })
  const forget = (which: Parameters<typeof desktop.forgetServerProjects>[0]) =>
    void desktop.forgetServerProjects(which).catch(console.error)
  const copies = accountCopies(connection, {
    onRemoved: (project) => forget(keyOf(project, id)),
    onAllRemoved: () => forget({ server: id }),
  })
  const name = new URL(origin).host
  return {
    id,
    name,
    connection,
    copies,
    projects: createProjectList(connection, copies),
    unreachable: englishOfComputer.serverUnreachableBecause,
    pages: pagesOf(id),
    async signInWithProvider({ provider, invitation, setupCode }) {
      inBrowser.set({ server: name })
      try {
        const result = await desktop.signInWithBrowser({
          server: id,
          provider,
          invitation,
          setupCode,
        })
        if ("isCancelled" in result) return "cancelled"
        if ("problem" in result) throw noAnswer(result.problem)
        if ("refused" in result) {
          const { status, code, message } = result.refused
          throw new ApiError(status, code, message)
        }
        return result.error === null ? "done" : { error: result.error }
      } finally {
        inBrowser.set({ server: null })
      }
    },
  }
}

/** All servers that the person added. Null until the main process said so. */
export const servers = createSites()

function createSites() {
  const store = createStore<{ sites: readonly DesktopSite[] | null }>({
    sites: null,
  })
  const known = () => store.getState().sites ?? []
  /** Of servers whose removal broke off. */
  const tidy = () =>
    finishForgetting(known().map(({ connection }) => connection.origin))

  const loaded = desktop.getServers().then(
    (servers) => {
      store.set({ sites: servers.map(createSite) })
      void tidy().catch(console.warn)
    },
    (error: unknown) => {
      console.error("The servers could not be read:", error)
      store.set({ sites: [] })
    }
  )

  return {
    getState: store.getState,
    subscribe: store.subscribe,
    /** The main process asks the person first. */
    async add(address: string) {
      await loaded
      const result = await desktop.addServer(address)
      if (result === null || "problem" in result) return result
      const before = known().find(({ id }) => id === result.server.id)
      if (before) return { site: before }
      // It would otherwise delete the new ones.
      await tidy().catch(console.warn)
      const site = createSite(result.server)
      store.set({ sites: [...known(), site] })
      return { site }
    },
    /** With everything that this computer has from it. */
    async remove(site: DesktopSite): Promise<void> {
      store.set({ sites: known().filter((it) => it !== site) })
      site.connection.close()
      await site.copies.close()
      const { origin } = site.connection
      try {
        await forgetServer(origin, () => desktop.removeServer(site.id))
      } catch (error) {
        // It is still there if the list could not be written.
        const { id } = site
        const isThere = (await desktop.getServers()).some((it) => it.id === id)
        if (isThere) {
          store.set({ sites: [...known(), createSite({ id, origin })] })
        }
        throw error
      }
    },
  }
}
