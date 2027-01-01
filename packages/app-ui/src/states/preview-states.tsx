import type { FailureReason, MissingItem } from "@unitex/compiler-api"
import { Button } from "@unitex/ui/components/button"
import { Spinner } from "@unitex/ui/components/spinner"
import {
  CircleSlashIcon,
  CircleStopIcon,
  CircleXIcon,
  EqualApproximatelyIcon,
  FileTextIcon,
  FileWarningIcon,
  HistoryIcon,
  PackageXIcon,
  Settings2Icon,
  type LucideIcon,
} from "lucide-react"

import { type EngineOption, placeText } from "../build/engine-picker.tsx"
import { MatchLabel } from "../build/match-label.tsx"
import { useFrame } from "../frame/frame-context.ts"
import { useText } from "../text.ts"
import { Message, type MessageLayout } from "./message.tsx"

/** Before the project has a main file to build. */
export function NothingToPreview() {
  return <Message icon={<FileTextIcon />} title={useText().nothingToPreview} />
}

/** Nothing can be built before someone chooses. */
export function CannotBuild({
  reason,
  onChoose,
}: {
  reason: "main" | "target"
  /** Without it, the person may not change it. */
  onChoose?: () => void
}) {
  const text = useText()
  const isMain = reason === "main"
  return (
    <Message
      icon={isMain ? <FileTextIcon /> : <Settings2Icon />}
      title={isMain ? text.noMain : text.noTarget}
      detail={isMain ? text.noMainDetail : !onChoose && text.noTargetDetail}
      actions={
        onChoose && (
          <Button size="sm" onClick={onChoose}>
            {isMain ? text.chooseMain : text.chooseCompiler}
          </Button>
        )
      }
    />
  )
}

/** No engine here builds the language, or the chosen one cannot. */
export function NoEngine({
  language,
  onAutomatic,
  onRetry,
}: {
  /** Such as "LaTeX". */
  language: string
  /** Given if this person chose an engine that is not there now. */
  onAutomatic?: () => void
  /** Given if there is an engine that did not start. */
  onRetry?: () => void
}) {
  const text = useText()
  return (
    <Message
      icon={<CircleSlashIcon />}
      title={onAutomatic ? text.chosenEngineGone : text.noEngineFor(language)}
      detail={onAutomatic && text.chosenEngineGoneDetail}
      actions={
        (onAutomatic || onRetry) && (
          <>
            {onAutomatic && (
              <Button size="sm" onClick={onAutomatic}>
                {text.letAppChoose}
              </Button>
            )}
            {onRetry && (
              <Button size="sm" variant="outline" onClick={onRetry}>
                {text.tryAgain}
              </Button>
            )}
          </>
        )
      }
    />
  )
}

/** The first build ended with errors, so there is no page to keep. */
export function NoPreviewYet({ errors }: { errors: number }) {
  const text = useText()
  const frame = useFrame()
  return (
    <Message
      icon={<CircleXIcon className="text-destructive" />}
      title={text.noPreviewYet(errors)}
      actions={
        frame && (
          <Button size="sm" variant="outline" onClick={frame.showProblems}>
            {text.showProblems}
          </Button>
        )
      }
    />
  )
}

/** The person stopped the build before there was a page. */
export function BuildStopped({ onBuild }: { onBuild: () => void }) {
  const text = useText()
  return (
    <Message
      icon={<CircleStopIcon />}
      title={text.buildStopped}
      detail={text.buildStoppedDetail}
      actions={
        <Button size="sm" variant="outline" onClick={onBuild}>
          {text.buildNow}
        </Button>
      }
    />
  )
}

/** An empty page, until the first real one comes. */
export function FirstPreview({
  stage,
}: {
  stage: "queued" | "loading" | "running"
}) {
  const text = useText()
  const step = { queued: text.queued, loading: text.loading, running: null }
  return (
    // Where the page comes: with space for a scroll bar.
    <div className="flex size-full [scrollbar-gutter:stable] justify-center overflow-hidden p-4">
      <div className="flex aspect-[1/1.414] h-fit w-full items-center justify-center bg-card ring-1 ring-foreground/10">
        <div role="status" className="flex flex-col items-center gap-1 text-sm">
          <Spinner
            role="presentation"
            aria-label={undefined}
            aria-hidden
            className="mb-2 size-5 text-muted-foreground"
          />
          {text.firstPreview}
          {step[stage] && (
            <span className="text-muted-foreground">{step[stage]}</span>
          )}
        </div>
      </div>
    </div>
  )
}

/** A bar over the last good preview, while the document has errors. */
export function OldPreview({ errors }: { errors: number }) {
  const text = useText()
  return <ErrorBar icon={HistoryIcon} title={text.oldPreview(errors)} />
}

/** A bar over the first pages, if errors keep the others from coming. */
export function PartOfPreview({ errors }: { errors: number }) {
  const text = useText()
  return <ErrorBar icon={FileWarningIcon} title={text.partOfPreview(errors)} />
}

function ErrorBar({ icon: Icon, title }: { icon: LucideIcon; title: string }) {
  const text = useText()
  const frame = useFrame()
  return (
    <Message
      layout="bar"
      icon={<Icon className="text-warning!" />}
      title={title}
      actions={
        frame && (
          <Button size="xs" variant="outline" onClick={frame.showProblems}>
            {text.showProblems}
          </Button>
        )
      }
    />
  )
}

/** The buttons after a failure, and what the offered engine would give. */
function EngineActions({
  other,
  onUseOther,
  retry,
  onRetry,
}: {
  other?: EngineOption
  onUseOther?: (id: string) => void
  retry: string
  onRetry: () => void
}) {
  const text = useText()
  return (
    <>
      {other && onUseOther && (
        <Button size="sm" onClick={() => onUseOther(other.id)}>
          {text.switchEngine(other.name)}
        </Button>
      )}
      <Button size="sm" variant="outline" onClick={onRetry}>
        {retry}
      </Button>
    </>
  )
}

function OfferedEngine({ engine }: { engine: EngineOption }) {
  const text = useText()
  return (
    <p className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      {engine.name}
      <MatchLabel match={engine.match} />
      <span className="text-muted-foreground">
        {placeText(engine.place, text)}
      </span>
    </p>
  )
}

/** The engine failed, also after a new start. Nothing is switched unasked. */
export function EngineFailed({
  engine,
  reason,
  offline = false,
  other,
  onUseOther,
  onRetry,
  layout,
}: {
  engine: string
  reason: Exclude<FailureReason, "missing">
  /** It probably failed because its files could not be downloaded. */
  offline?: boolean
  /** The next engine that could build the project. */
  other?: EngineOption
  onUseOther?: (id: string) => void
  onRetry: () => void
  layout?: MessageLayout
}) {
  const text = useText()
  return (
    <Message
      layout={layout}
      icon={<CircleXIcon className="text-destructive!" />}
      title={
        offline ? text.engineOffline(engine) : text.engineFailed(engine, reason)
      }
      detail={offline && text.engineOfflineDetail}
      actions={
        <EngineActions
          other={other}
          onUseOther={onUseOther}
          retry={text.tryAgain}
          onRetry={onRetry}
        />
      }
    >
      {other && onUseOther && <OfferedEngine engine={other} />}
    </Message>
  )
}

/** A package, font or program must be installed before anything is built. */
export function SomethingMissing({
  items,
  isOnServer = false,
  other,
  onUseOther,
  onRetry,
  layout,
}: {
  items: readonly MissingItem[]
  /** Whoever reads this cannot install it, because the server has to have it. */
  isOnServer?: boolean
  other?: EngineOption
  onUseOther?: (id: string) => void
  onRetry: () => void
  layout?: MessageLayout
}) {
  const text = useText()
  const kind = items.length === 1 ? items[0]!.kind : "several"
  return (
    <Message
      layout={layout}
      icon={<PackageXIcon className="text-destructive!" />}
      title={
        isOnServer && kind === "toolchain"
          ? text.engineLacks(items[0]!.name)
          : text.missingTitle(items)
      }
      detail={isOnServer ? undefined : text.missingFix[kind]}
      actions={
        <EngineActions
          other={other}
          onUseOther={onUseOther}
          retry={text.checkAgain}
          onRetry={onRetry}
        />
      }
    >
      {items.length > 1 && (
        <ul className="grid max-h-48 grid-cols-[auto_auto] justify-start gap-x-4 gap-y-1 overflow-y-auto text-left text-sm">
          {items.map((item) => (
            <li key={`${item.kind} ${item.name}`} className="contents">
              <span className="text-muted-foreground">
                {text.missingKind[item.kind]}
              </span>
              <span className="wrap-anywhere">{item.name}</span>
            </li>
          ))}
        </ul>
      )}
      {other && onUseOther && <OfferedEngine engine={other} />}
    </Message>
  )
}

/** The live preview differs even when another engine can make the final PDF. */
export function LuaPreview({
  needsOther,
  onSettings,
  onClose,
}: {
  needsOther: boolean
  onSettings?: () => void
  onClose: () => void
}) {
  const text = useText()
  return (
    <Message
      layout="bar"
      icon={<EqualApproximatelyIcon className="text-approximate!" />}
      title={needsOther ? text.luaRequirement : text.luaPreview}
      actions={
        onSettings && (
          <Button size="xs" variant="outline" onClick={onSettings}>
            {text.projectSettings}
          </Button>
        )
      }
      onClose={onClose}
    />
  )
}

/** A bar over an approximate preview, when no engine here builds it exactly. */
export function NoExactEngine({
  target,
  engine,
  onSettings,
  onClose,
}: {
  onSettings?: () => void
  /** What the project needs, such as "pdfLaTeX, TeX Live 2026". */
  target: string
  /** The engine in use. */
  engine: string
  onClose: () => void
}) {
  const text = useText()
  return (
    <Message
      layout="bar"
      icon={<EqualApproximatelyIcon className="text-approximate!" />}
      title={text.noExactEngine(target)}
      detail={text.noExactEngineDetail(engine)}
      actions={
        onSettings && (
          <Button size="xs" variant="outline" onClick={onSettings}>
            {text.projectSettings}
          </Button>
        )
      }
      onClose={onClose}
    />
  )
}
