import { Button } from "@unitex/ui/components/button"
import { Spinner } from "@unitex/ui/components/spinner"
import {
  CircleXIcon,
  FileTextIcon,
  FileWarningIcon,
  HistoryIcon,
} from "lucide-react"

import { Message } from "../states/message.tsx"
import { useText } from "../text.ts"
import { useHistoryText } from "./text.ts"

/** An error of the document in short. */
export interface PageError {
  path: string | null
  line: number | null
  message: string
}

/** So many are told. The source beside the pages has more space than these. */
const maxErrors = 2

function useErrors(errors: readonly PageError[]): string[] {
  const text = useHistoryText()
  const lines = errors
    .slice(0, maxErrors)
    .map(({ path, line, message }) => text.errorAt(path, line, message))
  const more = errors.length - lines.length
  return more > 0 ? [...lines, text.moreErrors(more)] : lines
}

const Lines = ({ lines }: { lines: readonly string[] }) =>
  lines.map((line, i) => (
    <span key={i} className="block">
      {line}
    </span>
  ))

/** The pages of an older state are on their way. */
export function BuildingPages({
  moment,
  stage,
  hasPages,
}: {
  /** What it is called. */
  moment: string
  stage: "files" | "queued" | "loading" | "running"
  /** The last ones stay below this, as a hint that they are not these. */
  hasPages: boolean
}) {
  const text = useHistoryText()
  const what = text.pagesStage[stage]
  const spinner = (
    <Spinner
      role="presentation"
      aria-label={undefined}
      aria-hidden
      className={hasPages ? undefined : "size-5 text-muted-foreground"}
    />
  )
  // Mostly this is quick, and what flashes would be in the way.
  const wait =
    "animate-in fade-in-0 fill-mode-backwards delay-300 duration-75 motion-reduce:duration-0"
  if (hasPages) {
    return (
      <div className={wait}>
        <Message
          layout="bar"
          icon={spinner}
          title={text.buildingPages(moment)}
          detail={what ?? text.lastPages}
        />
      </div>
    )
  }
  return (
    <div className={`flex size-full items-center justify-center ${wait}`}>
      <div
        role="status"
        className="flex flex-col items-center gap-1 p-6 text-center text-sm"
      >
        <span className="mb-2">{spinner}</span>
        <span className="wrap-anywhere">{text.buildingPages(moment)}</span>
        {what && <span className="text-muted-foreground">{what}</span>}
      </div>
    </div>
  )
}

/** Before anything was in the project. */
export function NoPagesYet() {
  const text = useHistoryText()
  return (
    <Message
      icon={<FileTextIcon />}
      title={text.noPagesYet}
      detail={text.noPagesYetDetail}
    />
  )
}

/** In place of the pages of a state that does not build. */
export function PagesDoNotBuild({
  moment,
  reason,
  errors = [],
  isSearching,
  onStop,
  onRetry,
}: {
  moment: string
  reason: "errors" | "main" | "target"
  errors?: readonly PageError[]
  /** For another state that builds. */
  isSearching: boolean
  onStop: () => void
  onRetry?: () => void
}) {
  const text = useHistoryText()
  const common = useText()
  const lines = useErrors(errors)
  const why = {
    errors: lines.length > 0 ? <Lines lines={lines} /> : null,
    main: text.noMainThen,
    target: text.noTargetThen,
  }[reason]
  return (
    <Message
      icon={<CircleXIcon className="text-destructive!" />}
      title={text.didNotBuild(moment)}
      detail={why}
      actions={
        isSearching ? (
          <Button size="sm" variant="outline" onClick={onStop}>
            {text.stopSearching}
          </Button>
        ) : (
          onRetry && (
            <Button size="sm" variant="outline" onClick={onRetry}>
              {common.tryAgain}
            </Button>
          )
        )
      }
    >
      <p
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        {isSearching && (
          <Spinner role="presentation" aria-label={undefined} aria-hidden />
        )}
        {isSearching ? text.searchingPages : text.noneBuilds}
      </p>
    </Message>
  )
}

/** Over the pages of the nearest state that builds. */
export function PagesInstead({
  moment,
  instead,
  errors,
}: {
  moment: string
  /** Whose pages they are. */
  instead: string
  errors: readonly PageError[]
}) {
  const text = useHistoryText()
  const lines = [`${text.didNotBuild(moment)}.`, ...useErrors(errors)]
  return (
    <Message
      layout="bar"
      icon={<HistoryIcon className="text-warning!" />}
      title={text.pagesInstead(instead)}
      detail={<Lines lines={lines} />}
    />
  )
}

/** Over pages that errors or missing files can have changed. */
export function PagesLackSomething({
  errors,
  files,
}: {
  errors: readonly PageError[]
  files: readonly string[]
}) {
  const text = useHistoryText()
  const lines = useErrors(errors)
  if (files.length > 0) {
    return (
      <Message
        layout="bar"
        icon={<FileWarningIcon className="text-warning!" />}
        title={text.missingFiles(files)}
        detail={files.length > 1 ? files.join(", ") : text.missingFilesDetail}
      />
    )
  }
  if (errors.length === 0) return null
  return (
    <Message
      layout="bar"
      icon={<FileWarningIcon className="text-warning!" />}
      title={text.pagesWithErrors(errors.length)}
      detail={<Lines lines={lines} />}
    />
  )
}
