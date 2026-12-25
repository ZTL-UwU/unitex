import {
  CannotBuild,
  EngineFailed,
  FirstPreview,
  NoEngine,
  NoExactEngine,
  NoPreviewYet,
  NotArrived,
  NothingToPreview,
  OldPreview,
  PreviewPanel,
  SomethingMissing,
  targetName,
  type MessageLayout,
} from "@unitex/app-ui"
import {
  PreviewControls,
  PreviewNotice,
  PreviewPages,
  usePreviewValue,
} from "@unitex/preview"
import type { Target } from "@unitex/project-model"
import { useState, type ReactNode } from "react"

import type {
  AvailableEngine,
  CompileSession,
  CompileState,
} from "../compile-session.ts"
import { useStore } from "../store.ts"
import { busyState, countOf } from "./build-state.ts"
import { offerOption } from "./engine-options.ts"

interface Props {
  compile: CompileSession
  engines: readonly AvailableEngine[]
  target: Target | null
  onChooseEngine: (key: string | null) => void
  /** Without it, the person may not change the settings. */
  onSettings?: () => void
  /** Files that the server does not have yet, so nobody else does. */
  notArrived: readonly string[]
  isOnline: boolean
  onDownload: () => void
  /** What the last PDF came to. */
  pdfNotice: ReactNode
}

/** The pages, and in their place or above them what there is to say. */
export function PreviewSide(props: Props) {
  const { compile, onDownload } = props
  const { preview } = compile
  const state = useStore(compile)
  const hasPages = usePreviewValue(preview, ({ kind }) => kind !== null)
  const failed = usePreviewValue(preview, (state) => state.failed)
  const incomplete = usePreviewValue(preview, (state) => state.incomplete)
  const [isApproximateSeen, setApproximateSeen] = useState(false)

  const instead = whatInstead(state, hasPages, props)
  const notice = (): ReactNode => {
    if (instead) return props.pdfNotice
    const failure = engineFailure(state, props, "bar")
    if (failure) return failure
    if (failed) {
      return <PreviewNotice preview={preview} onDownload={onDownload} />
    }
    if (props.pdfNotice) return props.pdfNotice
    const { live, choice } = state
    // It can be the reason for the errors.
    if (props.notArrived.length > 0) {
      return <NotArrived paths={props.notArrived} isOnline={props.isOnline} />
    }
    if (isOld(state)) {
      return <OldPreview errors={countOf(live!.diagnostics.items, "error")} />
    }
    if (incomplete) {
      return <PreviewNotice preview={preview} onDownload={onDownload} />
    }
    const engine = choice?.chosen
    const hasExact = choice?.alternatives.some(({ mismatch }) => !mismatch)
    if (engine?.mismatch && !hasExact && props.target && !isApproximateSeen) {
      return (
        <NoExactEngine
          target={targetName(props.target)}
          engine={offerOption(engine, props.engines).name}
          onClose={() => setApproximateSeen(true)}
        />
      )
    }
    return null
  }

  return (
    <PreviewPanel
      notice={notice()}
      controls={!instead && <PreviewControls preview={preview} />}
    >
      {instead ?? <PreviewPages preview={preview} />}
    </PreviewPanel>
  )
}

/** The pages are from before the errors. */
function isOld({ live }: CompileState): boolean {
  return (
    live?.result?.ok === false &&
    live.previewRevision !== null &&
    live.previewRevision < live.result.revision
  )
}

/** What takes the place of the pages, or null to show them. */
function whatInstead(
  state: CompileState,
  hasPages: boolean,
  props: Props
): ReactNode {
  const { problem, choice, live } = state
  if (problem === "main" || problem === "target") {
    return <CannotBuild reason={problem} onChoose={props.onSettings} />
  }
  if (problem) return <NothingToPreview />
  if (!choice) return <FirstPreview stage="loading" />
  if (!choice.chosen) return <NoEngineHere {...props} choice={choice} />
  if (hasPages) return null
  const failure = engineFailure(state, props, "fill")
  if (failure) return failure
  const stage = busyState(state)
  if (live?.result?.ok === false && !stage) {
    return <NoPreviewYet errors={countOf(live.diagnostics.items, "error")} />
  }
  return <FirstPreview stage={stage ?? "running"} />
}

function NoEngineHere({
  choice,
  target,
  engines,
  compile,
  onChooseEngine,
}: Props & { choice: NonNullable<CompileState["choice"]> }) {
  const [other] = choice.alternatives
  const missing = choice.unavailable.flatMap(({ missing }) => missing)
  if (choice.problem === "none" && missing.length > 0) {
    return (
      <SomethingMissing
        items={missing}
        other={other && offerOption(other, engines)}
        onUseOther={onChooseEngine}
        onRetry={() => compile.build()}
      />
    )
  }
  return (
    <NoEngine
      language={target?.language === "typst" ? "Typst" : "LaTeX"}
      onAutomatic={
        choice.problem === "override-unavailable"
          ? () => onChooseEngine(null)
          : undefined
      }
      onRetry={
        choice.unavailable.length > 0 ? () => compile.build() : undefined
      }
    />
  )
}

function engineFailure(
  { live }: CompileState,
  { compile, engines, onChooseEngine }: Props,
  layout: MessageLayout
): ReactNode {
  if (!live?.failure) return null
  const { failure, offers } = live.failure
  const [other] = offers
  const common = {
    other: other && offerOption(other, engines),
    onUseOther: onChooseEngine,
    onRetry: () => compile.build(),
    layout,
  }
  return failure.reason === "missing" ? (
    <SomethingMissing items={failure.missing} {...common} />
  ) : (
    <EngineFailed
      engine={offerOption(live.engine, engines).name}
      reason={failure.reason}
      // An engine that has pages was loaded.
      offline={layout === "fill" && !navigator.onLine}
      {...common}
    />
  )
}
