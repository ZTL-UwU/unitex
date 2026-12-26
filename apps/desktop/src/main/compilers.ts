import { readdir, rm } from "node:fs/promises"
import { join } from "node:path"

import {
  CompilerError,
  type CompileEvent,
  type SessionRequest,
  type SessionResponse,
} from "@unitex/compiler-api"
import type { ToolchainManifest } from "@unitex/compiler-api/toolchain"
import {
  createToolchainDriver,
  latexmkPreset,
  type ToolchainSession,
} from "@unitex/compiler-node"

import {
  isAmong,
  projectKeySchema,
  type ProjectKey,
  type Projects,
} from "../project-key.ts"
import { buildFiles, type BuildFiles } from "./build-files.ts"
import { installedLatexmk } from "./toolchains.ts"
import { text } from "./text.ts"

export interface CompilerHostOptions {
  manifests: Promise<readonly ToolchainManifest[]>
  /** In the app's data. Each project gets a folder of its own in it. */
  folder: string
  /** Whether this person lets the project's document run programs. */
  mayRunPrograms: (project: ProjectKey) => boolean
  /** Folders outside `folder` that projects are written to. */
  projectFolders: () => string[]
}
/** More than one page needs. Each can run a build. */
const maxSessions = 8

export type CompilerHost = ReturnType<typeof createCompilerHost>
export type CompilerConnection = ReturnType<CompilerHost["connect"]>

/**
 * Runs the compilers of this computer for the page. The page names a project
 * and a compiler by their IDs. Programs, arguments and paths come from here.
 */
export function createCompilerHost({
  manifests,
  folder,
  mayRunPrograms,
  projectFolders,
}: CompilerHostOptions) {
  const places = new Map<ProjectKey, BuildFiles>()
  const connections = new Set<{
    stop: (projects?: Projects) => Promise<unknown>
  }>()

  function filesOf(project: ProjectKey): BuildFiles {
    let files = places.get(project)
    if (!files) {
      files = buildFiles(join(folder, project, "files"))
      places.set(project, files)
    }
    return files
  }

  async function driverOf(project: ProjectKey, id: string) {
    const manifest = (await manifests).find((manifest) => manifest.id === id)
    if (!manifest) {
      throw new CompilerError({ reason: "usage", detail: "No such compiler" })
    }
    const forbiddenFolders = [folder, ...projectFolders()]
    return createToolchainDriver({
      manifest:
        manifest === latexmkPreset
          ? await installedLatexmk(forbiddenFolders)
          : manifest,
      folder: filesOf(project),
      outputFolder: join(folder, project, "output"),
      forbiddenFolders,
    })
  }

  /** For one page, for as long as it is loaded. */
  function connect(send: (response: SessionResponse) => void) {
    interface Open {
      project: ProjectKey
      session: Promise<ToolchainSession>
      /** Set once it is open. */
      ready: ToolchainSession | null
    }
    const sessions = new Map<number, Open>()
    let hasEnded = false
    const answer = (response: SessionResponse) => {
      if (!hasEnded) send(response)
    }

    async function stop(projects?: Projects) {
      const ours = Array.from(sessions.values()).filter(
        ({ project }) => projects === undefined || isAmong(project, projects)
      )
      await Promise.allSettled(
        ours.map(async ({ session }) => (await session).close())
      )
    }

    function sessionOf(id: number, project: ProjectKey): ToolchainSession {
      const open = sessions.get(id)
      if (open?.ready && open.project === project) return open.ready
      throw new CompilerError({ reason: "usage", detail: "No such session" })
    }

    async function run(project: ProjectKey, call: SessionRequest) {
      switch (call.type) {
        case "probe": {
          const value = await (await driverOf(project, call.driver)).probe()
          return answer({ type: "reply", id: call.id, method: "probe", value })
        }
        case "open": {
          const driver = await driverOf(project, call.driver)
          // Otherwise, nothing could stop the one before.
          if (sessions.has(call.session) || sessions.size >= maxSessions) {
            const detail = "Too many builds, or the same one twice"
            throw new CompilerError({ reason: "usage", detail })
          }
          const session = driver.open(call.project, {
            ...call.options,
            // A script in the page can ask for it, but not allow it.
            shellEscape: call.options.shellEscape && mayRunPrograms(project),
          })
          const open: Open = { project, session, ready: null }
          sessions.set(call.session, open)
          try {
            open.ready = await session
          } catch (error) {
            sessions.delete(call.session)
            throw error
          }
          if (hasEnded) return open.ready.close()
          return answer({
            type: "reply",
            id: call.id,
            method: "open",
            value: [],
          })
        }
        case "update":
          return sessionOf(call.session, project).update(call.changes)
        case "compile": {
          const files = filesOf(project)
          const events = sessionOf(call.session, project).compile(call.request)
          for await (const event of events) {
            answer({
              type: "event",
              id: call.id,
              event: withSkipped(event, files.skipped),
            })
          }
          return
        }
        case "export": {
          const value = await sessionOf(call.session, project).export("pdf")
          return answer({ type: "reply", id: call.id, method: "export", value })
        }
        case "cancel":
          return sessionOf(call.session, project).cancel()
        case "close": {
          const session = sessionOf(call.session, project)
          await session.close()
          sessions.delete(call.session)
          return answer({
            type: "reply",
            id: call.id,
            method: "close",
            value: null,
          })
        }
        default:
          throw new CompilerError({
            reason: "usage",
            detail: "The page does this itself",
          })
      }
    }

    const connection = {
      async call(project: ProjectKey, call: SessionRequest): Promise<void> {
        try {
          await run(project, call)
        } catch (error) {
          if (!(error instanceof CompilerError)) console.error(error)
          if (!("id" in call)) return
          const data =
            error instanceof CompilerError
              ? error.data
              : { reason: "crash" as const, detail: String(error) }
          answer({ type: "error", id: call.id, error: data })
        }
      },
      /** Stops everything. Nothing is sent any more. */
      async end(): Promise<void> {
        hasEnded = true
        await stop()
        sessions.clear()
        connections.delete(entry)
      },
    }
    const entry = { stop }
    connections.add(entry)
    return connection
  }

  /** Stops what runs for these projects, or everything. */
  const stop = (projects?: Projects) =>
    Promise.all(Array.from(connections, (it) => it.stop(projects)))

  return {
    connect,
    stop,
    /**
     * Deletes what is there for projects that do not exist. `findOut` says
     * which do, or null if it cannot.
     */
    async tidy(
      findOut: () => Promise<((name: string) => boolean) | null>
    ): Promise<void> {
      // In this order, because a new project can start to build meanwhile.
      const there = await readdir(folder).catch(() => [])
      const isKnown = there.length > 0 ? await findOut() : null
      if (!isKnown) return
      for (const name of there) {
        if (isKnown(name)) continue
        await rm(join(folder, name), { recursive: true, force: true })
      }
    },
    /** Deletes what builds of these projects left behind. */
    async forget(projects: Projects): Promise<void> {
      await stop(projects)
      for (const project of places.keys()) {
        if (isAmong(project, projects)) places.delete(project)
      }
      for (const name of await readdir(folder).catch(() => [])) {
        const { data } = projectKeySchema.safeParse(name)
        if (!data || !isAmong(data, projects)) continue
        const own = join(folder, data)
        await rm(own, { recursive: true, force: true, maxRetries: 5 })
      }
    },
  }
}

/** Compilers would only say that such a file is missing. */
function withSkipped(
  event: CompileEvent,
  skipped: BuildFiles["skipped"]
): CompileEvent {
  if (event.type !== "diagnostics" || skipped.length === 0) return event
  const notes = skipped.map(({ path, reason }) => ({
    severity: "info" as const,
    message: text.skipped[reason],
    file: { in: "project" as const, path },
    range: null,
    hints: [],
  }))
  return { ...event, items: [...event.items, ...notes] }
}
