import type { DocumentSession } from "@unitex/workspace"
import type { ServerDocument } from "@unitex/workspace/server"

import type { FolderDocument } from "./folder-sync.ts"

/**
 * An open project as `syncFolder` sees it. For a project of this computer,
 * stored means in the app.
 *
 * For one of a server, it means in its offline copy or confirmed by the server.
 * In both cases, opening the project again brings the text back. If only the
 * server has it and the project opens without a connection, the folder can get
 * an older text for a while. Nothing is lost by that, because the server still
 * has the newer one.
 *
 * Once the copy was deleted, such as after signing out, nothing is written any
 * more. What the window still shows is not the project.
 */
export function folderDocument(
  document: DocumentSession | ServerDocument
): FolderDocument {
  if (!("sync" in document)) return document
  const { project, sync } = document
  return {
    project,
    isReadOnly: () => sync.getState().isReadOnly,
    getSaveProblem() {
      const { isDeleted, hasUnsent } = sync.getState()
      if (isDeleted) return "failed"
      return hasUnsent ? document.getSaveProblem() : null
    },
    async save() {
      const isStored = (await document.save()) || !(await sync.checkUnsent())
      return isStored && !sync.getState().isDeleted
    },
    subscribe(listener) {
      const stops = [document.subscribe(listener), sync.subscribe(listener)]
      return () => stops.forEach((stop) => stop())
    },
  }
}
