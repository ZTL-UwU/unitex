import {
  openProject,
  openStoredProject,
  type ContentHash,
  type Project as OpenedProject,
  type ProjectId,
} from "@unitex/project-model"
import { can, type Account, type Project } from "@unitex/server-api"
import * as Y from "yjs"

import {
  deleteDatabase,
  openCopyStorage,
  type CopyInfo,
  type CopyStorage,
} from "../indexeddb.ts"
import { whileClosed } from "../project-lock.ts"
import { deleteUnusedFiles, listChanged } from "../projects.ts"
import { isConfirmed } from "./confirmed.ts"

/** A project of the server as this device last saw it. */
export interface CopiedProject extends Project {
  /** It was open here, so it opens without a connection. */
  isHere: boolean
  /** It has edits or files that the server does not have. */
  hasUnsent: boolean
  /** The account has no access any more. Only kept for what is unsent. */
  isLost: boolean
}

/** The address is not known of someone who is not signed in any more. */
export type CopiesAccount = Pick<Account, "id"> &
  Partial<Pick<Account, "email">>

/** The offline copies of one account. Nobody else's projects are in here. */
export interface OfflineCopies {
  readonly account: CopiesAccount
  readonly storage: CopyStorage
  /** Tells windows of this account from those of another. */
  readonly name: string
  list(): Promise<CopiedProject[]>
  look(id: ProjectId): Promise<CopiedProject | null>
  /**
   * Remembers what the server listed. Projects that are not in it any more are
   * deleted here, except for those with something unsent.
   */
  follow(listed: readonly Project[]): Promise<void>
  /** Remembers one project, such as one that was just opened. */
  remember(project: Project): Promise<void>
  /**
   * Deletes the copy of one project, whatever is in it. `isBack`: it is opened
   * again from the server at once, so it was not removed from this device.
   */
  remove(id: ProjectId, options?: { isBack: boolean }): Promise<void>
  /**
   * Deletes it if no window has it open and nothing in it is unsent. Says
   * whether it is gone. `patience` is for windows that are closing.
   */
  removeIfSent(id: ProjectId, patience?: number): Promise<boolean>
}

/** One database for each server and account, so nothing can get mixed up. */
export const copiesName = (server: string, account: string) =>
  `unitex-server ${server} ${account}`

export function openCopies(
  server: string,
  account: CopiesAccount,
  /** Hears of each project that this device has nothing of any more. */
  onRemoved?: (id: ProjectId) => void
): OfflineCopies {
  const name = copiesName(server, account.id)
  const storage = openCopyStorage(name)
  const { projects, documents, infos } = storage

  /** Without a record, there is nothing to say about it. */
  async function look(id: ProjectId): Promise<CopiedProject | null> {
    const [info, record] = await Promise.all([infos.get(id), projects.get(id)])
    if (!info || !record) return null
    const project = { ...record, role: info.role, isLost: info.isLost }
    const { updates } = await documents.load(id)
    if (updates.length === 0) {
      return { ...project, isHere: false, hasUnsent: false }
    }
    const doc = new Y.Doc()
    try {
      for (const update of updates) Y.applyUpdate(doc, update)
    } catch {
      // Nothing can be read, so nothing can be saved from it either.
      return { ...project, isHere: true, hasUnsent: false }
    }
    const opened = openProject(doc)
    const hasUnsent =
      !isConfirmed(doc, info.confirmed) ||
      (opened.ok && (await hasUnsentFiles(opened.project, info.filesOnServer)))
    if (opened.ok) opened.project.close()
    doc.destroy()
    return { ...project, isHere: true, hasUnsent }
  }

  async function hasUnsentFiles(
    { view }: OpenedProject,
    onServer: CopyInfo["filesOnServer"]
  ): Promise<boolean> {
    const known = new Set(onServer)
    for (const file of view.files) {
      if (file.kind === "text" || known.has(file.blob.hash)) continue
      // One that is not here is for someone else to send.
      if (await storage.blobs.has(file.blob.hash)) return true
    }
    return false
  }

  async function list(): Promise<CopiedProject[]> {
    const found: CopiedProject[] = []
    for (const { id } of await infos.list()) {
      const project = await look(id)
      if (project) found.push(project)
    }
    return found
  }

  async function put({ id, name, createdAt, updatedAt, role }: Project) {
    await projects.put({ id, name, createdAt, updatedAt })
    await infos.change(id, { role, isLost: false })
  }

  async function remove(id: ProjectId, { isBack } = { isBack: false }) {
    const files = new Set<ContentHash>()
    const opened = openStoredProject((await documents.load(id)).updates)
    for (const file of opened.ok ? opened.project.view.files : []) {
      if (file.kind === "binary") files.add(file.blob.hash)
    }
    await infos.delete(id)
    await projects.delete(id)
    await documents.delete(id)
    await deleteUnusedFiles(storage, {
      deleted: files,
      hasHistory: false,
    }).catch(console.warn)
    if (!isBack) onRemoved?.(id)
    listChanged()
  }

  async function removeIfSent(id: ProjectId, patience = 0) {
    let isGone = false
    await whileClosed(
      id,
      async () => {
        // Only now, because the window that was open can have changed it.
        if ((await look(id))?.hasUnsent) return
        await remove(id)
        isGone = true
      },
      { patience, scope: name }
    )
    return isGone
  }

  return {
    account,
    storage,
    name,
    list,
    look,
    async follow(listed) {
      const present = new Set(listed.map(({ id }) => id))
      const before = await infos.list()
      for (const project of listed) await put(project)
      for (const { id } of before) {
        // One that is open hears from the server itself.
        if (present.has(id) || (await removeIfSent(id))) continue
        if ((await look(id))?.hasUnsent) {
          await infos.change(id, { isLost: true })
        }
      }
    },
    async remember(project) {
      await put(project)
      listChanged()
    },
    remove,
    removeIfSent,
  }
}

const CLOSING_MS = 5000

/**
 * Deletes what the server has too, and the whole database if nothing is left.
 * For accounts that are not signed in any more, which `isStill` finds out: it
 * can take a while, and they can come back. What stays is `unsent`, or `open`
 * in a window that is slow to close.
 */
export async function keepOnlyUnsent(
  copies: OfflineCopies,
  isStill: () => boolean = () => true
): Promise<"nothing" | "unsent" | "open"> {
  let left: "nothing" | "unsent" | "open" = "nothing"
  for (const { id } of await copies.storage.infos.list()) {
    if (!isStill()) return "open"
    if (await copies.removeIfSent(id, CLOSING_MS)) continue
    if ((await copies.look(id))?.hasUnsent) left = "unsent"
    else if (left === "nothing") left = "open"
  }
  if (left === "nothing" && isStill()) await deleteDatabase(copies.name)
  return left
}

/** Whether what is unsent can still be sent by opening the project. */
export const canSend = ({ hasUnsent, isLost, role }: CopiedProject) =>
  hasUnsent && !isLost && can(role, "edit")
