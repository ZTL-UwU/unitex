import type {
  HistoryData,
  RestoreAnswer,
  RestoreRequest,
  WrittenMeanwhile,
} from "@unitex/app-ui"
import type { openHistory, ProjectHistory } from "@unitex/history"
import type {
  Project,
  ProjectFile,
  VersionId,
  NamedVersion,
  HistoryPart,
} from "@unitex/project-model"
import {
  ApiError,
  decodeHistoryParts,
  type Client,
  type HistoryPartsAnswer,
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

export class AccessChanged extends Error {}

/**
 * Checks for changes on an interval while the tab is visible, skips ticks
 * while hidden, and checks once immediately when the tab becomes visible again.
 */
export function startHistoryPolling(
  onCheck: () => void,
  intervalMs = 10_000,
  target: Pick<
    Document,
    "hidden" | "addEventListener" | "removeEventListener"
  > | null = typeof document === "undefined" ? null : document
) {
  const timer = setInterval(() => {
    if (!target || !target.hidden) onCheck()
  }, intervalMs)
  const onVisibility = () => {
    if (target && !target.hidden) onCheck()
  }
  target?.addEventListener("visibilitychange", onVisibility)
  return () => {
    clearInterval(timer)
    target?.removeEventListener("visibilitychange", onVisibility)
  }
}

const sameVersions = (a: readonly NamedVersion[], b: readonly NamedVersion[]) =>
  JSON.stringify(a) === JSON.stringify(b)

/**
 * Loads the summary and parts together in one request. A fold can cut off a
 * streamed response or finish before an incremental request; then ask again.
 */
export async function readParts(
  client: Client,
  project: Workbench["id"],
  readOnly: boolean,
  previous:
    | { latest: number; folded: number; versions: readonly NamedVersion[] }
    | undefined,
  closed: () => boolean
) {
  const checkAccess = (summary: Summary) => {
    if ((summary.completeSince === null) !== readOnly) throw new AccessChanged()
  }
  // Viewers always receive the whole folded history from `getHistoryParts`, so
  // when already open, do a cheap summary check first before asking again.
  if (readOnly && previous) {
    const summary = await client.getHistory({ params: { project } })
    if (closed()) return
    checkAccess(summary)
    if (
      previous.latest === summary.latest &&
      sameVersions(previous.versions, summary.versions)
    )
      return
  }
  let after = previous && !readOnly ? previous.latest : 0
  for (let attempt = 1; attempt <= 3 && !closed(); attempt++) {
    let answer: HistoryPartsAnswer
    try {
      answer = decodeHistoryParts(
        await client.getHistoryParts({ params: { project, after } })
      )
    } catch (error) {
      if (error instanceof ApiError || attempt === 3) throw error
      if (after > 0) after = 0
      continue
    }
    if (closed()) return
    const { summary, parts } = answer
    checkAccess(summary)
    const folded = summary.completeSince?.seq ?? 0
    if (after > 0 && previous && previous.folded !== folded) {
      after = 0
      continue
    }
    if (
      previous &&
      previous.folded === folded &&
      previous.latest === summary.latest &&
      sameVersions(previous.versions, summary.versions)
    )
      return
    return { parts, summary, after }
  }
  if (!closed()) throw new Error("History changed during loading")
  return undefined
}

/** Yield between complete windows. Warming the sittings in each batch keeps
 * the initial render from having to compare the entire year in one turn.
 * Viewers never show sittings, so `withSittings` skips them. */
export async function openInBatches(
  parts: HistoryPart[],
  completeSince: number,
  closed: () => boolean,
  withSittings = true,
  modulePromise: Promise<{
    openHistory: typeof openHistory
  }> = import("@unitex/history")
) {
  const { openHistory } = await modulePromise
  if (closed()) return
  const history = openHistory([], { completeSince })
  for (let start = 0; start < parts.length;) {
    let end = Math.min(parts.length, start + 160)
    while (end < parts.length && parts[end]!.seq === parts[end - 1]!.seq) end++
    history.add(parts.slice(start, end))
    if (withSittings) history.sittings()
    start = end
    if (start < parts.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      if (closed()) return
    }
  }
  return history
}

export function historyReader(
  { id: project, storage, document }: Workbench,
  client: Client | undefined,
  readOnly: boolean
) {
  let history: ProjectHistory | undefined
  let folded = 0
  let versions: readonly NamedVersion[] = []
  return async (closed: () => boolean) => {
    // Load the history engine in parallel with the network or storage request.
    const modulePromise = !history ? import("@unitex/history") : undefined
    modulePromise?.catch(() => {})
    let parts: HistoryPart[]
    let summary: Summary | undefined
    let completeSince: number
    let after = history?.latest ?? 0
    if (client) {
      const result = await readParts(
        client,
        project,
        readOnly,
        history && { latest: history.latest, folded, versions },
        closed
      )
      if (!result || closed()) return
      ;({ parts, summary, after } = result)
      completeSince = summary.completeSince?.seq ?? 0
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
        sameVersions(versions, stored.versions)
      )
        return
      ;({ parts, versions, completeSince } = stored)
    }
    if (closed()) return
    folded = completeSince
    if (!history || !after) {
      history = await openInBatches(
        parts,
        completeSince,
        closed,
        !readOnly,
        modulePromise
      )
      if (!history || closed()) return
    } else history.add(parts)
    const model = history
    const data: HistoryData = {
      earliest: model.earliest,
      latest: model.latest,
      versions,
      people: summary ? peopleOf(summary) : [],
      lastVisit: summary?.lastVisit
        ? { ...summary.lastVisit, changedBy: summary.changedBy }
        : null,
      sittings: readOnly ? [] : model.sittings(),
      files: model.files(),
      wordings: (comparison, id) => model.wordings(comparison, id),
      canRevert: (comparison, ids) => model.canRevert(comparison, ids),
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
  const snapshot = (file: ProjectFile) => ({
    path: file.path,
    text: project.textOf(file.id) ?? "",
    hash: file.kind === "binary" ? file.blob.hash : null,
  })
  const before = new Map(
    project.view.files.map((file) => [file.id, snapshot(file)])
  )
  let pending = 0
  let closed = false
  const unwatch = project.onChange(({ texts, view }) => {
    const changed = view
      ? new Set([
          ...before.keys(),
          ...project.view.files.map((file) => file.id),
        ])
      : texts
    for (const file of changed) {
      const old = before.get(file)
      const current = project.file(file)
      const next = current && snapshot(current)
      if (next) before.set(file, next)
      else before.delete(file)
      const path = next?.path ?? old?.path
      if (!path) continue
      const note = (kind: WrittenMeanwhile["kind"], text = "") => {
        const last = written.at(-1)
        const continued =
          kind === "written" && last?.file === file && last.kind === kind
        written = [
          ...(continued ? written.slice(0, -1) : written),
          {
            author: null,
            file,
            path,
            kind,
            text: continued ? last.text + text : text,
          },
        ]
      }
      if (!next) note("deleted")
      else if (!old) note("added", next.text)
      else if (old.path !== next.path) note("renamed", old.path)
      else if (old.hash !== next.hash) note("replaced")
      else if (old.text !== next.text) {
        const was = old.text,
          now = next.text
        let start = 0
        while (start < now.length && was[start] === now[start]) start++
        let end = 0
        while (
          end < Math.min(was.length, now.length) - start &&
          was[was.length - end - 1] === now[now.length - end - 1]
        )
          end++
        const inserted = now.slice(start, now.length - end)
        if (inserted) note("written", inserted)
        else note("removed", was.slice(start, was.length - end))
      }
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
      // Files that stay as they are may change all the time.
      const concerned = (all: readonly WrittenMeanwhile[]) =>
        all.filter(({ file }) => request.files.has(file))
      const seen = concerned(request.seen)
      const unseen = () => {
        const now = concerned(written)
        return now.length !== seen.length || now.some((it, i) => seen[i] !== it)
      }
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
