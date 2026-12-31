import {
  HistoryScreen,
  startingRange,
  useText,
  type HistoryRange,
  type HistoryStatus,
  type HistoryScreenProps,
  type WrittenMeanwhile,
} from "@unitex/app-ui"
import { colourLines } from "@unitex/editor"
import type { Moment, ProjectHistory } from "@unitex/history"
import {
  type ProjectId,
  TooManyVersionsError,
  type VersionId,
} from "@unitex/project-model"
import { ApiError, type ProjectHistory as Summary } from "@unitex/server-api"
import { useCallback, useEffect, useRef, useState } from "react"

import { openLink, type Workbench } from "../workbench.ts"
import type { ServerHome } from "../server/server-document.ts"
import { createPastBuilds, type PastBuilds } from "../past/builds.ts"
import { BinaryView } from "./binary-view.tsx"
import {
  AccessChanged,
  historyEdits,
  historyReader,
  nameVersion,
  peopleOf,
  startHistoryPolling,
  watchRestore,
} from "./history.ts"
import { createPagesHub, HistoryPages } from "./history-pages.tsx"
import { usePeople } from "./server-parts.tsx"

/**
 * Who else changed the project since the last visit, for `HistoryButton`. It
 * asks once for each account, and again only if there was no answer.
 */
export function useChangesSince(
  /** Null while nobody can be asked, or nobody wants to know. */
  server: ServerHome | null,
  { id: project }: Workbench
) {
  const [answer, setAnswer] = useState<{
    server: ServerHome
    project: ProjectId
    summary: Summary
  }>()
  const isOwn = answer?.server === server && answer?.project === project
  const summary = isOwn ? answer.summary : null
  const isWanted = server !== null && !summary
  useEffect(() => {
    if (!isWanted) return
    let closed = false
    server.client.getHistory({ params: { project } }).then(
      (summary) => {
        if (!closed) setAnswer({ server, project, summary })
      },
      () => {}
    )
    return () => {
      closed = true
    }
  }, [isWanted, server, project])
  if (!server || !summary?.lastVisit) return undefined
  return {
    people: peopleOf(summary).filter(
      ({ id }) =>
        id !== server.copies.account.id &&
        summary.changedBy.some((other) => id === other)
    ),
    since: new Date(summary.lastVisit.at),
  }
}

export async function versionAction(
  action: () => Promise<unknown>,
  failure: string
) {
  try {
    await action()
    return null
  } catch (error) {
    return error instanceof TooManyVersionsError ||
      (error instanceof ApiError && error.code === "too-large")
      ? "There is no room for another tag."
      : failure
  }
}

export function ProjectHistoryWindow({
  server,
  workbench,
  projectName,
  access,
  onClose,
  onOpenFile,
  online,
}: Pick<
  HistoryScreenProps,
  "projectName" | "access" | "onClose" | "onOpenFile"
> & {
  server?: ServerHome
  workbench: Workbench
  online: boolean
}) {
  const {
    document: { project },
    compile,
    id,
    storage,
    sync,
  } = workbench
  const client = server?.client
  const text = useText()
  const people = usePeople(workbench)
  const [status, setStatus] = useState<HistoryStatus>({ type: "loading" })
  const [round, retry] = useState(0)
  const [meanwhile, setMeanwhile] = useState<WrittenMeanwhile[]>([])
  const watching = useRef<ReturnType<typeof watchRestore> | null>(null)
  const edits = useRef<ReturnType<typeof historyEdits> | null>(null)
  const model = useRef<ProjectHistory | null>(null)
  const refresh = useRef(() => {})
  const mayEdit = () =>
    !workbench.isReadOnly() &&
    (!sync || sync.getState().connection === "connected")

  useEffect(() => {
    const actions = historyEdits(
      project,
      () =>
        !workbench.isReadOnly() &&
        (!sync || sync.getState().connection === "connected")
    )
    edits.current = actions
    return () => {
      edits.current = null
      actions.close()
      watching.current?.stop()
    }
  }, [project, workbench, sync])

  useEffect(() => {
    const connected = () => !sync || sync.getState().connection === "connected"
    let failed = false
    let closed = false
    let busy = false
    let pending = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = historyReader(workbench, client, access === "read")
    const schedule = () => {
      if (closed || failed || timer || !connected()) return
      timer = setTimeout(() => {
        timer = undefined
        void load()
      }, 500)
    }
    async function load() {
      if (failed || !connected()) return
      if (busy) {
        pending = true
        return
      }
      busy = true
      try {
        const result = await read(() => closed)
        if (!result || closed) return
        const { model: next, data: history } = result
        model.current = next
        setStatus((previous) => {
          const start = startingRange(history, access) ?? { from: 0, to: null }
          const range = previous.type === "ready" ? previous.range : start
          const shown = previous.type === "ready" ? previous.shown : null
          return { type: "ready", history, range: { ...range }, shown }
        })
      } catch (error) {
        if (closed) return
        const denied =
          error instanceof AccessChanged ||
          (error instanceof ApiError && [401, 403, 404].includes(error.status))
        if (denied) void sync?.refresh().catch(console.warn)
        else if (model.current || !connected()) return
        failed = true
        model.current = null
        stopPolling()
        clearTimeout(timer)
        setStatus({
          type: "failed",
          onRetry: () => {
            setStatus({ type: "loading" })
            retry((n) => n + 1)
          },
        })
      } finally {
        busy = false
        if (pending) {
          pending = false
          schedule()
        }
      }
    }
    refresh.current = schedule
    const stop = project.onChange(schedule)
    let wasOnline = connected()
    let unsent = sync?.getState().hasUnsent
    const stopSync = sync?.subscribe(() => {
      const next = sync.getState().hasUnsent
      if ((!wasOnline && connected()) || (unsent && !next)) schedule()
      wasOnline = connected()
      unsent = next
    })
    // Giving a moment a name in another window makes no document edit.
    const stopPolling = startHistoryPolling(schedule)
    void load()
    return () => {
      closed = true
      clearTimeout(timer)
      stopPolling()
      stop()
      stopSync?.()
      model.current = null
    }
  }, [workbench, client, sync, project, access, round])

  useEffect(() => {
    if (status.type !== "ready" || status.shown?.range === status.range) return
    const { range, history } = status
    if (!startingRange(history, access)) return
    const timer = setTimeout(() => {
      const current = model.current
      if (!current) return
      const comparison = current.compare(range.from, range.to ?? history.latest)
      setStatus((previous) =>
        previous === status
          ? { ...status, shown: { range, comparison } }
          : previous
      )
    }, 0)
    return () => clearTimeout(timer)
  }, [status, access])

  // Moments that people can choose here, for a state that does not build.
  const known = status.type === "ready" ? status.history : null
  const moments = useRef<readonly Moment[]>([])
  useEffect(() => {
    if (!known) return
    const named = known.versions.map(({ seq }) => seq)
    const all =
      access === "read"
        ? named
        : [...named, ...known.sittings.flatMap(({ from, to }) => [from, to])]
    moments.current = [...new Set([...all, known.latest])]
  }, [known, access])
  const [hub] = useState(createPagesHub)
  const [builds, setBuilds] = useState<PastBuilds | null>(null)
  useEffect(() => {
    const builds = createPastBuilds({
      loan: compile.lend(),
      blobs: storage.blobs,
      history: () => model.current,
      around: (moment) =>
        moments.current.toSorted(
          (a, b) => Math.abs(a - moment) - Math.abs(b - moment) || a - b
        ),
      files: sync?.files ?? null,
      previewOptions: (moment) => ({
        onMarkClick: (change) => hub.tell.onChoose(change),
        onScroll: (top) => hub.tell.onScroll(moment, top),
        onOpenLink: openLink,
      }),
    })
    setBuilds(builds)
    return () => builds.close()
  }, [compile, storage, sync, hub])
  const compare = useCallback(
    (from: Moment, to: Moment) => model.current?.compare(from, to) ?? null,
    []
  )

  const changeRange = (range: HistoryRange) =>
    setStatus((previous) =>
      previous.type === "ready" ? { ...previous, range } : previous
    )
  const change = async (action: () => Promise<unknown>) => {
    if (!mayEdit()) return text.notDone
    const problem = await versionAction(action, text.notDone)
    if (!problem) refresh.current()
    return problem
  }
  return (
    <HistoryScreen
      projectName={projectName}
      offline={!online}
      status={online || status.type === "ready" ? status : { type: "offline" }}
      access={access}
      me={server?.copies.account.id ?? null}
      present={
        access === "edit"
          ? people.filter(
              (person) =>
                !person.isReader && person.id !== server?.copies.account.id
            )
          : []
      }
      onClose={onClose}
      onOpenFile={onOpenFile}
      onRangeChange={changeRange}
      colourLines={colourLines}
      renderPicture={(file, side) => {
        const blob = file[side]
        return (
          blob && (
            <BinaryView
              isFlush
              file={{
                kind: "binary",
                id: file.id,
                path: side === "before" ? (file.was ?? file.path) : file.path,
                blob,
              }}
              blobs={storage.blobs}
              sync={sync}
            />
          )
        )
      }}
      renderPages={(pages) =>
        builds && <HistoryPages {...pages} {...{ builds, hub, compare }} />
      }
      onNameVersion={(name, seq) =>
        change(() => nameVersion(workbench, client, name, seq))
      }
      onRenameVersion={(version, name) =>
        change(() =>
          client
            ? client.renameVersion({
                params: { project: id, version: version as VersionId },
                body: { name },
              })
            : storage.documents.renameVersion(id, version as VersionId, name)
        )
      }
      onDeleteVersion={(version) =>
        change(() =>
          client
            ? client.deleteVersion({
                params: { project: id, version: version as VersionId },
              })
            : storage.documents.deleteVersion(id, version as VersionId)
        )
      }
      onRevert={(comparison, changes) => {
        const current = model.current
        if (!mayEdit() || !current || !edits.current)
          return { ok: false, reason: "changed-since" }
        return edits.current.edit(() =>
          current.revert(project, comparison, changes)
        )
      }}
      meanwhile={meanwhile}
      onRestoreDialog={(open) => {
        watching.current?.stop()
        watching.current = open ? watchRestore(project, setMeanwhile) : null
      }}
      onRestore={(request) => {
        const dialog = watching.current
        if (!mayEdit() || !dialog) return { ok: false, reason: "failed" }
        return dialog.restore(
          request,
          () => nameVersion(workbench, client, "Before restoring", null),
          (before) => {
            refresh.current()
            const current = model.current
            if (!current || !edits.current || !mayEdit())
              return { ok: false, reason: "failed" }
            const answer = edits.current.edit(() =>
              current.restore(project, request.moment, request.files)
            )
            return answer.ok
              ? { ...answer, before }
              : { ...answer, reason: "refused" }
          }
        )
      }}
    />
  )
}
