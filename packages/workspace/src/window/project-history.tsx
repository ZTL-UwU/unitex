import {
  HistoryNotice,
  HistoryScreen,
  startingRange,
  useText,
  type HistoryRange,
  type HistoryStatus,
  type HistoryScreenProps,
  type WrittenMeanwhile,
} from "@unitex/app-ui"
import { colourLines } from "@unitex/editor"
import type { ProjectHistory } from "@unitex/history"
import { TooManyVersionsError, type VersionId } from "@unitex/project-model"
import { ApiError, type ProjectHistory as Summary } from "@unitex/server-api"
import { useEffect, useRef, useState } from "react"

import type { Workbench } from "../workbench.ts"
import type { ServerHome } from "../server/server-document.ts"
import { BinaryView } from "./binary-view.tsx"
import {
  historyEdits,
  historyReader,
  nameVersion,
  peopleOf,
  watchRestore,
} from "./history.ts"
import { usePeople } from "./server-parts.tsx"

export function ChangesSince({
  server,
  workbench,
  onOpen,
  onDismiss,
  layout,
}: {
  server: ServerHome
  workbench: Workbench
  onOpen: () => void
  onDismiss: () => void
  layout: "button" | "bar"
}) {
  const [summary, setSummary] = useState<Summary>()
  const { id: project } = workbench
  useEffect(() => {
    let closed = false
    server.client.getHistory({ params: { project } }).then(
      (answer) => {
        if (!closed) setSummary(answer)
      },
      () => {}
    )
    return () => {
      closed = true
    }
  }, [server, project])
  if (!summary?.lastVisit) return null
  const people = peopleOf(summary).filter(
    ({ id }) =>
      id !== server.copies.account.id &&
      summary.changedBy.some((other) => id === other)
  )
  return (
    <HistoryNotice
      layout={layout}
      people={people}
      since={new Date(summary.lastVisit.at)}
      onOpen={onOpen}
      onDismiss={onDismiss}
    />
  )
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
      ? "There is no room for another version."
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
    const actions = historyEdits(project, () => !workbench.isReadOnly())
    edits.current = actions
    return () => {
      edits.current = null
      actions.close()
      watching.current?.stop()
    }
  }, [project, workbench])

  useEffect(() => {
    if (!online) return
    let closed = false
    let busy = false
    let pending = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = historyReader(workbench, client, access === "read")
    const schedule = () => {
      if (closed || timer) return
      timer = setTimeout(() => {
        timer = undefined
        void load()
      }, 500)
    }
    async function load() {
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
        if (error instanceof ApiError && [401, 403, 404].includes(error.status))
          void sync?.refresh().catch(console.warn)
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
    void load()
    const stop = project.onChange(schedule)
    let unsent = sync?.getState().hasUnsent
    const stopSync = sync?.subscribe(() => {
      const next = sync.getState().hasUnsent
      if (unsent && !next) schedule()
      unsent = next
    })
    // Giving a moment a name in another window makes no document edit.
    const check = setInterval(schedule, 10000)
    return () => {
      closed = true
      clearTimeout(timer)
      clearInterval(check)
      stop()
      stopSync?.()
      model.current = null
    }
  }, [workbench, client, sync, project, access, online, round])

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
      status={online ? status : { type: "offline" }}
      access={access}
      me={server?.copies.account.id ?? null}
      othersHere={people
        .filter((person) => !person.isReader)
        .map((person) => person.id)}
      onClose={onClose}
      onOpenFile={onOpenFile}
      onRangeChange={changeRange}
      colourLines={colourLines}
      renderPicture={(file, side) => {
        const blob = file[side]
        return (
          blob && (
            <BinaryView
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
      onRevert={(comparison, change) => {
        const current = model.current
        if (!mayEdit() || !current || !edits.current)
          return { ok: false, reason: "changed-since" }
        return edits.current.edit(() =>
          current.revert(project, comparison, change)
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
