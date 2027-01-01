import { Badge } from "@unitex/ui/components/badge"
import { Button } from "@unitex/ui/components/button"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTrigger,
} from "@unitex/ui/components/popover"
import {
  CloudAlertIcon,
  CloudOffIcon,
  EyeIcon,
  FilePlusIcon,
  FolderXIcon,
  ImageOffIcon,
} from "lucide-react"
import { useState, type ReactNode, type RefObject } from "react"

import { ConfirmDialog, PathList } from "../dialogs/confirm-dialog.tsx"
import type { Refusal } from "../dialogs/text-dialog.tsx"
import { LanguageIcon } from "../language-icon.tsx"
import { Segmented } from "../segmented.tsx"
import { useText } from "../text.ts"
import { Message } from "./message.tsx"

/** For the top bar, beside the name of the project. */
export function ReadOnlyBadge() {
  const text = useText()
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Badge
            variant="secondary"
            render={<button type="button" aria-label={text.readOnly} />}
          />
        }
      >
        <EyeIcon data-icon="inline-start" />
        <span className="max-md:sr-only">{text.readOnly}</span>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={text.readOnly}>
        <PopoverDescription>{text.readOnlyDetail}</PopoverDescription>
      </PopoverContent>
    </Popover>
  )
}

/** In place of a project of the server. */
export function PageProblem({
  icon = <FolderXIcon />,
  title,
  detail,
  children,
  actions,
  onAllProjects,
}: {
  icon?: ReactNode
  title: string
  detail?: string
  children?: ReactNode
  actions?: ReactNode
  onAllProjects: () => void
}) {
  const text = useText()
  return (
    <main className="size-full">
      <div role="alert" className="size-full">
        <Message
          icon={icon}
          title={title}
          detail={detail}
          actions={
            <>
              {actions}
              <Button
                size="sm"
                variant={actions ? "outline" : "default"}
                onClick={onAllProjects}
              >
                {text.allProjects}
              </Button>
            </>
          }
        >
          {children}
        </Message>
      </div>
    </main>
  )
}

export function NeedsConnection({
  onRetry,
  onAllProjects,
}: {
  onRetry: () => void
  onAllProjects: () => void
}) {
  const text = useText()
  return (
    <PageProblem
      icon={<CloudOffIcon />}
      title={text.needsConnection}
      detail={text.needsConnectionDetail}
      actions={
        <Button size="sm" onClick={onRetry}>
          {text.tryAgain}
        </Button>
      }
      onAllProjects={onAllProjects}
    />
  )
}

/** With something unsent, there is one more chance to keep it. */
export function LostAccess({
  hasUnsent,
  problem,
  onDownload,
  onDelete,
  onAllProjects,
}: {
  hasUnsent: boolean
  /** What the download came to, if it was not complete. */
  problem?: string | null
  onDownload: () => void
  onDelete: () => void
  onAllProjects: () => void
}) {
  const text = useText()
  return (
    <PageProblem
      title={text.lostAccess}
      detail={hasUnsent ? text.lostUnsent : text.lostAccessDetail}
      actions={
        hasUnsent && (
          <>
            <Button size="sm" onClick={onDownload}>
              {text.download}
            </Button>
            <Discard
              size="sm"
              label={text.deleteCopy}
              title={text.discardTitle}
              onDiscard={onDelete}
            />
          </>
        )
      }
      onAllProjects={onAllProjects}
    >
      {problem && (
        <p role="status" className="text-sm wrap-anywhere text-destructive">
          {problem}
        </p>
      )}
    </PageProblem>
  )
}

const languages = [
  {
    value: "latex",
    label: "LaTeX",
    icon: <LanguageIcon language="latex" />,
    iconOnly: true,
  },
  {
    value: "typst",
    label: "Typst",
    icon: <LanguageIcon language="typst" />,
    iconOnly: true,
  },
] as const

/** A project that was created, and got no content. */
export function NotFilled({
  canEdit,
  onStart,
  onAllProjects,
}: {
  canEdit: boolean
  onStart: (language: "latex" | "typst") => Promise<Refusal>
  onAllProjects: () => void
}) {
  const text = useText()
  const [language, setLanguage] = useState<"latex" | "typst">("latex")
  const [problem, setProblem] = useState<Refusal>(null)
  const [isBusy, setBusy] = useState(false)
  const start = async () => {
    setBusy(true)
    setProblem(await onStart(language))
    setBusy(false)
  }
  return (
    <PageProblem
      icon={<FilePlusIcon />}
      title={text.notFilled}
      detail={canEdit ? undefined : text.notFilledWait}
      actions={
        canEdit && (
          <Button size="sm" disabled={isBusy} onClick={() => void start()}>
            {text.start}
          </Button>
        )
      }
      onAllProjects={onAllProjects}
    >
      {canEdit && (
        <Segmented
          aria-label={text.language}
          segments={languages}
          value={language}
          onChange={setLanguage}
        />
      )}
      {problem && <p className="text-sm text-destructive">{problem}</p>}
    </PageProblem>
  )
}

function Discard({
  size,
  label,
  title,
  detail,
  onDiscard,
}: {
  size: "xs" | "sm"
  label: string
  title: string
  /** In place of the words about everything that is unsent. */
  detail?: string
  onDiscard: () => void
}) {
  const text = useText()
  const [isAsking, setAsking] = useState(false)
  return (
    <>
      <Button size={size} variant="outline" onClick={() => setAsking(true)}>
        {label}
      </Button>
      <ConfirmDialog
        open={isAsking}
        destructive
        title={title}
        detail={detail ?? text.discardDetail}
        confirm={label}
        onConfirm={() => {
          setAsking(false)
          onDiscard()
        }}
        onClose={() => setAsking(false)}
      />
    </>
  )
}

/** Someone may only read now, and typed something before they knew. */
export function NotTaken({
  onDownload,
  onDiscard,
}: {
  onDownload: () => void
  onDiscard: () => void
}) {
  const text = useText()
  return (
    <Message
      layout="bar"
      icon={<CloudAlertIcon className="text-warning!" />}
      title={text.notTaken}
      detail={text.notTakenDetail}
      actions={
        <>
          <Button size="xs" onClick={onDownload}>
            {text.downloadMine}
          </Button>
          <Discard
            size="xs"
            label={text.discard}
            title={text.discardTitle}
            onDiscard={onDiscard}
          />
        </>
      }
    />
  )
}

/** What they build on is nowhere, so they stay out of the project for good. */
export function ChangesStuck({
  problem,
  onDownload,
  onDiscard,
}: {
  /** Why they are still there after someone discarded them. */
  problem?: string | null
  /** Left out if there is no text in them. */
  onDownload?: () => void
  onDiscard: () => void
}) {
  const text = useText()
  return (
    <Message
      layout="bar"
      icon={<CloudAlertIcon className="text-warning!" />}
      title={text.stuck}
      detail={text.stuckDetail(onDownload !== undefined)}
      actions={
        <>
          {onDownload && (
            <Button size="xs" onClick={onDownload}>
              {text.downloadText}
            </Button>
          )}
          <Discard
            size="xs"
            label={text.discardStuck}
            title={text.discardStuckTitle}
            detail={text.discardStuckDetail}
            onDiscard={onDiscard}
          />
        </>
      }
    >
      {problem && <p className="text-destructive">{problem}</p>}
    </Message>
  )
}

/** The server refuses, so nothing is sent until someone does something. */
export function SyncEnded({
  reason,
  isStored,
  onDownload,
  onRetry,
}: {
  reason: "refused" | "too-large"
  /** The changes are on this device, and not only in this window. */
  isStored: boolean
  onDownload: () => void
  onRetry: () => void
}) {
  const text = useText()
  return (
    <Message
      layout="bar"
      icon={<CloudAlertIcon className="text-destructive!" />}
      title={text.syncEnded[reason]}
      detail={text.syncEndedDetail[reason](isStored)}
      actions={
        <>
          <Button size="xs" onClick={onRetry}>
            {text.tryAgain}
          </Button>
          <Button size="xs" variant="outline" onClick={onDownload}>
            {text.downloadProject}
          </Button>
        </>
      }
    />
  )
}

/** Files of this person that the server did not take. */
export function NotUploaded({
  paths,
  why,
  onRetry,
}: {
  paths: readonly string[]
  why: string
  onRetry: () => void
}) {
  const text = useText()
  return (
    <Message
      layout="bar"
      icon={<CloudAlertIcon className="text-warning!" />}
      title={text.notUploaded(paths)}
      detail={why}
      actions={
        <Button size="xs" onClick={onRetry}>
          {text.tryAgain}
        </Button>
      }
    />
  )
}

/** Above the preview: files that others have added and not sent yet. */
export function NotArrived({
  paths,
  isOnline,
}: {
  paths: readonly string[]
  isOnline: boolean
}) {
  const text = useText()
  return (
    <Message
      layout="bar"
      icon={<ImageOffIcon className="text-warning!" />}
      title={text.notArrived(paths)}
      detail={text.notArrivedDetail(isOnline, paths.length)}
    />
  )
}

/** Before signing out deletes what only this device has. */
export function UnsentDialog({
  open,
  projects,
  isSilent = false,
  detail,
  confirm,
  problem,
  focusAfter,
  onDownload,
  onConfirm,
  onClose,
}: {
  open: boolean
  /** Empty only if `isSilent`. */
  projects: readonly string[]
  /** Another window did not say what it has. */
  isSilent?: boolean
  /** What the download came to, if it was not complete. */
  problem?: string | null
  /** In place of the words about signing out. */
  detail?: string
  confirm?: string
  /** See `ConfirmDialog`. */
  focusAfter?: RefObject<HTMLElement | null>
  onDownload: () => void
  onConfirm: () => void
  onClose: () => void
}) {
  const text = useText()
  const hasProjects = projects.length > 0
  return (
    <ConfirmDialog
      open={open}
      destructive
      title={hasProjects ? text.unsentTitle : text.silentTitle}
      detail={hasProjects ? (detail ?? text.unsentDetail) : text.silentDetail}
      confirm={confirm ?? text.signOutAnyway}
      focusAfter={focusAfter}
      onConfirm={onConfirm}
      onClose={onClose}
    >
      {hasProjects && (
        <>
          <PathList items={projects.map((path) => ({ path }))} />
          <Button
            variant="outline"
            className="justify-self-start"
            onClick={onDownload}
          >
            {text.download}
          </Button>
          {isSilent && (
            <p className="text-sm text-muted-foreground">{text.silentToo}</p>
          )}
        </>
      )}
      {problem && (
        <p role="status" className="text-sm wrap-anywhere text-destructive">
          {problem}
        </p>
      )}
    </ConfirmDialog>
  )
}
