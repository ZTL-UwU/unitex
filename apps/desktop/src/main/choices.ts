import { readdir, realpath } from "node:fs/promises"
import { isAbsolute, relative, sep } from "node:path"

import {
  forgetProjectFolder,
  forgetProjectFolders,
  openProjectFolder,
  setAsideRecords,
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
import { partsOf, type ProjectKey, type ServerId } from "../project-key.ts"
import { jsonFile } from "./json-file.ts"

// What is damaged allows nothing, and does not take the rest with it. What a
// newer version of the app added stays.
const storedSchema = z.looseObject({
  folder: z.string().optional().catch(undefined),
  shellEscape: z.boolean().optional().catch(undefined),
})
type Stored = z.output<typeof storedSchema>
type AllStored = Partial<Record<Owned, Stored>>

/**
 * A project as one person has it, by which everything here is stored. Two
 * accounts of a server can share a project and this computer, but not what one
 * of them allowed. A project of this computer has no account.
 */
type Owned = string & { readonly owned: unique symbol }

const ownedBy = (project: ProjectKey, account: string | null) =>
  (account === null ? project : `${project}@${account}`) as string as Owned

/** Says whether what this account chose for this project goes. */
type IsGone = (project: ProjectKey, account: string | null) => boolean

function matches(isGone: IsGone, owned: string): boolean {
  const [project, ...account] = owned.split("@")
  // The server chooses it, so it can have the character too.
  return isGone(
    project as ProjectKey,
    account.length ? account.join("@") : null
  )
}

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
  /** Who is signed in to a server, or null if that is not known. */
  accountOf: (server: ServerId) => string | null
  /** Asks for a folder with the system's dialog. Null if the person cancels. */
  pickFolder: (before: string | undefined) => Promise<string | null>
  /** Asks whether to write next to files that are there already. */
  askToMix: (folder: string) => Promise<boolean>
  /**
   * Asks whether the document may run programs. Null if it could not ask,
   * because nothing says what the project is called.
   */
  askForShellEscape: (project: ProjectKey) => Promise<boolean | null>
  /** Asks whether to start with new `records`, because they are damaged. */
  askToRepair: () => Promise<boolean>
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
  const folders = new Map<ProjectKey, { owned: Owned; it: ProjectFolder }>()
  /** Seen since the app started. */
  let areRecordsDamaged = false
  /**
   * What was forgotten, the last at the end. An answer to a question from
   * before does not count: it was about what is gone. A project of a server can
   * come back.
   */
  const forgotten: IsGone[] = []
  const now = () => forgotten.length
  const isForgottenSince = (moment: number, owned: Owned) =>
    forgotten.slice(moment).some((isGone) => matches(isGone, owned))

  /** Null if nobody is known to be signed in where the project is. */
  function ownedOf(project: ProjectKey): Owned | null {
    const { server } = partsOf(project)
    if (!server) return ownedBy(project, null)
    const account = options.accountOf(server)
    return account === null ? null : ownedBy(project, account)
  }
  function get(project: ProjectKey): Stored {
    const owned = ownedOf(project)
    return (owned && stored.get()[owned]) ?? {}
  }
  const set = (owned: Owned, changes: Stored) =>
    stored.set({
      ...stored.get(),
      [owned]: { ...stored.get()[owned], ...changes },
    })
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
    await folders.get(project)?.it.close()
    folders.delete(project)
  }

  /** For what the folder writer says. */
  function noted<Problem extends FolderProblem>(problem: Problem): Problem {
    if (problem === "records-damaged") areRecordsDamaged = true
    return problem
  }

  async function openFolder(
    project: ProjectKey,
    owned: Owned,
    folder: string,
    startOver: boolean
  ): Promise<FolderProblem | null> {
    await closeFolder(project)
    const real = await realpath(folder).catch(() => folder)
    const data = await realpath(options.data).catch(() => options.data)
    if (isInside(real, data)) return "unsuitable"
    const result = await openProjectFolder({
      folder,
      project: owned,
      records,
      // If it is one that was written before, this says so instead.
      create: true,
      startOver,
    })
    if (!result.ok) return noted(result.problem)
    folders.set(project, { owned, it: result.folder })
    return null
  }

  /** Only for what really is damaged. The person can say no. */
  async function repairRecords(): Promise<boolean> {
    if (!areRecordsDamaged || !(await options.askToRepair())) return false
    return inTurn(async () => {
      if (!areRecordsDamaged) return true
      for (const project of [...folders.keys()]) await closeFolder(project)
      setAsideRecords(records)
      areRecordsDamaged = false
      return true
    })
  }

  async function chooseFolder(project: ProjectKey): Promise<Choices> {
    const owned = ownedOf(project)
    if (!owned) return { ...answer(project), isAccountUnknown: true }
    const before = get(project).folder
    const asked = now()
    const folder = await options.pickFolder(before)
    if (folder === null) return answer(project)
    const isUsed =
      folder !== before && (await readdir(folder).catch(() => [])).length > 0
    if (isUsed && !(await options.askToMix(folder))) return answer(project)
    const use = () =>
      inTurn(async () => {
        if (ownedOf(project) !== owned || isForgottenSince(asked, owned)) {
          return answer(project)
        }
        let problem = await openFolder(project, owned, folder, false)
        // It is another one than before, and the person just chose it.
        if (problem === "other-folder") {
          problem = await openFolder(project, owned, folder, true)
        }
        if (problem) return answer(project, problem)
        set(owned, { folder: folders.get(project)!.it.path })
        return answer(project)
      })
    const result = await use()
    const isDamaged = result.problem === "records-damaged"
    return isDamaged && (await repairRecords()) ? use() : result
  }

  /** The files stay where they are. */
  const leaveFolder = (project: ProjectKey) =>
    inTurn(async () => {
      await closeFolder(project)
      const owned = ownedOf(project)
      if (!owned) return answer(project)
      const forgotten = forgetProjectFolder({ project: owned, records })
      // Without its records, the folder can still be left.
      if (!forgotten.ok && noted(forgotten.problem) === "busy") {
        return answer(project, forgotten.problem)
      }
      set(owned, { folder: undefined })
      return answer(project)
    })

  async function allowShellEscape(project: ProjectKey): Promise<Choices> {
    const owned = ownedOf(project)
    if (!owned) return { ...answer(project), isAccountUnknown: true }
    const asked = now()
    const isAllowed = await options.askForShellEscape(project)
    // Someone else can have signed in meanwhile.
    const isStill = ownedOf(project) === owned
    if (isAllowed && isStill && !isForgottenSince(asked, owned)) {
      set(owned, { shellEscape: true })
    }
    return {
      ...answer(project),
      ...(isAllowed === null && { isNameUnknown: true }),
    }
  }

  async function forbidShellEscape(project: ProjectKey) {
    const owned = ownedOf(project)
    try {
      if (owned) set(owned, { shellEscape: false })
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
        break
      case "repairRecords":
        await repairRecords()
    }
    return answer(project)
  }

  async function handle(request: FolderRequest): Promise<FolderReply> {
    const { project } = request
    const owned = ownedOf(project)
    if (request.op === "open") {
      const { folder } = get(project)
      if (!owned || !folder) {
        await closeFolder(project)
        return { ok: false, problem: "closed" }
      }
      // What is stored has no links in it. One that is there now leads to a
      // place that nobody chose.
      if ((await realpath(folder).catch(() => folder)) !== folder) {
        return { ok: false, problem: "not-a-folder" }
      }
      const again = request.startOver
      const problem = await openFolder(project, owned, folder, again)
      return problem ? { ok: false, problem } : { ok: true }
    }
    const open = folders.get(project)
    // If a session ended by itself, the window that closes now still writes its
    // last edits. It needs nothing else, and nobody else may write there.
    const isLastWrite =
      !owned && (request.op === "write" || request.op === "apply")
    if (!open || (owned !== open.owned && !isLastWrite)) {
      return { ok: false, problem: "closed" }
    }
    const reply = await use(open.it, request)
    if (!reply.ok) noted(reply.problem)
    return reply
  }

  async function use(
    folder: ProjectFolder,
    request: Exclude<FolderRequest, { op: "open" }>
  ): Promise<FolderReply> {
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

  /**
   * For what is gone from this computer. The files in the folders stay. It also
   * finds what only the folder writer remembers, because the app ended in
   * between.
   */
  function forget(isGone: IsGone): Promise<void> {
    forgotten.push(isGone)
    return inTurn(async () => {
      for (const [project, { owned }] of [...folders]) {
        if (matches(isGone, owned)) await closeFolder(project)
      }
      const result = forgetProjectFolders({
        records,
        isGone: (owned) => matches(isGone, owned),
      })
      if (!result.ok) {
        console.warn("A folder stays taken:", noted(result.problem))
      }
      const all = Object.entries(stored.get())
      const rest = all.filter(([owned]) => !matches(isGone, owned))
      if (rest.length < all.length) stored.set(Object.fromEntries(rest))
    })
  }

  return {
    ask,
    folder: (request: FolderRequest) => inTurn(() => handle(request)),
    /** Of all projects, also of those that are not open. */
    folders: () =>
      Object.values(stored.get()).flatMap((it) => it?.folder ?? []),
    mayRunPrograms: (project: ProjectKey) => get(project).shellEscape === true,
    /**
     * A project is gone, or its copy of whoever is signed in. If nobody is, it
     * is the copy of a session that ended. They find their folder again.
     */
    async forgetProject(gone: ProjectKey): Promise<void> {
      const owned = ownedOf(gone)
      if (owned) {
        await forget((project, account) => ownedBy(project, account) === owned)
      }
    },
    forgetServer: (server: ServerId) =>
      forget((project) => partsOf(project).server === server),
    /** They signed out, so nothing of them stays here. */
    forgetAccount: (server: ServerId, gone: string) =>
      forget(
        (project, account) =>
          partsOf(project).server === server && account === gone
      ),
    /**
     * For the start: the app can end while it removes a server. Also forgets
     * what has no account, which is from before there were any here. Nobody
     * knows who allowed it.
     */
    forgetUnknown: (isKnown: (server: ServerId) => boolean) =>
      forget((project, account) => {
        const { server } = partsOf(project)
        return server !== null && (account === null || !isKnown(server))
      }),
    /**
     * Closes the folders of a server, or all, once what the page handed over is
     * written. Only a page of the same person can open them again.
     */
    close: (server?: ServerId) =>
      inTurn(async () => {
        for (const project of [...folders.keys()]) {
          if (server === undefined || partsOf(project).server === server) {
            await closeFolder(project)
          }
        }
      }),
  }
}
export type ChoiceKeeper = ReturnType<typeof createChoices>
