import {
  BuildingPages,
  EngineFailed,
  type HistoryPagesProps,
  NoEngine,
  NoPagesYet,
  type PageError,
  PagesDoNotBuild,
  PagesInstead,
  PagesLackSomething,
  PreviewPanel,
  Segmented,
  SomethingMissing,
  useHistoryText,
} from "@unitex/app-ui"
import type { Diagnostic, PageLocation } from "@unitex/compiler-api"
import type { Comparison, Moment } from "@unitex/history"
import {
  PagesBar,
  PreviewNotice,
  type PreviewController,
  PreviewPages,
  usePreviewValue,
} from "@unitex/preview"
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react"

import type { NoPages, PastBuilds, PastState } from "../past/builds.ts"
import {
  makeMarks,
  makeScrollMap,
  otherLine,
  type PageMarks,
  type ScrollMap,
  type Side,
} from "../past/marks.ts"
import { useStore } from "../store.ts"

/** What the pages tell. */
interface PagesListener {
  onChoose: (change: string) => void
  onScroll: (moment: Moment, top: PageLocation) => void
}

/** Viewers stay when the pages are not in view, so this is between the two. */
export function createPagesHub() {
  const nobody: PagesListener = { onChoose: () => {}, onScroll: () => {} }
  let listener = nobody
  return {
    tell: {
      onChoose: (change) => listener.onChoose(change),
      onScroll: (moment, top) => listener.onScroll(moment, top),
    } satisfies PagesListener,
    listen(next: PagesListener) {
      listener = next
      return () => void (listener = nobody)
    },
  }
}

type Props = HistoryPagesProps & {
  builds: PastBuilds
  hub: ReturnType<typeof createPagesHub>
  /** Of two moments, as in the comparison that is in view. */
  compare: (from: Moment, to: Moment) => Comparison | null
}

/** The pages beside or in place of the source. */
export function HistoryPages(props: Props) {
  const { builds, hub, view, side, range, comparison, source } = props
  const { from, to } = comparison
  const isNow = range.to === null
  const state = useStore(builds)
  const text = useHistoryText()

  useEffect(
    () =>
      builds.want(
        side === "before" && view === "both" ? [from, to] : [to, from],
        isNow ? to : null
      ),
    [builds, view, side, from, to, isNow]
  )
  useEffect(() => () => builds.want([], null), [builds])

  const before = usePane(props, state, "before")
  const after = usePane(props, state, "after")
  const isDouble = view === "pages"
  const shown = isDouble
    ? [before, after]
    : [side === "before" ? before : after]

  // The other state begins at the same text, wherever that is on its pages.
  const lastSide = useRef(side)
  /** The change that was scrolled to, and in which of the two. */
  const revealed = useRef<{ key: string; sides: Set<Side> } | null>(null)
  useEffect(() => {
    if (lastSide.current === side) return
    lastSide.current = side
    const [old, next] = side === "before" ? [after, before] : [before, after]
    if (isDouble || !old.preview || !next.preview) return
    next.preview.setZoom(old.preview.getState().zoom)
    const top = old.preview.position()
    const place = old.lineAt(top)
    if (!place || !next.scrollTo(place)) next.preview.scrollTo(top)
    revealed.current?.sides.add(side)
  })
  const active = props.change?.id ?? null
  useEffect(() => {
    if (active === null) return
    const key = `${from} ${active}`
    if (revealed.current?.key !== key)
      revealed.current = { key, sides: new Set() }
    // When only the pages are new, the reader stays where they are.
    for (const { side, preview, marks } of shown) {
      if (!preview || !marks || revealed.current.sides.has(side)) continue
      revealed.current.sides.add(side)
      const place = marks.places.get(active)
      if (place) preview.reveal(place)
    }
    const { sides } = revealed.current
    for (const pane of shown) {
      const other = shown.find(({ side }) => side !== pane.side)
      if (!pane.instead || sides.has(pane.side) || !other?.preview) continue
      if (!sides.has(other.side)) continue
      sides.add(pane.side)
      pane.preview?.scrollTo(other.preview.position())
    }
  })

  /** Follows what someone scrolls, in the lines of the later state. */
  const follow = (
    leader: Pane | null,
    place: ReturnType<ScrollMap["lineAt"]>
  ) => {
    if (!place) return
    if (leader && !isDouble) source.scrollTo(place)
    for (const pane of shown) if (pane !== leader) pane.scrollTo(place)
  }
  const onPagesScroll = useEffectEvent((moment: Moment, top: PageLocation) => {
    const pane = shown.find((pane) => pane.own?.moment === moment)
    if (pane) follow(pane, pane.lineAt(top))
    // Of these no lines are known, but they are mostly alike.
    for (const other of shown)
      if (other !== pane && other.instead) other.preview?.scrollTo(top)
  })
  const onSourceScroll = useEffectEvent((place: Parameters<typeof follow>[1]) =>
    follow(null, place)
  )
  const onChoose = useEffectEvent((change: string) => props.onChoose(change))
  useEffect(() => {
    const stopPages = hub.listen({
      onScroll: (moment, top) => onPagesScroll(moment, top),
      onChoose: (change) => onChoose(change),
    })
    const stopSource = source.onScroll((place) => onSourceScroll(place))
    return () => {
      stopPages()
      stopSource()
    }
  }, [hub, source])

  const names: Record<Side, string> = {
    before: props.nameOf(range.from),
    after: props.nameOf(range.to),
  }
  const zoom = (by: 1 | -1) => {
    for (const { preview } of shown) {
      if (by > 0) preview?.zoomIn()
      else preview?.zoomOut()
    }
  }
  if (isDouble) {
    return (
      <div className="flex size-full">
        {[before, after].map((pane) => (
          <div
            key={pane.side}
            role="group"
            aria-label={names[pane.side]}
            className="min-w-0 flex-1 not-first:border-l"
          >
            <PaneView
              {...props}
              pane={pane}
              state={state}
              name={names[pane.side]}
              bar={
                <PagesBar
                  preview={pane.preview}
                  hidden={pane.preview === null}
                  title={
                    <span className="truncate px-2.5 text-sm font-medium">
                      {names[pane.side]}
                    </span>
                  }
                  onZoom={pane === after ? zoom : undefined}
                />
              }
            />
          </div>
        ))}
      </div>
    )
  }
  const [pane] = shown as [Pane]
  return (
    <PaneView
      {...props}
      pane={pane}
      state={state}
      name={names[side]}
      bar={
        <PagesBar
          preview={pane.preview}
          hidden={pane.preview === null}
          onZoom={zoom}
        >
          <Segmented
            aria-label={text.whichPages}
            segments={[
              { value: "before", label: text.pictureBefore },
              {
                value: "after",
                label: isNow ? text.pictureNow : text.pictureAfter,
              },
            ]}
            value={side}
            onChange={props.onSideChange}
            className="h-7"
          />
        </PagesBar>
      }
    />
  )
}

interface Pane {
  side: Side
  /** What is on the screen, whatever moment it is of. */
  preview: PreviewController | null
  /** Set if that is the wanted moment, or the present one a moment ago. */
  own: { moment: Moment } | null
  marks: PageMarks | null
  /** Whose pages are there in place of those that do not build. */
  instead: Moment | null
  /** Both in the lines of the later state. */
  lineAt: ScrollMap["lineAt"]
  /** False if the file is not on its pages. */
  scrollTo: (place: NonNullable<ReturnType<ScrollMap["lineAt"]>>) => boolean
}

/** One of the two states on its pages, with its marks. */
function usePane(
  { comparison, range, change, compare, peopleOf }: Props,
  { results, nearest, lastNow, previous }: PastState,
  side: Side
): Pane {
  const wanted = side === "before" ? comparison.from : comparison.to
  // While people write, the present state is a little behind.
  const isBehind =
    side === "after" &&
    range.to === null &&
    !results.has(wanted) &&
    lastNow !== null &&
    results.has(lastNow)
  const moment = isBehind ? lastNow : wanted
  const result = results.get(moment)
  const instead = nearest.get(moment)?.moment ?? null
  const other = instead === null ? undefined : results.get(instead)
  const found =
    result?.type === "pages" ? result : other?.type === "pages" ? other : null

  /** Stays until something else can be shown. */
  const [last, setLast] = useState<PreviewController | null>(null)
  if (found && found.preview !== last) setLast(found.preview)
  // A state that does not build says so. It has no pages, also not old ones.
  const isWaiting = !found && result === undefined
  const isLastThere =
    last !== null &&
    (previous.includes(last) ||
      [...results.values()].some(
        (result) => result.type === "pages" && result.preview === last
      ))
  const preview = found?.preview ?? (isWaiting && isLastThere ? last : null)

  const lines = result?.type === "pages" ? result.lines : null
  const { from } = comparison
  const compared = useMemo(
    () => (isBehind ? compare(from, moment) : comparison),
    [isBehind, compare, comparison, from, moment]
  )
  const marks = useMemo<PageMarks | null>(
    () => lines && compared && makeMarks(compared, side, lines, peopleOf),
    [compared, side, lines, peopleOf]
  )
  const map = useMemo(() => lines && makeScrollMap(lines), [lines])

  const active = change?.id ?? null
  useEffect(() => {
    preview?.setMarks(marks?.marks ?? [], active)
  }, [preview, marks, active])
  usePlaceOfLast(preview)

  return {
    side,
    preview,
    marks,
    own: result?.type === "pages" ? { moment } : null,
    instead: other ? instead : null,
    lineAt(top) {
      const place = map?.lineAt(top)
      if (!place || !compared || side === "after") return place ?? null
      const { file, line } = place
      return { file, line: otherLine(compared, file, line, "after") }
    },
    scrollTo({ file, line }) {
      if (!map || !compared || !preview) return false
      const own =
        side === "after" ? line : otherLine(compared, file, line, "before")
      const place = map.placeOf(file, own)
      if (place) preview.scrollTo(place)
      return place !== null
    },
  }
}

/** New pages begin where the reader was in those before. */
function usePlaceOfLast(preview: PreviewController | null) {
  const last = useRef<PreviewController | null>(null)
  useEffect(() => {
    if (!preview) return
    const before = last.current
    last.current = preview
    if (!before || before === preview) return
    preview.setZoom(before.getState().zoom)
    preview.scrollTo(before.position())
  }, [preview])
}

/** The pages of one state, and what there is to say above or instead. */
function PaneView({
  pane,
  state,
  name,
  bar,
  ...props
}: Props & { pane: Pane; state: PastState; name: string; bar: ReactNode }) {
  const { preview, side } = pane
  return (
    <PreviewPanel
      controls={bar}
      notice={<PaneNotice {...{ pane, state, name }} {...props} />}
    >
      {preview ? (
        <PreviewPages preview={preview} />
      ) : (
        <Instead key={side} {...{ pane, state, name }} {...props} />
      )}
    </PreviewPanel>
  )
}

type PartProps = Props & { pane: Pane; state: PastState; name: string }

/** The moment that a side should show, and what is known of it. */
function resultOf({ pane, state, comparison }: PartProps) {
  const wanted = pane.side === "before" ? comparison.from : comparison.to
  const moment = pane.own?.moment ?? wanted
  return { moment, result: state.results.get(moment) }
}

function PaneNotice(props: PartProps) {
  const { pane, state, name, nameOf } = props
  const { moment, result } = resultOf(props)
  if (!pane.preview) return null
  if (!result) {
    const { building } = state
    return (
      <BuildingPages
        moment={name}
        stage={building?.moment === moment ? building.stage : "queued"}
        hasPages
      />
    )
  }
  if (result.type === "none") {
    if (pane.instead === null) return null
    return (
      <PagesInstead
        moment={name}
        instead={nameOf(pane.instead)}
        errors={errorsOf(result.why)}
      />
    )
  }
  return (
    <>
      <FailedViewer preview={pane.preview} />
      <PagesLackSomething
        errors={result.errors.map(inShort)}
        files={result.missing}
      />
    </>
  )
}

/** The viewer itself can give up, as in the editor. */
function FailedViewer({ preview }: { preview: PreviewController }) {
  const failed = usePreviewValue(preview, (state) => state.failed)
  return failed && <PreviewNotice preview={preview} />
}

/** What takes the place of the pages. */
function Instead(props: PartProps) {
  const { state, name, builds } = props
  const { moment, result } = resultOf(props)
  const { building, nearest } = state
  if (result?.type !== "none") {
    const stage = building?.moment === moment ? building.stage : "queued"
    return <BuildingPages moment={name} stage={stage} hasPages={false} />
  }
  const { why } = result
  const onRetry = () => builds.retry(moment)
  const search = {
    isSearching: nearest.get(moment)?.isSearching ?? false,
    onStop: () => builds.stopSearch(moment),
  }
  switch (why.type) {
    case "empty":
      return <NoPagesYet />
    case "project":
      if (why.problem === "meta") return <NoPagesYet />
      return <PagesDoNotBuild moment={name} reason={why.problem} {...search} />
    case "errors":
      return (
        <PagesDoNotBuild
          moment={name}
          reason="errors"
          errors={errorsOf(why)}
          {...search}
        />
      )
    case "no-engine": {
      const missing = why.choice.unavailable.flatMap(({ missing }) => missing)
      return missing.length > 0 ? (
        <SomethingMissing items={missing} onRetry={onRetry} />
      ) : (
        <NoEngine
          language={why.language === "typst" ? "Typst" : "LaTeX"}
          onRetry={onRetry}
        />
      )
    }
    case "failed": {
      const { failure } = why.failure
      if (failure.reason === "missing")
        return <SomethingMissing items={failure.missing} onRetry={onRetry} />
      if (search.isSearching)
        return <PagesDoNotBuild moment={name} reason="errors" {...search} />
      return (
        <EngineFailed
          engine={why.engine}
          reason={failure.reason}
          offline={!navigator.onLine}
          onRetry={onRetry}
        />
      )
    }
  }
}

const errorsOf = (why: NoPages): PageError[] =>
  why.type === "errors"
    ? why.errors
        // How TeX says that there are no pages, which people see anyway.
        .filter(({ message }) => !message.startsWith("==>"))
        .map(inShort)
    : []

/** Compilers say more in the lines below the first. */
const inShort = ({ file, range, message }: Diagnostic): PageError => ({
  path: file === null ? null : file.in === "project" ? file.path : file.name,
  line: range?.line ?? null,
  message: message.split("\n")[0]!.slice(0, 200),
})
