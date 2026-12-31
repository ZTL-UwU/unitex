import type {
  Change,
  Comparison,
  DiffRow,
  FileComparison,
  Moment,
} from "@unitex/history"
import type { FileId } from "@unitex/project-model"
import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import { cn } from "@unitex/ui/lib/utils"
import {
  CheckIcon,
  EllipsisIcon,
  HistoryIcon,
  UnfoldVerticalIcon,
} from "lucide-react"
import {
  memo,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { baseName } from "../files/file-name.tsx"
import { KindIcon } from "../files/file-tree.tsx"
import { IconButton } from "../icon-button.tsx"
import { Authors } from "./authors.tsx"
import { type ColourOf, DiffLines } from "./diff-lines.tsx"
import { useHistory } from "./history-context.ts"
import { NearProvider, useIsNear, useNearness } from "./near.ts"
import {
  type DonePlace,
  isOfFile,
  type Item,
  layOut,
  rowAt,
  textOf,
  wholeText,
  withoutChanges,
} from "./rows.ts"
import type { SourceLinkOwner } from "./source-link.ts"
import type { ColouredPiece } from "./types.ts"

/** What was just reverted. */
export interface Done {
  /** As it was compared before. */
  file: FileComparison
  /** The files that were above it. */
  filesAbove: readonly FileId[]
  /** Where in the text. Null for what is about the whole file. */
  place: DonePlace | null
  /** Older text was shown, and now it is today's. */
  wasPast: boolean
}

/** Brings something into view. A new object does it again. */
export type Reveal =
  /** The chosen change, or what was just done. */
  | { type: "change" }
  | { type: "file"; file: FileId }
  /** A line that was clicked stays where it is, whatever opens above it. */
  | { type: "keep"; file: FileId; row: number | null; top: number }

/** Heights in pixels of the name of a file, and of a row of its text. */
const HEADER = 37
const LINE = 21

/** Lines that are drawn or left out together. */
const BLOCK = 50

export interface SourceActions {
  onChoose: (change: string, keep?: Reveal) => void
  onRevert: (change: Change) => void
  onUndo: () => void
  onPassage: (change: Change) => void
  onCompareWithNow: () => void
  onOpenFile: (file: FileId) => void
  onOnlyFile: (file: FileId) => void
  onRestoreFile: (file: FileId) => void
  /** Whether it is not already as it was. */
  canRestoreFile: (file: FileId) => boolean
}

/** All changed files in one scroll. */
export function SourceView({
  comparison,
  range,
  active,
  done,
  reveal,
  isFull,
  isBusy,
  notice,
  actions,
  link,
}: {
  comparison: Comparison
  range: { from: Moment; to: Moment | null }
  active: string | null
  done: Done | null
  reveal: Reveal | null
  /** Unfolds all unchanged lines. */
  isFull: boolean
  /** Another comparison is on its way. */
  isBusy: boolean
  /** What happened, above the text. */
  notice?: ReactNode
  actions: SourceActions
  link: SourceLinkOwner
}) {
  const { text } = useHistory()
  const box = useRef<HTMLDivElement>(null)
  const observe = useNearness(box)
  useEffect(() => link.attach(box.current!), [link])
  useReveal(box, reveal, comparison, link)
  const { from, to } = range
  useLayoutEffect(() => () => link.letGo(), [link, comparison, from, to])

  // A file without changes is in no comparison, but what was just done in it is
  // still of interest.
  const files = useMemo(() => {
    const { files } = comparison
    if (!done || files.some(({ id }) => id === done.file.id)) return files
    const above = files.findLastIndex(({ id }) => done.filesAbove.includes(id))
    return files.toSpliced(above + 1, 0, withoutChanges(done.file))
  }, [comparison, done])

  const twins = useMemo(() => {
    const names = new Map<string, string>()
    for (const { path, changes } of comparison.files)
      for (const { id } of changes) names.set(id, baseName(path))
    return names
  }, [comparison])

  const onClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement
    const line = target.closest<HTMLElement>("[data-change]")
    // Buttons do something else, and people also select text to copy it.
    if (!line || target.closest("button")) return
    if (document.getSelection()?.isCollapsed === false) return
    const change = line.dataset.change!
    if (change === active) return
    const { index } = line.dataset
    actions.onChoose(change, {
      type: "keep",
      file: line.closest<HTMLElement>("[data-file]")!.dataset.file as FileId,
      row: index === undefined ? null : Number(index),
      top: line.getBoundingClientRect().top,
    })
  }

  return (
    <div className="flex size-full min-h-0 flex-col">
      {notice}
      <NearProvider value={observe}>
        {/* The keys choose changes too, see `useHistoryKeys`. */}
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events */}
        <div
          ref={box}
          data-region
          data-source
          tabIndex={0}
          role="region"
          aria-label={text.changesInSource}
          aria-busy={isBusy}
          onClick={onClick}
          className={cn(
            "relative min-h-0 flex-1 overflow-y-auto outline-none [overflow-anchor:none] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            // Mostly it takes no time, and a flash would be in the way.
            isBusy && "opacity-50 transition-opacity delay-300"
          )}
        >
          {files.map((file) => (
            <FileSection
              // What was unfolded is only so in this comparison.
              key={`${file.id} ${range.from} ${range.to}`}
              file={file}
              isPresent={range.to === null}
              active={
                file.changes.some(({ id }) => id === active) ? active : null
              }
              done={done?.file.id === file.id ? done : null}
              isFull={isFull}
              twins={twins}
              actions={actions}
            />
          ))}
          {/* So that the last change can also be near the top. */}
          <div aria-hidden className="h-[45%]" />
        </div>
      </NearProvider>
    </div>
  )
}

const FileSection = memo(function FileSection({
  file,
  isPresent,
  active,
  done,
  isFull,
  twins,
  actions,
}: {
  file: FileComparison
  isPresent: boolean
  active: string | null
  done: Done | null
  isFull: boolean
  /** Names of the files that changes are in. */
  twins: ReadonlyMap<string, string>
  actions: SourceActions
}) {
  const { text, canEdit, renderPicture } = useHistory()
  const box = useRef<HTMLElement>(null)
  const isNear = useIsNear(box)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const { rows, changes } = file
  const byId = useMemo(
    () => new Map(changes.map((change) => [change.id, change])),
    [changes]
  )
  const colourOf = useColours(file, isNear)
  const place = done?.place
  const items = useMemo(() => {
    const doneRow = place && rows ? rowAt(rows, place) : null
    return blocks(layOut(file, active, doneRow, { open, isFull }))
  }, [file, rows, active, place, open, isFull])

  const unfold = (event: MouseEvent, key: string) => {
    // The button goes away, and the focus should not be lost.
    box.current?.closest<HTMLElement>("[data-source]")?.focus({
      preventScroll: true,
    })
    event.stopPropagation()
    setOpen(new Set([...open, key]))
  }
  const bar = (change: Change, isAtTop = false) => (
    <ChangeBar
      key={change.id}
      change={change}
      isActive={change.id === active}
      isAtTop={isAtTop}
      isPresent={isPresent}
      otherFile={(change.twin && twins.get(change.twin)) ?? null}
      actions={actions}
    />
  )
  const ofFile = changes.filter(isOfFile)

  return (
    <section
      ref={box}
      data-file={file.id}
      aria-label={file.path}
      className="border-b"
    >
      <header className="sticky top-0 z-10 flex h-[37px] items-center gap-2 border-b bg-background pr-1.5 pl-3.5">
        <KindIcon name={baseName(file.path)} />
        <h3
          title={file.path}
          className={cn(
            "mr-auto truncate text-sm font-medium",
            file.status === "deleted" && "line-through decoration-removed"
          )}
        >
          {file.path}
        </h3>
        {canEdit && <FileMenu file={file} actions={actions} />}
      </header>
      {ofFile.map((change) => bar(change, true))}
      {done && !done.place && (
        <DoneBar done={done} isAtTop onUndo={actions.onUndo} />
      )}
      {!rows && (file.before || file.after) && (
        <div className="border-t">
          {file.before && file.after && changes.length > 0 ? (
            // The gap is the line between them.
            <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-px bg-border">
              <Picture title={text.pictureBefore} className="bg-removed-line">
                {renderPicture(file, "before")}
              </Picture>
              <Picture
                title={isPresent ? text.pictureNow : text.pictureAfter}
                className="bg-inserted-line"
              >
                {renderPicture(file, "after")}
              </Picture>
            </div>
          ) : (
            renderPicture(file, file.after ? "after" : "before")
          )}
        </div>
      )}
      {items.map((item, index) => {
        switch (item.type) {
          case "rows":
            return (
              <DiffLines
                key={`rows ${item.start}`}
                rows={rows!}
                start={item.start}
                end={item.end}
                changes={byId}
                active={
                  rows!
                    .slice(item.start, item.end)
                    .some(({ change }) => change !== null && change === active)
                    ? active
                    : null
                }
                isWanted={/^(change|done)$/.test(items[index - 1]?.type ?? "")}
                colourOf={colourOf}
              />
            )
          case "skipped":
          case "rest":
            return (
              <FoldedLines
                key={item.key}
                item={item}
                onOpen={(event) => unfold(event, item.key)}
              />
            )
          case "change":
            return bar(byId.get(item.change)!)
          case "done":
            return (
              done && <DoneBar key="done" done={done} onUndo={actions.onUndo} />
            )
        }
      })}
    </section>
  )
})

/** Cuts long runs, always at the same lines, so that few are drawn again. */
function blocks(items: readonly Item[]): Item[] {
  return items.flatMap((item) => {
    if (item.type !== "rows") return item
    const parts: Item[] = []
    for (let { start } = item; start < item.end;) {
      const end = Math.min(item.end, (Math.floor(start / BLOCK) + 1) * BLOCK)
      parts.push({ type: "rows", start, end })
      start = end
    }
    return parts
  })
}

function FoldedLines({
  item,
  onOpen,
}: {
  item: Extract<Item, { type: "skipped" | "rest" }>
  onOpen: (event: MouseEvent) => void
}) {
  const { text } = useHistory()
  if (item.type === "rest" && item.of === "deletion") {
    return (
      <button
        type="button"
        className="block w-full bg-removed-line py-0.5 pl-[58px] text-left text-sm text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset in-data-phone:pl-[34px]"
        onClick={onOpen}
      >
        {text.moreDeleted(item.count)}
      </button>
    )
  }
  return (
    <button
      type="button"
      data-folded
      className="my-0.5 flex h-7 w-full items-center gap-2.5 bg-muted/50 pl-[34px] text-left text-xs text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset in-data-phone:h-10 in-data-phone:pl-3.5"
      onClick={onOpen}
    >
      <UnfoldVerticalIcon className="size-3.5" />
      {item.type === "skipped"
        ? text.unchangedLines(item.count)
        : text.moreLines(item.count)}
    </button>
  )
}

const barStyle =
  "relative flex min-h-10 flex-wrap items-center gap-2 bg-muted py-1.5 pr-2 pl-[39px] text-sm select-none in-data-phone:pl-3.5"
/** At the start of the chosen one, and of what was just done. */
const barMark = "shadow-[inset_3px_0_0_var(--foreground)]"

/** Who made a change, when, and what can be done about it. */
function ChangeBar({
  change,
  isActive,
  isAtTop,
  isPresent,
  otherFile,
  actions,
}: {
  change: Change
  isActive: boolean
  isAtTop: boolean
  /** Whether it is compared with today's text. */
  isPresent: boolean
  /** Of the other end of a move. */
  otherFile: string | null
  actions: SourceActions
}) {
  const { text, names, canEdit, offline, now } = useHistory()
  const { twin, revert } = change
  return (
    <div
      data-change={change.id}
      data-bar
      data-active={isActive || undefined}
      className={cn(
        barStyle,
        isAtTop && "cursor-pointer pl-3.5",
        isActive ? barMark : "bg-background"
      )}
    >
      <Authors authors={change.authors} />
      <p className="min-w-30 flex-1 wrap-anywhere">
        {text.sentence(
          change,
          names.isShown ? names.say(change.authors) : null,
          otherFile
        )}{" "}
        {canEdit && (
          <span className="text-muted-foreground">
            {text.period(new Date(change.start), new Date(change.end), now)}
          </span>
        )}
      </p>
      {twin && otherFile && (
        <Button
          variant="ghost"
          size="sm"
          className="in-data-phone:h-9"
          onClick={() => actions.onChoose(twin)}
        >
          {text.goThere}
        </Button>
      )}
      {canEdit && !isOfFile(change) && (
        <IconButton
          label={text.passageHistory}
          className="in-data-phone:size-9"
          onClick={() => actions.onPassage(change)}
        >
          <HistoryIcon />
        </IconButton>
      )}
      {canEdit &&
        (revert === "possible" ? (
          <Button
            data-revert={change.id}
            variant="outline"
            size="sm"
            className="in-data-phone:h-9 aria-disabled:opacity-50"
            disabled={offline}
            // It would lose the focus.
            focusableWhenDisabled
            onClick={() => actions.onRevert(change)}
          >
            {text.revert}
          </Button>
        ) : (
          <>
            <span className="text-xs text-muted-foreground">
              {text.whyNot(revert, isPresent)}
            </span>
            {revert === "changed-since" && !isPresent && (
              <Button
                data-revert={change.id}
                variant="outline"
                size="sm"
                className="in-data-phone:h-9"
                onClick={actions.onCompareWithNow}
              >
                {text.compareWithNow}
              </Button>
            )}
          </>
        ))}
    </div>
  )
}

function DoneBar({
  done,
  isAtTop = false,
  onUndo,
}: {
  done: Done
  isAtTop?: boolean
  onUndo: () => void
}) {
  const { text, offline } = useHistory()
  return (
    <div data-done className={cn(barStyle, barMark, isAtTop && "pl-3.5")}>
      <CheckIcon aria-hidden className="mx-1 size-4 shrink-0" />
      <p className="min-w-30 flex-1">{text.reverted(done.wasPast)}</p>
      <Button
        data-undo
        variant="outline"
        size="sm"
        className="in-data-phone:h-9 aria-disabled:opacity-50"
        disabled={offline}
        focusableWhenDisabled
        onClick={onUndo}
      >
        {text.undo}
      </Button>
    </div>
  )
}

function Picture({
  title,
  className,
  children,
}: {
  title: string
  className: string
  children: ReactNode
}) {
  return (
    <figure className="flex min-w-0 flex-col bg-background">
      <figcaption
        className={cn(
          "border-b px-3.5 py-1 text-xs text-muted-foreground",
          className
        )}
      >
        {title}
      </figcaption>
      <div className="grid flex-1">{children}</div>
    </figure>
  )
}

function FileMenu({
  file,
  actions,
}: {
  file: FileComparison
  actions: SourceActions
}) {
  const { text } = useHistory()
  const label = text.moreFor(baseName(file.path))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            title={label}
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        <FileMenuItems file={file.id} actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Drawn only while the menu is open, because it asks what would change. */
function FileMenuItems({
  file,
  actions,
}: {
  file: FileId
  actions: SourceActions
}) {
  const { text, files, offline } = useHistory()
  return (
    <>
      <DropdownMenuItem
        disabled={!files.get(file)?.exists}
        onClick={() => actions.onOpenFile(file)}
      >
        {text.openInEditor}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => actions.onOnlyFile(file)}>
        {text.onlyThisFile}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={offline || !actions.canRestoreFile(file)}
        onClick={() => actions.onRestoreFile(file)}
      >
        {text.restoreFile}
      </DropdownMenuItem>
    </>
  )
}

/** Asks for the colours of a file when it comes near. */
function useColours({ path, rows }: FileComparison, isNear: boolean): ColourOf {
  const { colourLines } = useHistory()
  const [colours, setColours] = useState<Colours | null>(null)
  useEffect(() => {
    if (!isNear || !rows || !colourLines) return
    let isGone = false
    void loadColours(rows, (lines) => colourLines(path, lines)).then(
      (colours) => isGone || setColours(colours),
      // The text can be read without them.
      () => {}
    )
    return () => void (isGone = true)
  }, [isNear, rows, path, colourLines])
  return useCallback(
    (row) =>
      colours?.byRow.get(row) ??
      // Until those of the present rows are there: most lines are the same.
      colours?.byText.get(wholeText(row)),
    [colours]
  )
}
interface Colours {
  byRow: ReadonlyMap<DiffRow, readonly ColouredPiece[]>
  byText: ReadonlyMap<string, readonly ColouredPiece[]>
}

async function loadColours(
  rows: readonly DiffRow[],
  load: (
    lines: readonly string[]
  ) => Promise<readonly (readonly ColouredPiece[])[] | null>
): Promise<Colours> {
  const byRow = new Map<DiffRow, readonly ColouredPiece[]>()
  const byText = new Map<string, readonly ColouredPiece[]>()
  const colour = async (
    side: "earlier" | "later",
    lines: readonly DiffRow[]
  ) => {
    const coloured = await load(lines.map(({ pieces }) => textOf(pieces, side)))
    coloured?.forEach((pieces, index) => {
      const row = lines[index]!
      if (side === "earlier" && row.kind !== "removed") return
      byRow.set(row, pieces)
      byText.set(wholeText(row), pieces)
    })
  }
  await colour(
    "later",
    rows.filter(({ line }) => line !== null)
  )
  if (rows.some(({ kind }) => kind === "removed")) {
    await colour(
      "earlier",
      rows.filter(({ lineBefore }) => lineBefore !== null)
    )
  }
  return { byRow, byText }
}

/** How far below the top something is shown that people should look at. */
const lookAt = (box: HTMLElement) => Math.min(110, box.clientHeight * 0.25)

/** Goes back a little if the name of the file covers half a line. */
function showWholeLine(box: HTMLElement) {
  const edge = box.getBoundingClientRect().top + HEADER
  // Also lines that are not drawn yet, because they will be equally high.
  for (const part of box.querySelectorAll("[data-lines], [data-folded]")) {
    const { top, bottom } = part.getBoundingClientRect()
    if (bottom <= edge) continue
    const hidden = edge - top
    if (hidden > 0)
      box.scrollBy(0, -(part.matches("[data-lines]") ? hidden % LINE : hidden))
    return
  }
}

function useReveal(
  box: RefObject<HTMLElement | null>,
  reveal: Reveal | null,
  comparison: Comparison,
  link: SourceLinkOwner
) {
  const last = useRef<Reveal>(null)
  useLayoutEffect(() => {
    const element = box.current
    if (!element || !reveal || last.current === reveal) return
    const scrollTo = (target: Element | null, offset: number) => {
      // It can come with the next comparison.
      if (!target) return
      last.current = reveal
      link.letGo()
      element.scrollBy(0, target.getBoundingClientRect().top - offset)
      if (reveal.type === "change") showWholeLine(element)
    }
    const top = element.getBoundingClientRect().top
    if (reveal.type === "change") {
      scrollTo(
        element.querySelector("[data-done], [data-bar][data-active]"),
        top + lookAt(element)
      )
      return
    }
    const section = element.querySelector(
      `[data-file="${CSS.escape(reveal.file)}"]`
    )
    if (reveal.type === "file") return scrollTo(section, top)
    scrollTo(
      reveal.row === null
        ? (section?.querySelector("[data-bar][data-active]") ?? null)
        : (section?.querySelector(`[data-index="${reveal.row}"]`) ?? null),
      reveal.top
    )
  }, [box, reveal, comparison, link])
}
