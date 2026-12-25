import { readdir, realpath } from "node:fs/promises"
import { isAbsolute, relative, sep } from "node:path"

import {
  forgetProjectFolder,
  openProjectFolder,
  type ProjectFolder,
} from "@unitex/project-folder"
import type { ProjectId } from "@unitex/project-model"
import { z } from "zod"

import type {
  Choices,
  FolderProblem,
  FolderReply,
  FolderRequest,
  Input,
} from "../messages.ts"
import { jsonFile } from "./json-file.ts"

// What is damaged allows nothing, and does not take the rest with it. What a
// newer version of the app added stays.
const storedSchema = z.looseObject({
  folder: z.string().optional().catch(undefined),
  shellEscape: z.boolean().optional().catch(undefined),
})
type Stored = z.output<typeof storedSchema>
type AllStored = Partial<Record<ProjectId, Stored>>

export interface ChoicesOptions {
  /**
   * The app's data. No project is written there: its files would become the
   * app's own, such as the description of a compiler.
   */
  data: string
  /** Keeps the choices. The page cannot reach it, and nothing syncs it. */
  file: string
  /** A folder in the app's data, where the folder writer remembers its files. */
  records: string
  /** Asks for a folder with the system's dialog. Null if the person cancels. */
  pickFolder: (before: string | undefined) => Promise<string | null>
  /** Asks whether to write next to files that are there already. */
  askToMix: (folder: string) => Promise<boolean>
  /** Asks whether the document may run programs. */
  askForShellEscape: (project: ProjectId) => Promise<boolean>
  /** Shows a folder in the system's file manager. */
  show: (folder: string) => Promise<void>
  /** The project's builds have to end, because what they may do changed. */
  onShellEscape: (project: ProjectId) => Promise<unknown>
}

function isInside(inner: string, outer: string): boolean {
  const way = relative(outer, inner)
  return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way)
}

/**
 * What a person chose for each project on this computer: a folder that it is
 * written to, and whether the document may run programs. A script in the page
 * can ask for both. Only the person can say yes, in a dialog of the system.
 */
export function createChoices(options: ChoicesOptions) {
  const { records } = options
  const stored = jsonFile<AllStored>(
    options.file,
    z.record(z.string(), storedSchema.catch({})) as z.ZodType<AllStored>,
    {}
  )
  const folders = new Map<ProjectId, ProjectFolder>()
  /** Deleted, perhaps while a question about them was open. */
  const deleted = new Set<ProjectId>()

  const get = (project: ProjectId): Stored => stored.get()[project] ?? {}
  function set(project: ProjectId, changes: Stored) {
    if (deleted.has(project)) return
    const next = { ...get(project), ...changes }
    stored.set({ ...stored.get(), [project]: next })
  }
  const answer = (project: ProjectId, problem?: FolderProblem): Choices => ({
    folder: get(project).folder ?? null,
    shellEscape: get(project).shellEscape ?? false,
    ...(problem && { problem }),
  })

  /** One thing after another, so that a folder is not closed while in use. */
  let last: Promise<unknown> = Promise.resolve()
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = last.then(work)
    last = turn.catch(() => {})
    return turn
  }

  async function closeFolder(project: ProjectId) {
    await folders.get(project)?.close()
    folders.delete(project)
  }

  async function openFolder(
    project: ProjectId,
    folder: string,
    startOver: boolean
  ): Promise<FolderProblem | null> {
    await closeFolder(project)
    const real = await realpath(folder).catch(() => folder)
    const data = await realpath(options.data).catch(() => options.data)
    if (isInside(real, data)) return "unsuitable"
    const result = await openProjectFolder({
      folder,
      project,
      records,
      // If it is one that was written before, this says so instead.
      create: true,
      startOver,
    })
    if (!result.ok) return result.problem
    folders.set(project, result.folder)
    return null
  }

  async function chooseFolder(project: ProjectId): Promise<Choices> {
    const before = get(project).folder
    const folder = await options.pickFolder(before)
    if (folder === null) return answer(project)
    const isUsed =
      folder !== before && (await readdir(folder).catch(() => [])).length > 0
    if (isUsed && !(await options.askToMix(folder))) return answer(project)
    return inTurn(async () => {
      if (deleted.has(project)) return answer(project)
      let problem = await openFolder(project, folder, false)
      // It is another one than before, and the person just chose it.
      if (problem === "other-folder") {
        problem = await openFolder(project, folder, true)
      }
      if (problem) return answer(project, problem)
      set(project, { folder: folders.get(project)!.path })
      return answer(project)
    })
  }

  /** The files stay where they are. */
  const leaveFolder = (project: ProjectId) =>
    inTurn(async () => {
      await closeFolder(project)
      const forgotten = forgetProjectFolder({ project, records })
      // Without its records, the folder can still be left.
      if (!forgotten.ok && forgotten.problem !== "records") {
        return answer(project, forgotten.problem)
      }
      set(project, { folder: undefined })
      return answer(project)
    })

  async function setShellEscape(project: ProjectId, isAllowed: boolean) {
    if (isAllowed && !(await options.askForShellEscape(project))) return
    try {
      set(project, { shellEscape: isAllowed })
    } finally {
      // Also if it could not be stored: until the app ends, it holds.
      if (!isAllowed) await options.onShellEscape(project)
    }
  }

  async function ask(
    project: ProjectId,
    what: Input<"choices">["ask"]
  ): Promise<Choices> {
    switch (what) {
      case "chooseFolder":
        return chooseFolder(project)
      case "leaveFolder":
        return leaveFolder(project)
      case "showFolder": {
        const { folder } = get(project)
        if (folder) await options.show(folder)
        break
      }
      case "allowShellEscape":
      case "forbidShellEscape":
        await setShellEscape(project, what === "allowShellEscape")
    }
    return answer(project)
  }

  async function handle(request: FolderRequest): Promise<FolderReply> {
    const { project } = request
    if (request.op === "open") {
      const { folder } = get(project)
      if (!folder) return { ok: false, problem: "closed" }
      // What is stored has no links in it. One that is there now leads to a
      // place that nobody chose.
      if ((await realpath(folder).catch(() => folder)) !== folder) {
        return { ok: false, problem: "not-a-folder" }
      }
      const problem = await openFolder(project, folder, request.startOver)
      return problem ? { ok: false, problem } : { ok: true }
    }
    const folder = folders.get(project)
    if (!folder) return { ok: false, problem: "closed" }
    switch (request.op) {
      case "write":
        return folder.write(request.files, request)
      case "apply":
        return folder.apply(request.changes, request)
      case "check":
        return folder.check()
      case "settle":
        return folder.settle(request.path, request.found)
      case "read": {
        const result = await folder.read(request.path)
        if (!result.ok) return result
        const { version } = result
        return {
          ok: true,
          version: version.kind === "file" ? version : null,
          isTooLarge: version.kind === "too-large",
        }
      }
    }
  }

  return {
    ask,
    folder: (request: FolderRequest) => inTurn(() => handle(request)),
    /** Of all projects, also of those that are not open. */
    folders: () =>
      Object.values(stored.get()).flatMap((it) => it?.folder ?? []),
    mayRunPrograms: (project: ProjectId) => get(project).shellEscape === true,
    /** For a project that was deleted. The files in its folder stay. */
    async forget(project: ProjectId): Promise<void> {
      await leaveFolder(project)
      deleted.add(project)
      const rest = { ...stored.get() }
      delete rest[project]
      stored.set(rest)
    },
    /** Writes what the page handed over, before the app ends. */
    close: () =>
      inTurn(async () => {
        for (const project of [...folders.keys()]) await closeFolder(project)
      }),
  }
}
