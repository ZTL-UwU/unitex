import { readdir, realpath } from "node:fs/promises"
import { isAbsolute, relative, sep } from "node:path"

import {
  forgetProjectFolder,
  openProjectFolder,
  type ProjectFolder,
} from "@unitex/project-folder"
import { z } from "zod"

import type {
  Choices,
  FolderProblem,
  FolderReply,
  FolderRequest,
  Input,
} from "../messages.ts"
import { isAmong, type ProjectKey, type Projects } from "../project-key.ts"
import { jsonFile } from "./json-file.ts"

// What is damaged allows nothing, and does not take the rest with it. What a
// newer version of the app added stays.
const storedSchema = z.looseObject({
  folder: z.string().optional().catch(undefined),
  shellEscape: z.boolean().optional().catch(undefined),
})
type Stored = z.output<typeof storedSchema>
type AllStored = Partial<Record<ProjectKey, Stored>>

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
  /**
   * Asks whether the document may run programs. Null if it could not ask,
   * because nothing says what the project is called.
   */
  askForShellEscape: (project: ProjectKey) => Promise<boolean | null>
  /** Shows a folder in the system's file manager. */
  show: (folder: string) => Promise<void>
  /** The project's builds have to end, because what they may do changed. */
  onShellEscape: (project: ProjectKey) => Promise<unknown>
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
  const folders = new Map<ProjectKey, ProjectFolder>()
  /**
   * What was forgotten, the last at the end. An answer to a question from
   * before does not count: it was about what is gone. A project of a server can
   * come back.
   */
  const forgotten: Projects[] = []
  const now = () => forgotten.length
  const isForgottenSince = (moment: number, project: ProjectKey) =>
    forgotten.slice(moment).some((it) => isAmong(project, it))

  const get = (project: ProjectKey): Stored => stored.get()[project] ?? {}
  function set(project: ProjectKey, changes: Stored) {
    const next = { ...get(project), ...changes }
    stored.set({ ...stored.get(), [project]: next })
  }
  const answer = (project: ProjectKey, problem?: FolderProblem): Choices => ({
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

  async function closeFolder(project: ProjectKey) {
    await folders.get(project)?.close()
    folders.delete(project)
  }

  async function openFolder(
    project: ProjectKey,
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

  async function chooseFolder(project: ProjectKey): Promise<Choices> {
    const before = get(project).folder
    const asked = now()
    const folder = await options.pickFolder(before)
    if (folder === null) return answer(project)
    const isUsed =
      folder !== before && (await readdir(folder).catch(() => [])).length > 0
    if (isUsed && !(await options.askToMix(folder))) return answer(project)
    return inTurn(async () => {
      if (isForgottenSince(asked, project)) return answer(project)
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
  const leaveFolder = (project: ProjectKey) =>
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

  async function allowShellEscape(project: ProjectKey): Promise<Choices> {
    const asked = now()
    const isAllowed = await options.askForShellEscape(project)
    if (isAllowed && !isForgottenSince(asked, project)) {
      set(project, { shellEscape: true })
    }
    return {
      ...answer(project),
      ...(isAllowed === null && { isNameUnknown: true }),
    }
  }

  async function forbidShellEscape(project: ProjectKey) {
    try {
      set(project, { shellEscape: false })
    } finally {
      // Also if it could not be stored: until the app ends, it holds.
      await options.onShellEscape(project)
    }
  }

  async function ask(
    project: ProjectKey,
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
        return allowShellEscape(project)
      case "forbidShellEscape":
        await forbidShellEscape(project)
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
    mayRunPrograms: (project: ProjectKey) => get(project).shellEscape === true,
    /** For what was deleted. The files in the folders stay. */
    async forget(projects: Projects): Promise<void> {
      forgotten.push(projects)
      for (const project of Object.keys(stored.get()) as ProjectKey[]) {
        if (!isAmong(project, projects)) continue
        await leaveFolder(project)
        const rest = { ...stored.get() }
        delete rest[project]
        stored.set(rest)
      }
    },
    /** Writes what the page handed over, before the app ends. */
    close: () =>
      inTurn(async () => {
        for (const project of [...folders.keys()]) await closeFolder(project)
      }),
  }
}
