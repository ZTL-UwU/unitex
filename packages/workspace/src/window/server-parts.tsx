import {
  CannotOpen,
  ChangesStuck,
  ConnectionStatus,
  LostAccess,
  NeedsConnection,
  NotFilled,
  NotTaken,
  NotUploaded,
  OpeningProject,
  PageProblem,
  SyncEnded,
  storageProblemOf,
  useText,
  whyRefused,
  type Connection,
  type OwnChanges,
  type OpenProblemKind,
  type Person,
} from "@unitex/app-ui"
import { can } from "@unitex/server-api"
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"

import { fileNameOf, saveFile } from "../device-files.ts"
import type { SaveProblem } from "../document-session.ts"
import { textIn } from "../server/left-over.ts"
import { fillOnServer } from "../server/new-project.ts"
import type { PersonHere } from "../server/people.ts"
import type {
  ServerDocumentProblem,
  ServerHome,
  ServerSync,
  SyncState,
} from "../server/server-document.ts"
import { useStore } from "../store.ts"
import type { Workbench } from "../workbench.ts"
import { useSettled } from "./settled.ts"

/** Why there is no project to see, and what helps. */
export function ProblemPage({
  problem,
  server,
  onAllProjects,
  onReopen,
}: {
  problem: ServerDocumentProblem
  server: ServerHome | null
  onAllProjects: () => void
  onReopen: () => void
}) {
  const text = useText()
  const { type } = problem
  useEffect(() => {
    if (type !== "needs-connection") return
    addEventListener("online", onReopen)
    return () => removeEventListener("online", onReopen)
  }, [type, onReopen])

  switch (type) {
    case "needs-connection":
      return (
        <NeedsConnection onRetry={onReopen} onAllProjects={onAllProjects} />
      )
    case "no-access":
      return (
        <PageProblem
          title={text.serverProjectNotFound}
          detail={text.serverProjectNotFoundDetail(
            server?.copies.account.email ?? ""
          )}
          onAllProjects={onAllProjects}
        />
      )
    case "empty":
      return (
        <NotFilled
          canEdit={can(problem.project.role, "edit")}
          onStart={async (language) => {
            try {
              await fillOnServer(server!, problem.project, language)
              onReopen()
              return null
            } catch (error) {
              return whyRefused(error, text)
            }
          }}
          onAllProjects={onAllProjects}
        />
      )
    // Whoever shows this window sees it too, and asks them to sign in.
    case "signed-out":
      return <OpeningProject />
  }
  const kind = kindOf(problem)
  return (
    <CannotOpen
      problem={kind}
      storageProblem={
        problem.type === "storage" ? storageProblemOf(problem.error) : undefined
      }
      onAllProjects={onAllProjects}
      onReload={
        kind === "newer" || kind === "storage"
          ? () => location.reload()
          : undefined
      }
    />
  )
}

function kindOf({ type }: ServerDocumentProblem): OpenProblemKind {
  switch (type) {
    case "not-found":
    case "storage":
      return type
    case "newer-schema":
      return "newer"
    default:
      return "damaged"
  }
}

/** Whether the project is gone for this person, though it is still open. */
export const isLost = ({ end }: SyncState) =>
  end === "no-access" || end === "project-deleted"

/** In place of a project that someone lost while it was open. */
export function LostProject({
  sync,
  problem,
  onDownload,
  onAllProjects,
}: {
  sync: ServerSync
  /** What the download came to, if it was not complete. */
  problem: string | null
  onDownload: () => void
  onAllProjects: () => void
}) {
  const { hasUnsent } = useStore(sync)
  return (
    <LostAccess
      hasUnsent={hasUnsent}
      problem={problem}
      onDownload={onDownload}
      onDelete={() => void sync.discard().then(onAllProjects, console.warn)}
      onAllProjects={onAllProjects}
    />
  )
}

/** Whether there is a connection, for a project on a server. */
export const useIsOnline = (sync: ServerSync | null): boolean =>
  useStore<Partial<SyncState>>(sync ?? never).connection === "connected"

function connectionOf({
  connection,
  end,
  isSending,
  isReadOnly,
}: SyncState): Connection {
  // A notice says what is wrong then.
  if (end) return "online"
  if (connection === "offline") return "offline"
  if (connection === "connecting") return "reconnecting"
  return isSending && !isReadOnly ? "sending" : "online"
}

const useIsStored = ({ document }: Workbench) =>
  useSyncExternalStore(document.subscribe, document.getSaveProblem) === null

function changesOf(
  { isReadOnly, hasUnsent }: SyncState,
  isStored: boolean
): OwnChanges {
  if (isReadOnly && !hasUnsent) return "none"
  if (isReadOnly) return isStored ? "not-taken" : "only-in-window"
  return isStored ? "kept" : "not-stored"
}

/** For the top bar. */
export function SyncStatus({
  workbench,
  sync,
}: {
  workbench: Workbench
  sync: ServerSync
}) {
  const state = useStore(sync)
  const isStored = useIsStored(workbench)
  return (
    <ConnectionStatus
      connection={useSettled(connectionOf(state))}
      changes={changesOf(state, isStored)}
    />
  )
}

/** Who else is there, as the screens show them. */
export function usePeople({
  people,
  document: { project },
}: Workbench): readonly Person[] {
  const here = useStore<{ people: readonly PersonHere[] }>(people ?? nobody)
  // A file that is not here can have been deleted, or be on its way.
  return here.people.map(({ file, ...person }) => {
    const { id, path } = (file && project.file(file)) || {}
    return { ...person, file: id && path ? { id, path } : null }
  })
}
const noPeople = { people: [] }
const nobody = { getState: () => noPeople, subscribe: () => () => {} }

function StuckNotice({ sync, name }: { sync: ServerSync; name: string }) {
  const text = useText()
  const [hasFailed, setFailed] = useState(false)
  const read = () => {
    const waiting = sync.getWaiting()
    return waiting ? textIn(waiting) : ""
  }
  return (
    <ChangesStuck
      problem={hasFailed ? text.stuckNotDiscarded : null}
      onDownload={
        read()
          ? () =>
              saveFile(
                `${fileNameOf(text.stuckFile(name))}.txt`,
                // More can be waiting than when this was drawn.
                new TextEncoder().encode(read()),
                "text/plain"
              )
          : undefined
      }
      onDiscard={async () => {
        setFailed(false)
        setFailed(!(await sync.dropStuck()))
      }}
    />
  )
}

/** What is wrong with the sync, over the window. */
export function SyncNotice({
  workbench,
  sync,
  onDownload,
}: {
  workbench: Workbench
  sync: ServerSync
  onDownload: () => void
}): ReactNode {
  const text = useText()
  const { connection, end, hasUnsent, isReadOnly, isStuck, name } =
    useStore(sync)
  const { uploadProblems } = useStore(sync.files)
  const isStored = useIsStored(workbench)
  if (end === "refused" || end === "too-large") {
    return (
      <SyncEnded
        reason={end}
        isStored={isStored}
        onDownload={onDownload}
        onRetry={sync.retry}
      />
    )
  }
  if (isStuck) return <StuckNotice sync={sync} name={name} />
  if (isReadOnly && hasUnsent && connection === "connected") {
    return (
      <NotTaken
        onDownload={onDownload}
        onDiscard={() => void sync.discard().catch(console.warn)}
      />
    )
  }
  const [first] = uploadProblems
  if (!first) return null
  const refused = new Set<string>(uploadProblems.map(({ hash }) => hash))
  const paths = workbench.document.project.view.files.flatMap((file) =>
    file.kind === "binary" && refused.has(file.blob.hash) ? [file.path] : []
  )
  if (paths.length === 0) return null
  return (
    <NotUploaded
      paths={paths}
      why={whyRefused(first.error, text)}
      onRetry={sync.retry}
    />
  )
}

/** Only edits that the server does not have can be lost. */
export function useSaveProblem(
  problem: SaveProblem | null,
  sync: ServerSync | null
): SaveProblem | "on-server" | null {
  const isSafe = useStore<Partial<SyncState>>(sync ?? never).hasUnsent === false
  return problem && isSafe ? "on-server" : problem
}
const nothing: Partial<SyncState> = {}
const never = { getState: () => nothing, subscribe: () => () => {} }
