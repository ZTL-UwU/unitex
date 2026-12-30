import type {
  HistoryData,
  RestoreAnswer,
  RestoreRequest,
  WrittenMeanwhile,
} from "@unitex/app-ui"
import type { ProjectHistory } from "@unitex/history"
import {
  decodeParts,
  type Project,
  type VersionId,
  type NamedVersion,
  type HistoryPart,
} from "@unitex/project-model"
import {
  ApiError,
  type Client,
  type ProjectHistory as Summary,
} from "@unitex/server-api"
import { cursorColors } from "@unitex/ui/lib/cursor-colors"
import * as Y from "yjs"

import type { Workbench } from "../workbench.ts"
import type { ServerSync } from "../server/server-document.ts"

export const peopleOf = (summary: Summary) =>
  summary.people.map((person, i) => ({
    ...person,
    color: cursorColors[i % cursorColors.length]!,
  }))

/** A fold during a streamed answer can cut it off, including inside a part. */
export async function readParts(read: () => Promise<Uint8Array>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return decodeParts(await read())
    } catch (error) {
      if (attempt >= 3 || error instanceof ApiError) throw error
    }
  }
}

/** Yield between complete windows. Warming the sittings in each batch keeps
 * the initial render from having to compare the entire year in one turn. */
export async function openInBatches(
  parts: HistoryPart[],
  completeSince: number,
  closed: () => boolean
) {
  const { openHistory } = await import("@unitex/history")
  if (closed()) return
  const history = openHistory([], { completeSince })
  for (let start = 0; start < parts.length;) {
    let end = Math.min(parts.length, start + 160)
    while (end < parts.length && parts[end]!.seq === parts[end - 1]!.seq) end++
    history.add(parts.slice(start, end))
    history.sittings()
    start = end
    if (start < parts.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      if (closed()) return
    }
  }
  return history
}

export function historyReader(
  { id: project, storage, document, sync }: Workbench,
  client: Client | undefined,
  readOnly: boolean
) {
  let history: ProjectHistory | undefined
  let folded = 0
  let versions: readonly NamedVersion[] = []
  return async (closed: () => boolean) => {
    let parts: HistoryPart[]
    let summary: Summary | undefined
    let completeSince: number
    let after = history?.latest ?? 0
    if (client) {
      summary = await client.getHistory({ params: { project } })
      if (closed()) return
      if ((summary.completeSince === null) !== readOnly) {
        await sync?.refresh()
        throw new Error("Access changed")
      }
      completeSince = summary.completeSince?.seq ?? 0
      if (
        history &&
        folded === completeSince &&
        after === summary.latest &&
        JSON.stringify(versions) === JSON.stringify(summary.versions)
      )
        return
      if (folded !== completeSince || readOnly) after = 0
      parts = await readParts(() =>
        client.getHistoryParts({ params: { project, after } })
      )
      versions = summary.versions
    } else {
      if (!(await document.save())) throw new Error("Not saved")
      let stored = await storage.documents.loadHistory(project, after)
      if (after && folded !== stored.completeSince) {
        after = 0
        stored = await storage.documents.loadHistory(project)
      }
      if (
        history &&
        stored.parts.length === 0 &&
        folded === stored.completeSince &&
        JSON.stringify(versions) === JSON.stringify(stored.versions)
      )
        return
      ;({ parts, versions, completeSince } = stored)
    }
    if (closed()) return
    folded = completeSince
    if (!history || !after) {
      history = await openInBatches(parts, completeSince, closed)
      if (!history || closed()) return
    } else history.add(parts)
    const model = history
    const data: HistoryData = {
      earliest: model.earliest,
      latest: model.latest,
      completeSince: model.completeSince,
      versions,
      people: summary ? peopleOf(summary) : [],
      lastVisit: summary?.lastVisit
        ? { ...summary.lastVisit, changedBy: summary.changedBy }
        : null,
      sittings: readOnly ? [] : model.sittings(),
      files: model.files(),
      get deletedPassages() {
        return readOnly ? [] : model.deletedPassages()
      },
      search: (q) => model.search(q),
      wordings: (comparison, id) => model.wordings(comparison, id),
      restorePlan: (moment) => model.restorePlan(moment),
      missingAfter: (moment, files) => model.missingAfter(moment, files),
    }
    return { model, data }
  }
}

async function waitForSave(sync: ServerSync) {
  await new Promise<void>((resolve, reject) => {
    const stop = sync.subscribe(check)
    const timer = setTimeout(() => finish(false), 15000)
    function finish(saved: boolean) {
      clearTimeout(timer)
      stop()
      if (saved) resolve()
      else reject(new Error("Changes not sent"))
    }
    function check() {
      const state = sync.getState()
      if (
        state.end ||
        state.isReadOnly ||
        state.connection !== "connected" ||
        state.isStuck
      )
        finish(false)
      else if (!state.hasUnsent) finish(true)
    }
    check()
  })
  if (await sync.checkUnsent()) throw new Error("Changes not sent")
}

export async function nameVersion(
  { sync, id: project, document, storage }: Workbench,
  client: Client | undefined,
  name: string,
  seq: number | null
) {
  const version = crypto.randomUUID() as VersionId
  if (sync && client) {
    await waitForSave(sync)
    return client.nameVersion({
      params: { project, version },
      body: { name, seq },
    })
  }
  if (!(await document.save())) throw new Error("Not saved")
  return storage.documents.nameVersion(project, { id: version, name, seq })
}

/** Each undo belongs to one transaction, even across files. */
export function historyEdits(project: Project, canEdit: () => boolean) {
  const managers = new Set<Y.UndoManager>()
  function release(manager: Y.UndoManager) {
    manager.clear()
    manager.destroy()
    managers.delete(manager)
  }
  function edit<T extends { ok: boolean }>(apply: () => T) {
    const origin = {}
    const manager = new Y.UndoManager(project.doc, {
      trackedOrigins: new Set([origin]),
    })
    managers.add(manager)
    const result = project.doc.transact(apply, origin)
    if (!result.ok) release(manager)
    return {
      ...result,
      undo() {
        if (!canEdit() || !managers.has(manager)) return
        manager.undo()
        release(manager)
      },
    }
  }
  return { edit, close: () => managers.forEach(release) }
}

/** Watch the live document, even during the round trip that names it. */
export function watchRestore(
  project: Project,
  show: (all: WrittenMeanwhile[]) => void
) {
  let written: WrittenMeanwhile[] = []
  const before = new Map(
    project.view.files.map((file) => [file.id, project.textOf(file.id)])
  )
  let pending = 0
  let closed = false
  const unwatch = project.onChange(({ texts, view }) => {
    const changed = new Set(texts)
    if (view)
      for (const file of project.view.files)
        if (!before.has(file.id)) changed.add(file.id)
    for (const file of changed) {
      const current = project.file(file)
      if (!current) continue
      const was = before.get(file) ?? ""
      const now = project.textOf(file) ?? ""
      before.set(file, now)
      let start = 0
      while (start < now.length && was[start] === now[start]) start++
      let end = 0
      while (
        end < Math.min(was.length, now.length) - start &&
        was[was.length - end - 1] === now[now.length - end - 1]
      )
        end++
      const last = written.at(-1)
      const continued = last?.file === file
      const text =
        (continued ? last.text : "") + now.slice(start, now.length - end)
      written = [
        ...(continued ? written.slice(0, -1) : written),
        { author: null, file, path: current.path, text },
      ]
    }
    if (!closed) show(written)
  })
  show(written)
  return {
    stop() {
      closed = true
      if (!pending) unwatch()
    },
    async restore(
      request: RestoreRequest,
      save: () => Promise<NamedVersion>,
      apply: (seq: number) => RestoreAnswer
    ): Promise<RestoreAnswer> {
      const unseen = () =>
        written.length !== request.seen.length ||
        written.some((item, i) => request.seen[i] !== item)
      if (unseen()) return { ok: false, reason: "written-meanwhile" }
      pending++
      try {
        const before = await save()
        if (unseen()) return { ok: false, reason: "written-meanwhile" }
        return apply(before.seq)
      } catch {
        return { ok: false, reason: "failed" }
      } finally {
        pending--
        if (closed && !pending) unwatch()
      }
    },
  }
}
