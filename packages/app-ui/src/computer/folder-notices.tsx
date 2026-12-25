import { Button } from "@unitex/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@unitex/ui/components/dialog"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@unitex/ui/components/item"
import { FilePenLineIcon, FolderXIcon } from "lucide-react"

import { PathList } from "../dialogs/confirm-dialog.tsx"
import { useFocusIfLost } from "../dialogs/dialog-parts.tsx"
import { Message } from "../states/message.tsx"
import { useText } from "../text.ts"
import { useComputerText } from "./text.ts"
import type { FolderProblem, WhyNotTaken, OutsideChange } from "./types.ts"

/** A bar while a project cannot be written to its folder. */
export function FolderTrouble({
  problem,
  folder,
  isStored,
  onRetry,
  onStartOver,
  onRepair,
  onChoose,
  onLeave,
}: {
  problem: FolderProblem
  folder: string
  /** The app itself has everything. */
  isStored: boolean
  onRetry: () => void
  /** Writes there although it is not the same folder. */
  onStartOver: () => void
  /** Asks, and then starts a new list of what the app wrote. */
  onRepair: () => void
  onChoose: () => void
  onLeave: () => void
}) {
  const general = useText()
  const text = useComputerText()
  const { title, detail } = text.folderProblem[problem]
  const [label, onClick] =
    problem === "other-folder"
      ? [text.writeAgainHere, onStartOver]
      : problem === "records-damaged"
        ? [text.repairRecords, onRepair]
        : [general.tryAgain, onRetry]
  return (
    <Message
      layout="bar"
      icon={<FolderXIcon className="text-warning!" />}
      title={title}
      detail={
        isStored ? [detail, text.safeInApp].filter(Boolean).join(" ") : detail
      }
      actions={
        <>
          <Button size="xs" onClick={onClick}>
            {label}
          </Button>
          <Button size="xs" variant="outline" onClick={onChoose}>
            {text.changeFolder}
          </Button>
          <Button size="xs" variant="outline" onClick={onLeave}>
            {text.leaveFolder}
          </Button>
        </>
      }
    >
      <p className="font-mono text-xs wrap-anywhere select-text">{folder}</p>
    </Message>
  )
}

/** A bar for single files that could not be written. */
export function FilesNotWritten({
  files,
  onRetry,
}: {
  files: readonly { path: string; problem: FolderProblem }[]
  onRetry: () => void
}) {
  const general = useText()
  const text = useComputerText()
  return (
    <Message
      layout="bar"
      icon={<FolderXIcon className="text-warning!" />}
      title={text.filesNotWritten(files.length)}
      actions={
        <Button size="xs" variant="outline" onClick={onRetry}>
          {general.tryAgain}
        </Button>
      }
    >
      <PathList
        items={files.map(({ path, problem }) => ({
          path,
          detail: text.fileProblem[problem],
        }))}
      />
    </Message>
  )
}

/** A bar until the person has decided about each of them. */
export function ChangedOutside({
  count,
  onDecide,
}: {
  count: number
  onDecide: () => void
}) {
  const text = useComputerText()
  return (
    <Message
      layout="bar"
      icon={<FilePenLineIcon className="text-warning!" />}
      title={text.changedOutside(count)}
      detail={text.changedOutsideDetail}
      actions={
        <Button size="xs" onClick={onDecide}>
          {text.decide}
        </Button>
      }
    />
  )
}

/** Which version of each file to keep. */
export function OutsideChangesDialog<Change extends OutsideChange>({
  open,
  changes,
  notTaken,
  isBusy,
  onKeep,
  onCheck,
  onClose,
  onFocusAfter,
}: {
  open: boolean
  changes: readonly Change[]
  /** What did not work of the last decisions. */
  notTaken: readonly { path: string; reason: WhyNotTaken }[]
  isBusy: boolean
  /** Keeps the version of the folder, or the one of the project. */
  onKeep: (changes: readonly Change[], which: "folder" | "project") => void
  /** Looks at the folder again. */
  onCheck: () => void
  onClose: () => void
  /** Takes the focus if nothing is left, because what opened this is gone. */
  onFocusAfter: () => void
}) {
  const general = useText()
  const text = useComputerText()
  const title = useFocusIfLost(open, changes)
  const reasons = new Map(notTaken.map(({ path, reason }) => [path, reason]))
  const ready = changes.filter(({ kind }) => kind !== "blocked")
  const isBlocked = ready.length < changes.length
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90svh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-xl"
        finalFocus={() => {
          if (changes.length > 0) return true
          onFocusAfter()
          return false
        }}
      >
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1} className="pr-8 outline-none">
            {changes.length > 0 ? text.outsideTitle : text.outsideNone}
          </DialogTitle>
          {changes.length > 0 && (
            <DialogDescription>{text.outsideDetail}</DialogDescription>
          )}
        </DialogHeader>
        <ItemGroup aria-label={text.outsideTitle} className="gap-3!">
          {changes.map((change) => (
            <Item
              key={change.path}
              role="listitem"
              size="xs"
              className="gap-x-3 gap-y-2 border-0 p-0"
            >
              <ItemContent className="min-w-48">
                <ItemTitle className="wrap-anywhere">{change.path}</ItemTitle>
                <ItemDescription className="line-clamp-none text-xs">
                  {text.outsideKind(change)}
                </ItemDescription>
                <p role="alert" className="text-xs empty:hidden">
                  {reasons.has(change.path) &&
                    text.notTaken[reasons.get(change.path)!]}
                </p>
              </ItemContent>
              {change.kind !== "blocked" && (
                <ItemActions>
                  {(["folder", "project"] as const).map((which) => {
                    const label =
                      which === "folder"
                        ? text.keepOutside(change)
                        : text.keepProject(change)
                    return (
                      <Button
                        key={which}
                        size="sm"
                        variant="outline"
                        aria-label={text.ofFile(label, change.path)}
                        disabled={isBusy}
                        focusableWhenDisabled
                        onClick={() => onKeep([change], which)}
                      >
                        {label}
                      </Button>
                    )
                  })}
                </ItemActions>
              )}
            </Item>
          ))}
        </ItemGroup>
        {(ready.length > 1 || isBlocked) && (
          <DialogFooter>
            {isBlocked && (
              <Button variant="outline" disabled={isBusy} onClick={onCheck}>
                {general.checkAgain}
              </Button>
            )}
            {ready.length > 1 && (
              <>
                <Button
                  variant="outline"
                  disabled={isBusy}
                  onClick={() => onKeep(ready, "folder")}
                >
                  {text.keepAllOutside}
                </Button>
                <Button
                  variant="outline"
                  disabled={isBusy}
                  onClick={() => onKeep(ready, "project")}
                >
                  {text.keepAllProject}
                </Button>
              </>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
