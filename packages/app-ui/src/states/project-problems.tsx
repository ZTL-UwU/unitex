import { Button } from "@unitex/ui/components/button"
import { Spinner } from "@unitex/ui/components/spinner"
import {
  CircleAlertIcon,
  CircleXIcon,
  FolderXIcon,
  SaveOffIcon,
  Trash2Icon,
} from "lucide-react"

import { useText } from "../text.ts"
import { Message } from "./message.tsx"

export type OpenProblemKind =
  | "not-found"
  | "damaged"
  | "newer"
  | "storage"
  | "insecure"
  | "address"
  | "crashed"

/** Takes the place of a project, or of the whole app. */
export function CannotOpen({
  problem,
  onAllProjects,
  onReload,
}: {
  problem: OpenProblemKind
  onAllProjects?: () => void
  onReload?: () => void
}) {
  const text = useText()
  const [title, detail] = {
    "not-found": [text.projectNotFound, text.projectNotFoundDetail],
    damaged: [text.projectDamaged, text.projectDamagedDetail],
    newer: [text.projectNewer, text.projectNewerDetail],
    storage: [text.storageFailed, text.storageFailedDetail],
    insecure: [text.insecurePage, text.insecurePageDetail],
    address: [text.notFound, undefined],
    crashed: [text.crashed, text.crashedDetail],
  }[problem] as [string, string | undefined]
  return (
    <div role="alert" className="size-full">
      <Message
        icon={problem === "not-found" ? <FolderXIcon /> : <CircleAlertIcon />}
        title={title}
        detail={detail}
        actions={
          <>
            {onReload && (
              <Button size="sm" onClick={onReload}>
                {text.reload}
              </Button>
            )}
            {onAllProjects && (
              <Button
                size="sm"
                variant={onReload ? "outline" : "default"}
                onClick={onAllProjects}
              >
                {text.allProjects}
              </Button>
            )}
          </>
        }
      />
    </div>
  )
}

export function OpeningProject() {
  const text = useText()
  return (
    <div
      role="status"
      // Most projects open at once, and a text that flashes would be in the way.
      className="flex size-full animate-in items-center justify-center gap-2 text-sm text-muted-foreground delay-300 fade-in-0 fill-mode-backwards"
    >
      <Spinner role="presentation" aria-label={undefined} aria-hidden />
      {text.openingProject}
    </div>
  )
}

/** Over the whole window, because typing on would lose more. */
export function NotSaved({
  reason,
  onDownload,
  onRetry,
}: {
  reason: "full" | "failed" | "on-server"
  onDownload: () => void
  onRetry: () => void
}) {
  const text = useText()
  return (
    <Message
      layout="bar"
      icon={<SaveOffIcon className="text-destructive!" />}
      title={reason === "on-server" ? text.notSavedHere : text.notSaved}
      detail={text.notSavedDetail[reason]}
      actions={
        <>
          <Button size="xs" onClick={onDownload}>
            {text.downloadProject}
          </Button>
          <Button size="xs" variant="outline" onClick={onRetry}>
            {text.tryAgain}
          </Button>
        </>
      }
    />
  )
}

/** Above the text of a file that someone else deleted. */
export function FileDeleted({
  name,
  onAddAgain,
  onCloseFile,
}: {
  name: string
  /** Without it, the person may not add files. */
  onAddAgain?: () => void
  onCloseFile: () => void
}) {
  const text = useText()
  return (
    <Message
      layout="bar"
      icon={<Trash2Icon className="text-warning!" />}
      title={text.fileDeleted(name)}
      detail={text.fileDeletedDetail}
      actions={
        <>
          {onAddAgain && (
            <Button size="xs" onClick={onAddAgain}>
              {text.addAgain}
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={onCloseFile}>
            {text.closeWithoutKeeping}
          </Button>
        </>
      }
    />
  )
}

export function EditorNotLoaded({ onRetry }: { onRetry: () => void }) {
  const text = useText()
  return (
    <Message
      icon={<CircleXIcon className="text-destructive" />}
      title={text.editorFailed}
      detail={text.editorFailedDetail}
      actions={
        <Button size="sm" onClick={onRetry}>
          {text.tryAgain}
        </Button>
      }
    />
  )
}
