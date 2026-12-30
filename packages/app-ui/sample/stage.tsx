import { colourLines } from "@unitex/editor"
import type { Change, FileComparison } from "@unitex/history"
import { Button } from "@unitex/ui/components/button"
import { useEffect, useMemo, useReducer, useRef, useState } from "react"

import {
  type HistoryData,
  HistoryNotice,
  type HistoryPagesProps,
  type HistoryRange,
  HistoryScreen,
  type HistoryScreenProps,
  type HistoryStatus,
  Segmented,
  startingRange,
  type WrittenMeanwhile,
} from "../src/index.ts"
import { SamplePicture } from "./pictures.tsx"
import { me, people, pictureOf, Weave, type WeaveOptions } from "./weave.ts"

/** Everything that the history can look like. */
export const scenarios = {
  ready: "A project of three people",
  alone: "One person",
  viewer: "Commenter or viewer",
  gap: "Complete only since a date",
  long: "Thousands of changed lines",
  blocked: "Something is in the way",
  slow: "Comparing takes two seconds",
  noPages: "Without pages",
  notice: "The notice in the editor",
  empty: "No history yet",
  noVersions: "Viewer, no named versions",
  loading: "Loading",
  failed: "Could not load",
  offline: "Offline",
} as const
export type Scenario = keyof typeof scenarios

const options: Partial<Record<Scenario, WeaveOptions>> = {
  alone: { isAlone: true },
  long: { isLong: true },
  blocked: { isBlocked: true },
  gap: { completeSince: 25 },
}

/** Called with what happened, for the tests. */
export type Log = (event: string, ...about: unknown[]) => void

export function Stage({
  scenario,
  log = () => {},
  overrides,
}: {
  scenario: Scenario
  log?: Log
  /** For the tests, in place of what the sample does. */
  overrides?: Partial<HistoryScreenProps>
}) {
  const [weave] = useState(() => new Weave(options[scenario]))
  const [version, changed] = useReducer((count: number) => count + 1, 0)
  const history = useMemo<HistoryData>(() => {
    void version
    const view = weave.view()
    const isEmpty = scenario === "empty" || scenario === "noVersions"
    return {
      ...view,
      ...(isEmpty && { sittings: [], versions: [], lastVisit: null }),
      ...(scenario === "viewer" && { sittings: [], deletedPassages: [] }),
      ...(scenario === "gap" && {
        earliest: 24,
        sittings: view.sittings.filter(({ from }) => from >= 24),
        versions: view.versions.filter(({ seq }) => seq >= 24),
      }),
    }
  }, [weave, version, scenario])
  const access =
    scenario === "viewer" || scenario === "noVersions" ? "read" : "edit"

  const [range, setRange] = useState<HistoryRange>(
    () => startingRange(history, access) ?? { from: 0, to: null }
  )
  const isSlow = scenario === "slow"
  const [arrived, setArrived] = useState(range)
  useEffect(() => {
    if (!isSlow) return
    const timer = setTimeout(() => setArrived(range), 2000)
    return () => clearTimeout(timer)
  }, [isSlow, range])
  const shownRange = isSlow ? arrived : range

  const [status, setStatus] = useState(scenario as string)
  const [meanwhile, setMeanwhile] = useState<readonly WrittenMeanwhile[]>([])
  const [isRestoring, setRestoring] = useState(false)
  const [isOpen, setOpen] = useState(scenario !== "notice")

  const tomWrites = () => {
    const text = " We checked this twice."
    weave.write("results", "station", text, "tom")
    changed()
    if (!isRestoring) return
    const file = history.files.find(({ id }) => id === "results")!
    setMeanwhile((all) => [
      ...all,
      { author: "tom", file: file.id, path: file.path, text: text.trim() },
    ])
  }

  if (!isOpen) {
    const { lastVisit } = history
    const others = people.filter(({ id }) => lastVisit!.changedBy.includes(id))
    const notice = {
      people: others,
      since: new Date(lastVisit!.at),
      onOpen: () => setOpen(true),
    }
    return (
      <main className="flex h-full flex-col gap-4 bg-sidebar p-2">
        <h1 className="sr-only">Editor</h1>
        <div className="flex">
          <HistoryNotice {...notice} />
        </div>
        <HistoryNotice {...notice} layout="bar" />
      </main>
    )
  }

  const isPlain =
    status === "loading" || status === "failed" || status === "offline"
  const screenStatus: HistoryStatus = isPlain
    ? status === "failed"
      ? { type: "failed", onRetry: () => setStatus("ready") }
      : { type: status as "loading" | "offline" }
    : {
        type: "ready",
        history,
        range,
        shown: {
          range: shownRange,
          comparison: weave.compare(
            shownRange.from,
            shownRange.to ?? weave.latest
          ),
        },
      }
  return (
    <div className="relative h-full">
      <HistoryScreen
        projectName="Tidal mixing in shallow estuaries"
        status={screenStatus}
        access={access}
        me={me}
        othersHere={scenario === "alone" ? [] : ["tom"]}
        onRangeChange={(range) => {
          log("range", range)
          setRange(range)
        }}
        onClose={() => {
          log("close")
          if (scenario === "notice") setOpen(false)
        }}
        onOpenFile={(file, line) => log("open", file, line)}
        onNameVersion={(name, moment) => {
          if (history.versions.some((version) => version.name === name))
            return "There is already a version with this name."
          weave.name(name, moment)
          changed()
          return null
        }}
        onRenameVersion={(id, name) => {
          weave.rename(id, name)
          changed()
          return null
        }}
        onDeleteVersion={(id) => {
          weave.forget(id)
          changed()
          return null
        }}
        onRevert={(comparison, change) => {
          log("revert", change)
          const answer = weave.revert(comparison, change)
          if (!answer.ok) return answer
          changed()
          return { ok: true, undo: undoing(answer.undo, changed) }
        }}
        onRestoreDialog={(isOpen) => {
          setRestoring(isOpen)
          setMeanwhile([])
        }}
        meanwhile={meanwhile}
        onRestore={({ moment, files, seen }) => {
          log("restore", moment, [...files])
          if (seen.length < meanwhile.length)
            return { ok: false, reason: "written-meanwhile" }
          const answer = weave.restore(moment, files)
          changed()
          return { ...answer, undo: undoing(answer.undo, changed) }
        }}
        colourLines={colourLines}
        renderPicture={picture}
        renderPages={
          scenario === "noPages"
            ? undefined
            : (pages) => <SamplePages {...pages} log={log} />
        }
        {...overrides}
      />
      <Button
        variant="outline"
        size="sm"
        data-tom
        // Focus stays where it is, as when someone else writes.
        onMouseDown={(event) => event.preventDefault()}
        className="fixed right-3 bottom-3 z-100 not-in-data-tools:hidden"
        onClick={tomWrites}
      >
        Tom writes
      </Button>
    </div>
  )
}

const undoing = (undo: () => void, changed: () => void) => () => {
  undo()
  changed()
}

const picture = (file: FileComparison, side: "before" | "after") => {
  const blob = file[side]
  return blob && <SamplePicture name={pictureOf(blob)} />
}

/** Stands in for the pages, which the shells will draw. */
function SamplePages({
  side,
  onSideChange,
  change,
  source,
  range,
  log,
}: HistoryPagesProps & { log: Log }) {
  const [top, setTop] = useState("")
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => log("source", source), [log, source])
  useEffect(
    () => source.onScroll(({ file, line }) => setTop(`${file}:${line}`)),
    [source]
  )
  return (
    <div ref={box} className="flex size-full flex-col text-sm">
      <div className="flex h-9.25 shrink-0 items-center justify-center border-b">
        <Segmented
          aria-label="Which state"
          segments={[
            { value: "before", label: "Before" },
            { value: "after", label: "Now" },
          ]}
          value={side}
          onChange={onSideChange}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-hidden bg-muted p-4">
        <div className="mx-auto h-full max-w-md bg-background p-8 panel-edge">
          <p>Here will be the pages.</p>
          <p className="text-muted-foreground">
            {side} · {range.from} to {range.to ?? "now"} · {describe(change)} ·{" "}
            {top || "not scrolled"}
          </p>
        </div>
      </div>
    </div>
  )
}
const describe = (change: Change | null) => change?.id ?? "no change"
