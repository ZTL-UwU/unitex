import {
  BuildStopped,
  CannotBuild,
  EngineFailed,
  FirstPreview,
  LuaPreview,
  NoCompiler,
  NoEngine,
  NoExactEngine,
  NoPreviewYet,
  NotArrived,
  NothingToPreview,
  OldPreview,
  PartOfPreview,
  PreviewPanel,
  SomethingMissing,
  targetName,
  type MessageLayout,
  type System,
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
import { busyStage, countOf } from "./build-state.ts"
import { offerOption } from "./engine-options.ts"

interface Props {
  compile: CompileSession
  engines: readonly AvailableEngine[]
  target: Target | null
  onChooseEngine: (key: string | null) => void
  /** Without it, the person may not change the settings. */
  onSettings?: () => void
  /** Of the computer whose compilers can be used. A browser has none. */
  system?: System
  onComputerSettings?: () => void
  /** Files that the server does not have yet, so nobody else does. */
  notArrived: readonly string[]
  isOnline: boolean
  /** Makes the PDF. */
  onDownload: () => void
  /** False while the PDF cannot be made, or is being made. */
  canDownload: boolean
}

/** The pages, and in their place or above them what there is to say. */
export function PreviewSide(props: Props) {
  const { compile, onDownload } = props
  const { preview } = compile
  const state = useStore(compile)
  const hasPages = usePreviewValue(preview, ({ kind }) => kind !== null)
  const failed = usePreviewValue(preview, (state) => state.failed)
  const complete = usePreviewValue(preview, (state) => state.complete)
  const incomplete = usePreviewValue(preview, (state) => state.incomplete)
  const [isApproximateSeen, setApproximateSeen] = useState(false)
  const [hasSeenLua, setSeenLua] = useState(false)
  const instead = whatInstead(state, hasPages, props)
  const notice = (): ReactNode => {
    const lua = state.luaMismatch && !hasSeenLua && (
      <LuaPreview
        needsOther={
          props.target?.language === "latex" &&
          props.target.engine === "lualatex"
        }
        onSettings={props.onSettings}
        onClose={() => setSeenLua(true)}
      />
    )
    // An incompatible preamble can prevent even the first page.
    if (instead)
      return !hasPages &&
        !state.live?.failure &&
        state.live?.result?.ok === false
        ? lua
        : null
    const failure = engineFailure(state, props, "bar")
    if (failure) return failure
    if (failed) {
      return <PreviewNotice preview={preview} onDownload={onDownload} />
    }
    const { live, choice } = state
    // It can be the reason for the errors.
    if (props.notArrived.length > 0) {
      return <NotArrived paths={props.notArrived} isOnline={props.isOnline} />
    }
    if (!complete && hasFailedSince(state)) {
      return (
        <PartOfPreview errors={countOf(live!.diagnostics.items, "error")} />
      )
    }
    if (isOld(state)) {
      return <OldPreview errors={countOf(live!.diagnostics.items, "error")} />
    }
    if (incomplete) {
      return <PreviewNotice preview={preview} onDownload={onDownload} />
    }
    if (state.luaMismatch) return lua
    const engine = choice?.chosen
    const hasExact = choice?.alternatives.some(({ mismatch }) => !mismatch)
    if (engine?.mismatch && !hasExact && props.target && !isApproximateSeen) {
      return (
        <NoExactEngine
          target={targetName(props.target)}
          engine={offerOption(engine, props.engines).name}
          onSettings={
            engine.place === "local" && engine.mismatch === "engine"
              ? props.onSettings
              : undefined
          }
          onClose={() => setApproximateSeen(true)}
        />
      )
    }
    return null
  }

  return (
    <PreviewPanel
      notice={notice()}
      controls={
        <PreviewControls
          preview={preview}
          hidden={instead !== null}
          onDownload={props.canDownload ? onDownload : null}
        />
      }
    >
      {instead ?? <PreviewPages preview={preview} />}
    </PreviewPanel>
  )
}

/** The last build has errors, and nothing newer has come since. */
function hasFailedSince({ live }: CompileState): boolean {
  return (
    live?.result?.ok === false &&
    live.previewRevision !== null &&
    live.previewRevision <= live.result.revision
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
  const stage = busyStage(state)
  if (live?.result?.ok === false && !stage) {
    return <NoPreviewYet errors={countOf(live.diagnostics.items, "error")} />
  }
  // A build that ends by itself has a result or a failure.
  if (live?.status === "idle" && !live.result) {
    return <BuildStopped onBuild={() => props.compile.build()} />
  }
  return <FirstPreview stage={stage ?? "running"} />
}

function NoEngineHere({
  choice,
  target,
  engines,
  compile,
  onChooseEngine,
  system,
  onComputerSettings,
}: Props & { choice: NonNullable<CompileState["choice"]> }) {
  if (
    choice.problem === "none" &&
    target?.language === "latex" &&
    system &&
    onComputerSettings
  ) {
    return (
      <NoCompiler
        system={system}
        isBroken={choice.unavailable.some(({ reason }) => reason !== "missing")}
        onRetry={() => compile.build()}
        onSettings={onComputerSettings}
      />
    )
  }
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
    <SomethingMissing
      items={failure.missing}
      // What such an engine reads comes from there.
      isOnServer={live.engine.place === "browser"}
      {...common}
    />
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
