import type { Bytes, ExportedFile, ProjectPath } from "@unitex/project-model"
import * as Y from "yjs"

/**
 * Takes out of a document what builds on edits that it does not have. Yjs
 * keeps that aside, and shows it to nobody.
 */
export function takePending({ store }: Y.Doc): Uint8Array | null {
  const updates = [store.pendingStructs?.update, store.pendingDs]
    .filter((update) => !!update)
    .map((update) => Y.convertUpdateFormatV2ToV1(update!))
  store.pendingStructs = null
  store.pendingDs = null
  return updates.length > 0 ? Y.mergeUpdates(updates) : null
}

/**
 * What someone typed in edits that cannot be added to the project. Where it
 * belongs is not known, so each place gets a line.
 */
export function textIn(update: Uint8Array): string {
  const { structs, ds } = Y.decodeUpdate(update)
  let text = ""
  let last: Y.ID | null = null
  for (const struct of structs) {
    if (!(struct instanceof Y.Item)) continue
    const { content, id, origin, length } = struct
    if (!(content instanceof Y.ContentString)) continue
    const deleted = ds.clients.get(id.client) ?? []
    const isThere = (clock: number) =>
      !deleted.some((it) => clock >= it.clock && clock < it.clock + it.len)
    const typed = content.str
      .split("")
      .filter((_, i) => isThere(id.clock + i))
      .join("")
    if (text && typed && !Y.compareIDs(origin, last)) text += "\n"
    text += typed
    last = Y.createID(id.client, id.clock + length - 1)
  }
  return text
}

/** Adds that text to a download, which would lack it without a word. */
export function withLeftOver(
  files: ExportedFile[],
  update: Uint8Array | null
): ExportedFile[] {
  const text = update && textIn(update)
  if (!text) return files
  const taken = new Set(files.map(({ path }) => path.toLowerCase()))
  let path = "changes-not-added.txt"
  for (let i = 2; taken.has(path); i++) path = `changes-not-added-${i}.txt`
  const bytes = new TextEncoder().encode(text) as Bytes
  return [...files, { path: path as ProjectPath, bytes, kind: "text" }]
}
