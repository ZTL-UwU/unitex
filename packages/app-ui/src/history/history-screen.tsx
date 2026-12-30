import type {
  Author,
  Change,
  Comparison,
  FileComparison,
  Moment,
} from "@unitex/history"
import type { FileId, NamedVersion } from "@unitex/project-model"
import { Button } from "@unitex/ui/components/button"
import { cn } from "@unitex/ui/lib/utils"
import {
  ArrowLeftIcon,
  BookmarkPlusIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CloudOffIcon,
  EqualIcon,
  HistoryIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "lucide-react"
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { ConfirmDialog } from "../dialogs/confirm-dialog.tsx"
import type { Refusal } from "../dialogs/text-dialog.tsx"
import { useDialog } from "../dialogs/use-dialog.ts"
import { Page } from "../frame/page.tsx"
import { useRegionFocus } from "../frame/region-focus.ts"
import { useFrameSize } from "../frame/use-frame-size.ts"
import { WindowBar } from "../frame/window-bar.tsx"
import { IconButton } from "../icon-button.tsx"
import { MoreMenu } from "../menu.tsx"
import { initials } from "../people/person-avatar.tsx"
import { Segmented } from "../segmented.tsx"
import { Message } from "../states/message.tsx"
import { useText } from "../text.ts"
import { useNow } from "../use-now.ts"
import { useFocusNext, useKeepFocus } from "./focus.ts"
import { type HistoryContextValue, HistoryProvider } from "./history-context.ts"
import {
  isAllowed,
  makeNames,
  makeTimeline,
  onlyVersions,
  sameRange,
  startingRange,
} from "./moments.ts"
import { NameVersionDialog } from "./name-dialog.tsx"
import { RestoreDialog, type RestoreTarget } from "./restore-dialog.tsx"
import { firstChange, isOfFile, placeOf } from "./rows.ts"
import {
  type Done,
  type Reveal,
  type SourceActions,
  SourceView,
} from "./source-view.tsx"
import { makeSourceLink } from "./source-link.ts"
import { useHistoryText } from "./text.ts"
import {
  type GoTo,
  type ListView,
  noFilter,
  type RowKey,
  sinceRow,
  sittingRow,
  TimeList,
  versionRow,
  wordingRow,
} from "./time-list.tsx"
import { ToolBar } from "./tool-bar.tsx"
import type {
  HistoryRange,
  HistoryScreenProps,
  HistoryView,
  HistoryStatus,
} from "./types.ts"

type Ready = Extract<HistoryStatus, { type: "ready" }>

/**
 * The history of a project, in place of the editor. It fills its parent. The
 * caller loads and compares, and this shows it and says what people want.
 */
export function HistoryScreen(props: HistoryScreenProps) {
  const text = useHistoryText()
  const common = useText()
  const { status, access } = props
  if (status.type === "ready") {
    const { sittings, versions } = status.history
    if (access === "read" ? versions.length > 0 : sittings.length > 0)
      return <OpenHistory {...props} {...status} />
  }
  const message = {
    loading: null,
    failed: {
      icon: <TriangleAlertIcon />,
      title: text.failed,
      detail: text.failedDetail,
    },
    offline: {
      icon: <CloudOffIcon />,
      title: text.offline,
      detail: text.offlineDetail,
    },
    ready:
      access === "read"
        ? {
            icon: <HistoryIcon />,
            title: text.noVersions,
            detail: text.noVersionsDetail,
          }
        : {
            icon: <HistoryIcon />,
            title: text.empty,
            detail: text.emptyDetail,
          },
  }[status.type]
  return (
    <WithoutHistory projectName={props.projectName} onClose={props.onClose}>
      {message ? (
        <div
          role={status.type === "failed" ? "alert" : "status"}
          className="size-full"
        >
          <Message
            {...message}
            actions={
              status.type === "failed" && (
                <Button onClick={status.onRetry}>{common.tryAgain}</Button>
              )
            }
          />
        </div>
      ) : (
        <Waiting>{text.loading}</Waiting>
      )}
    </WithoutHistory>
  )
}

/** Mostly this takes no time, and a text that flashes would be in the way. */
function Waiting({ children }: { children: string }) {
  return (
    <p
      role="status"
      className="flex size-full animate-in items-center justify-center text-sm text-muted-foreground delay-500 fade-in-0 fill-mode-backwards"
    >
      {children}
    </p>
  )
}

function WithoutHistory({
  projectName,
  onClose,
  children,
}: {
  projectName: string
  onClose: () => void
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  useKeepFocus(root)
  useEffect(() => root.current?.focus(), [])
  return (
    <div
      ref={root}
      tabIndex={-1}
      className="flex size-full flex-col bg-sidebar outline-none"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) onClose()
      }}
    >
      <HistoryBar projectName={projectName} onClose={onClose} />
      <Page>{children}</Page>
    </div>
  )
}

function HistoryBar({
  projectName,
  onClose,
  end,
  children,
}: {
  projectName: string
  onClose: () => void
  end?: ReactNode
  children?: ReactNode
}) {
  const text = useHistoryText()
  const isPhone = useFrameSize() !== "wide"
  return (
    <WindowBar
      start={
        isPhone ? (
          <IconButton label={text.backToEditor} onClick={onClose}>
            <ArrowLeftIcon />
          </IconButton>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            aria-keyshortcuts="Escape"
            onClick={onClose}
          >
            <ArrowLeftIcon data-icon="inline-start" />
            {text.backToEditor}
          </Button>
        )
      }
      middle={
        <h1
          title={projectName}
          className="min-w-0 truncate text-sm font-medium"
        >
          {isPhone ? text.history : projectName}
        </h1>
      }
      end={end}
    >
      {children}
    </WindowBar>
  )
}

/** What gets a name: a version, or a moment. Null is the present. */
interface Naming {
  version: NamedVersion | null
  moment: Moment | null
}

/** What is chosen in the comparison that is in view. */
interface Selection {
  change: string | null
  done: Done | null
  reveal: Reveal | null
}
/** The same for a comparison that is on its way. */
interface Next {
  range: HistoryRange
  change?: string | null
  done?: Done
}
const firstRow = "[data-times] [data-row]:not(:disabled)"

type Notice =
  { type: "restored"; text: string } | { type: "problem"; text: string }

const changesOf = (comparison: Comparison | null): Change[] =>
  comparison?.files.flatMap(({ changes }) => changes) ?? []

function OpenHistory({
  projectName,
  access,
  me,
  present = [],
  offline = false,
  othersHere = present.map((person) => person.id),
  history: known,
  range,
  shown: compared,
  onRangeChange,
  onClose,
  onOpenFile,
  onNameVersion,
  onRenameVersion,
  onDeleteVersion,
  onRevert,
  onRestore,
  onRestoreDialog,
  meanwhile = [],
  colourLines,
  renderPicture,
  renderPages,
  defaultView = "both",
  onViewChange,
}: HistoryScreenProps & Ready) {
  const text = useHistoryText()
  const common = useText()
  const now = useNow()
  const isPhone = useFrameSize() !== "wide"
  const canEdit = access === "edit"
  const history = useMemo(
    () => (canEdit ? known : onlyVersions(known)),
    [canEdit, known]
  )
  const shown =
    compared && isAllowed(compared.range, history.versions, access)
      ? compared
      : null
  /** What is in view. While something else is on its way, not yet that. */
  const viewed = shown?.range ?? range

  const context = useMemo<HistoryContextValue>(
    () => ({
      text,
      now,
      history,
      timeline: makeTimeline(history, text, now),
      names: makeNames(
        canEdit
          ? [
              ...history.people,
              ...present.filter(
                (p) => !history.people.some((author) => author.id === p.id)
              ),
            ]
          : [],
        me,
        text
      ),
      canEdit,
      me,
      files: new Map(history.files.map((file) => [file.id, file])),
      colourLines,
      renderPicture,
    }),
    [text, now, history, canEdit, me, colourLines, renderPicture, present]
  )
  const { timeline, names } = context
  const peopleOf = useCallback(
    (authors: readonly Author[]) =>
      names.isShown
        ? names
            .people(authors)
            .map(({ name, color }) => ({ initials: initials(name), color }))
        : [],
    [names]
  )

  // What the parts show
  const [chosenList, setList] = useState<ListView>({ type: "times" })
  const [chosenFilter, setFilter] = useState(noFilter)
  const list: ListView = canEdit ? chosenList : { type: "times" }
  const filter = canEdit ? chosenFilter : noFilter
  const [query, setQuery] = useState("")
  const [view, setViewHere] = useState(defaultView)
  const [side, setSide] = useState<"before" | "after">("after")
  const setView = (view: HistoryView) => {
    setViewHere(view)
    onViewChange?.(view)
  }
  const [isFull, setFull] = useState(false)
  /** Only on phones, where each has the whole screen. */
  const [screen, setScreen] = useState<"times" | "changes" | "pages">("changes")
  const [notice, setNotice] = useState<Notice | null>(null)
  const [row, setRow] = useState<{ range: HistoryRange; key: RowKey }>()

  const comparison = shown?.comparison ?? null
  const isCurrent = shown !== null && sameRange(shown.range, range)
  const changes = useMemo(() => changesOf(comparison), [comparison])

  const [selection, setSelection] = useState<Selection>({
    change: null,
    done: null,
    reveal: null,
  })
  const [next, setNext] = useState<Next | null>(null)
  const [selectedIn, setSelectedIn] = useState<HistoryRange | null>(null)
  if (shown && !(selectedIn && sameRange(selectedIn, shown.range))) {
    // The comparison of other moments is there.
    setSelectedIn(shown.range)
    const wanted = next && sameRange(next.range, shown.range) ? next : null
    if (wanted) setNext(null)
    setSelection({
      change: wanted?.done ? null : choose(wanted?.change),
      done: wanted?.done ?? null,
      reveal: { type: "change" },
    })
  }
  /** The wanted one if it is there, or the first. */
  function choose(wanted?: string | null) {
    return wanted && changes.some(({ id }) => id === wanted)
      ? wanted
      : firstChange(comparison?.files ?? [], filter.file)
  }
  // What was chosen can go away when others write, or come with the next parts.
  const isThere = changes.some(({ id }) => id === selection.change)
  const done = canEdit ? selection.done : null
  const active = isThere || done ? selection.change : choose()
  const index = changes.findIndex(({ id }) => id === active)
  const activeChange = changes[index] ?? null

  const root = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [link] = useState(makeSourceLink)
  useKeepFocus(root)
  const focusNext = useFocusNext(root)
  const regions = useRegionFocus()
  useEffect(() => {
    const row = root.current?.querySelector<HTMLElement>("[aria-current=true]")
    ;(row ?? root.current)?.focus({ preventScroll: true })
  }, [])

  const [said, setSaid] = useState("")
  /** For screen readers. The same text twice has to be read twice. */
  const say = (message: string) =>
    setSaid((last) => (last === message ? `${message}\u00a0` : message))

  // Which row of the list it is
  const computedRow = (): RowKey | null => {
    if (canEdit && range.to === null && range.from === history.lastVisit?.seq)
      return sinceRow
    const version = range.to === null && timeline.versionAt(range.from)
    if (version) return versionRow(version.id)
    const sitting = timeline.onlySitting(range)
    return sitting && sittingRow(sitting.to)
  }
  const currentRow =
    row && sameRange(row.range, range) ? row.key : computedRow()

  const mayStay = isAllowed(range, history.versions, access)
  const leave = useEffectEvent(() => {
    const start = startingRange(history, access)
    if (start) onRangeChange(start)
  })
  useEffect(() => {
    if (!mayStay) leave()
  }, [mayStay])

  // Going to other moments and changes
  const show = (next: Next) => {
    setNotice(null)
    if (shown && sameRange(next.range, shown.range)) {
      setSelection({
        change: next.done ? null : choose(next.change),
        done: next.done ?? null,
        reveal: { type: "change" },
      })
      setNext(null)
    } else setNext(next)
    if (!sameRange(next.range, range)) onRangeChange(next.range)
  }
  const goTo: GoTo = (range, { row, change }) => {
    setRow({ range, key: row })
    show({ range, change })
    setScreen((screen) => (screen === "times" ? "changes" : screen))
  }
  const select = (change: string, reveal: Reveal = { type: "change" }) =>
    setSelection({ change, done: null, reveal })
  const step = (by: 1 | -1) => {
    if (changes.length === 0) return
    const at = index < 0 ? 0 : (index + by + changes.length) % changes.length
    const change = changes[at]!
    select(change.id)
    const { path } = fileOf(change)!
    say(
      text.announce(
        path,
        text.sentence(
          change,
          names.isShown ? names.say(change.authors) : null,
          null
        ),
        canEdit
          ? text.period(new Date(change.start), new Date(change.end), now)
          : ""
      )
    )
  }
  const fileOf = (change: Change): FileComparison | undefined =>
    comparison?.files.find(({ id }) => id === change.file)

  // Bringing back
  const undos = useRef<
    {
      undo: () => void
      /** Where to go back to. Null stays at what is in view. */
      back: { range: HistoryRange; change: string | null } | null
    }[]
  >([])
  const revert = (change: Change) => {
    if (offline) return say(text.changesOffline)
    const file = fileOf(change)
    // What is in view can still be of other moments.
    if (!comparison || !file || !isCurrent) return
    const answer = onRevert(comparison, change.id)
    if (!answer.ok) {
      const why = text.whyNot(change.kind, answer.reason, range.to === null)
      setNotice({ type: "problem", text: why })
      return say(why)
    }
    undos.current.push({
      undo: answer.undo,
      back: { range, change: change.id },
    })
    const { files } = comparison
    const done: Done = {
      kind: change.kind,
      file,
      filesAbove: files.slice(0, files.indexOf(file)).map(({ id }) => id),
      place: isOfFile(change) ? null : placeOf(file.rows ?? [], change.id),
      wasPast: range.to !== null,
    }
    // It went into today's text, so that is what is shown.
    show({ range: { from: range.from, to: null }, done })
    focusNext("[data-undo]")
    say(`${text.reverted(change.kind, done.wasPast)} ${text.nothingElse}`)
  }
  const undo = () => {
    if (!canEdit) return
    if (offline) return say(text.changesOffline)
    const last = undos.current.pop()
    if (!last) return say(text.nothingToUndo)
    last.undo()
    say(text.undone)
    const { back } = last
    if (!back) return setNotice(null)
    show(back)
    // It is only there again in the next comparison.
    if (back.change && shown && sameRange(back.range, shown.range))
      select(back.change)
    focusNext(
      back.change
        ? `[data-revert="${CSS.escape(back.change)}"]`
        : "[data-active] [data-revert]"
    )
  }

  // Names of versions, and restoring
  const naming = useDialog<Naming>()
  /** Null once it was closed, even if the answer is still to come. */
  const askedName = useRef<Naming>(null)
  const deleting = useDialog<NamedVersion>()
  const restoring = useDialog<RestoreTarget>()
  const openNaming = (version: NamedVersion | null) => {
    const about = { version, moment: range.to }
    askedName.current = about
    naming.show(about)
  }
  const closeNaming = () => {
    askedName.current = null
    naming.close()
  }
  const showProblem = (text: string) => setNotice({ type: "problem", text })
  const saveName = async (name: string) => {
    const about = naming.about!
    const { version, moment } = about
    let refusal: Refusal
    try {
      refusal = offline
        ? text.changesOffline
        : await (version
            ? onRenameVersion(version.id, name)
            : onNameVersion(name, moment))
    } catch (error) {
      console.error(error)
      refusal = common.notDone
    }
    const isOpen = askedName.current === about
    if (refusal !== null) {
      if (isOpen) return refusal
      // Its dialog cannot say so any more.
      showProblem(refusal)
      return null
    }
    if (isOpen) closeNaming()
    say(text.savedAs(name))
    return null
  }
  const deleteVersion = async (id: string) => {
    try {
      const refusal = offline ? text.changesOffline : await onDeleteVersion(id)
      if (refusal !== null) showProblem(refusal)
    } catch (error) {
      console.error(error)
      showProblem(common.notDone)
    }
  }

  const targetOf = ({ from, to }: HistoryRange) => to ?? from
  const openRestore = (range: HistoryRange, file: FileId | null) =>
    restoring.show({
      id: (restoring.about?.id ?? 0) + 1,
      moment: targetOf(range),
      file,
    })
  const isRestoring = restoring.open && canEdit
  const tellRestoring = useEffectEvent((isOpen: boolean) =>
    onRestoreDialog?.(isOpen)
  )
  // Also when all of this goes away, such as without a connection.
  useEffect(() => {
    if (!isRestoring) return
    tellRestoring(true)
    return () => tellRestoring(false)
  }, [isRestoring])
  if (!canEdit) {
    // They must not come back with the role.
    if (naming.open) naming.close()
    if (deleting.open) deleting.close()
    if (restoring.open) restoring.close()
  }
  const canRestore =
    range.to !== null || !isCurrent || comparison!.files.length > 0

  const showPassage = (change: Change) => {
    if (!comparison) return
    const wordings = history.wordings(comparison, change.id)
    const newest = wordings[0]
    const path = fileOf(change)?.path
    if (!newest || !path) return
    setList({ type: "passage", path, wordings })
    setQuery("")
    const sitting = timeline.sittingAt(newest.sitting)
    if (sitting) {
      const to = sitting.to >= history.latest ? null : sitting.to
      goTo(
        { from: sitting.from, to },
        { row: wordingRow(newest.sitting), change: newest.change }
      )
    }
    setScreen("times")
    focusNext("[aria-current=true]")
  }
  const changeList = (type: "times" | "deleted") => {
    focusNext(
      type === "deleted"
        ? firstRow
        : list.type === "deleted"
          ? "[data-deleted-text]"
          : `[data-times] [aria-current=true], ${firstRow}`
    )
    setList({ type })
    setQuery("")
  }

  const handlers: SourceActions = {
    onChoose: select,
    onRevert: revert,
    onUndo: undo,
    onPassage: showPassage,
    onCompareWithNow: () => show({ range: { from: viewed.from, to: null } }),
    onOpenFile: (file) => {
      const isLinePresent = viewed.to === null && activeChange?.file === file
      const row =
        isLinePresent &&
        fileOf(activeChange)?.rows?.find(
          ({ change, line }) => change === activeChange.id && line !== null
        )
      onOpenFile(file, row ? row.line! : undefined)
    },
    onOnlyFile: (file) => {
      setFilter({ ...filter, file })
      setList({ type: "times" })
      setQuery("")
      setScreen("times")
      focusNext(firstRow)
    },
    onRestoreFile: (file) => openRestore(viewed, file),
    canRestoreFile: (file) =>
      history.restorePlan(targetOf(viewed)).some((step) => step.file === file),
  }
  const actions = useLatest(handlers)

  // Keys
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // React also brings here what happens in menus and dialogs.
    const pressed = event.target as HTMLElement
    if (event.defaultPrevented || !event.currentTarget.contains(pressed)) return
    // Such as Esc, which takes back what an input method suggests.
    if (event.nativeEvent.isComposing) return
    regions.handlers.onKeyDown(event)
    const { key, ctrlKey, metaKey, altKey, shiftKey } = event
    const isTyping = pressed.matches("input, textarea")
    const press = (action: () => void) => {
      event.preventDefault()
      action()
    }
    if (key === "F7") return press(() => step(shiftKey ? -1 : 1))
    if (key === "Escape") {
      return press(() => {
        if (query) {
          setQuery("")
          search.current?.focus()
        } else if (list.type !== "times") changeList("times")
        else if (isPhone && screen === "times") setScreen("changes")
        else onClose()
      })
    }
    if (isTyping || altKey) return
    if (ctrlKey || metaKey) {
      if (key.toLowerCase() === "z" && !shiftKey && canEdit) press(undo)
      return
    }
    switch (key.toLowerCase()) {
      case "j":
        return press(() => step(1))
      case "k":
        return press(() => step(-1))
      case "/":
        if (!canEdit) return
        return press(() => {
          setScreen("times")
          if (list.type === "passage") setList({ type: "times" })
          focusNext("[data-times] input")
        })
      case "b":
        if (renderPages)
          press(() => setSide(side === "before" ? "after" : "before"))
        return
      case "1":
      case "2":
      case "3":
        if (renderPages && !isPhone) {
          const views = ["source", "both", "pages"] as const
          press(() => setView(views[Number(key) - 1]!))
        }
    }
  }

  const deferredQuery = useDeferredValue(query)
  const result = useMemo(
    () => (deferredQuery.trim() ? history.search(deferredQuery) : null),
    [history, deferredQuery]
  )
  const times = (
    <TimeList
      isPhone={isPhone}
      view={list}
      onViewChange={changeList}
      current={currentRow}
      query={query}
      onQueryChange={setQuery}
      result={query.trim() ? result : null}
      filter={filter}
      onFilterChange={setFilter}
      goTo={goTo}
      onRename={openNaming}
      onDelete={deleting.show}
      search={search}
    />
  )

  const isEmpty = comparison?.files.length === 0 && !done
  const hasPages = renderPages !== undefined && !isEmpty
  const isSourceShown = isPhone
    ? screen !== "pages" || !hasPages
    : view !== "pages" || !hasPages
  const arePagesShown =
    comparison !== null &&
    hasPages &&
    (isPhone ? screen === "pages" : view !== "source")

  const noticeBar = notice && (canEdit || notice.type === "problem") && (
    <div role="status" className="shrink-0 border-b p-2">
      <Message
        layout="bar"
        icon={
          notice.type === "restored" ? <CheckIcon /> : <TriangleAlertIcon />
        }
        title={notice.text}
        actions={
          notice.type === "restored" && (
            <Button data-undo variant="outline" size="sm" onClick={undo}>
              {text.undo}
            </Button>
          )
        }
        onClose={notice.type === "problem" ? () => setNotice(null) : undefined}
      />
    </div>
  )
  const panel = (
    <>
      {noticeBar}
      <div className="flex min-h-0 flex-1">
        {isSourceShown && (
          <div className="min-w-0 flex-1">
            {!comparison ? (
              <Waiting>{text.comparing}</Waiting>
            ) : isEmpty ? (
              <div
                data-region
                data-source
                tabIndex={-1}
                role="status"
                className="size-full outline-none"
              >
                <Message
                  icon={<EqualIcon />}
                  title={text.noChanges}
                  detail={text.noChangesDetail}
                />
              </div>
            ) : (
              <SourceView
                comparison={comparison}
                range={shown!.range}
                active={active}
                done={done}
                reveal={isThere || done ? selection.reveal : null}
                isFull={isFull}
                isBusy={!isCurrent}
                actions={actions}
                link={link}
              />
            )}
          </div>
        )}
        {arePagesShown && (
          <section
            data-region
            tabIndex={-1}
            aria-label={text.pages}
            className={cn(
              "min-w-0 flex-1 outline-none",
              isSourceShown && "border-l"
            )}
          >
            {renderPages({
              view: isSourceShown || isPhone ? "both" : "pages",
              side,
              onSideChange: setSide,
              range: viewed,
              comparison,
              nameOf: timeline.nameOf,
              peopleOf,
              change: activeChange,
              onChoose: select,
              source: link.link,
            })}
          </section>
        )}
      </div>
    </>
  )

  const arrows = (
    <>
      <IconButton
        label={text.previousChange}
        variant="ghost"
        size="icon"
        onClick={() => step(-1)}
      >
        <ChevronUpIcon />
      </IconButton>
      <IconButton
        label={text.nextChange}
        variant="ghost"
        size="icon"
        onClick={() => step(1)}
      >
        <ChevronDownIcon />
      </IconButton>
    </>
  )
  const only = timeline.onlySitting(range)
  const rangeName = only
    ? text.fromTo(new Date(only.start), new Date(only.end), now)
    : `${timeline.nameOf(range.from)} → ${timeline.nameOf(range.to)}`

  return (
    <HistoryProvider value={context}>
      <div
        ref={root}
        tabIndex={-1}
        data-phone={isPhone || undefined}
        className="flex size-full flex-col bg-sidebar outline-none"
        onFocus={regions.handlers.onFocus}
        onKeyDown={onKeyDown}
      >
        <div data-region tabIndex={-1} className="shrink-0 outline-none">
          <HistoryBar
            projectName={projectName}
            onClose={onClose}
            end={
              canEdit &&
              (isPhone ? (
                <MoreMenu
                  label={text.more}
                  items={[
                    {
                      label: text.nameThisVersionMenu,
                      onSelect: () => openNaming(null),
                    },
                    ...(canRestore
                      ? [
                          {
                            label: text.restoreProject,
                            onSelect: () => openRestore(range, null),
                          },
                        ]
                      : []),
                  ]}
                />
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openNaming(null)}
                  >
                    <BookmarkPlusIcon data-icon="inline-start" />
                    {text.nameVersion}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canRestore}
                    onClick={() => openRestore(range, null)}
                  >
                    <RotateCcwIcon data-icon="inline-start" />
                    {text.restoreProject}
                  </Button>
                </>
              ))
            }
          >
            {isPhone && (
              <div className="flex flex-col gap-2 px-2 pb-2">
                <div className="flex items-center gap-1">
                  <Button
                    variant="outline"
                    aria-expanded={screen === "times"}
                    className="min-w-0 flex-1 justify-between"
                    onClick={() =>
                      setScreen(screen === "times" ? "changes" : "times")
                    }
                  >
                    <span className="truncate">{rangeName}</span>
                    <ChevronDownIcon />
                  </Button>
                  {screen !== "times" && arrows}
                </div>
                {hasPages && screen !== "times" && (
                  <Segmented
                    aria-label={text.show}
                    className="w-full"
                    segments={[
                      { value: "changes", label: text.changes },
                      { value: "pages", label: text.pages },
                    ]}
                    value={screen}
                    onChange={setScreen}
                  />
                )}
              </div>
            )}
          </HistoryBar>
          {offline && (
            <div
              role="status"
              className="px-3 pb-2 text-sm text-muted-foreground"
            >
              {canEdit ? text.changesOffline : common.offline}
            </div>
          )}
        </div>
        {isPhone ? (
          <main className="flex min-h-0 flex-1 flex-col border-t bg-background">
            {screen === "times" ? (
              <>
                {noticeBar}
                <nav
                  data-region
                  data-times
                  tabIndex={-1}
                  aria-label={text.times}
                  className="min-h-0 flex-1 px-1 pt-1 outline-none"
                >
                  {times}
                </nav>
              </>
            ) : (
              panel
            )}
          </main>
        ) : (
          <div className="flex min-h-0 flex-1 pr-2 pb-2">
            <nav
              data-region
              data-times
              tabIndex={-1}
              aria-label={text.times}
              className="w-68 shrink-0 outline-none on-window"
            >
              {times}
            </nav>
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-background panel-edge">
              <ToolBar
                range={range}
                onRangeChange={(range) => {
                  setRow(undefined)
                  show({ range })
                }}
                comparison={comparison}
                index={index}
                onStep={step}
                onChooseFile={(id) => {
                  if (view === "pages") setView("both")
                  const file = comparison?.files.find((file) => file.id === id)
                  const first = file?.changes[0]?.id
                  if (first) select(first, { type: "file", file: id })
                }}
                isFull={isFull}
                onFullChange={(isFull) => {
                  setFull(isFull)
                  setSelection({ ...selection, reveal: { type: "change" } })
                }}
                view={hasPages ? view : null}
                onViewChange={setView}
              />
              {panel}
            </main>
          </div>
        )}
        <p role="status" className="sr-only">
          {said}
        </p>
      </div>

      <NameVersionDialog
        open={naming.open && canEdit}
        moment={
          naming.about?.moment == null
            ? null
            : timeline.whenWas(naming.about.moment)
        }
        isForOthers={names.isShown}
        value={naming.about?.version?.name}
        onSave={saveName}
        onClose={closeNaming}
      />
      <ConfirmDialog
        open={deleting.open && canEdit}
        title={text.deleteVersion(deleting.about?.name ?? "")}
        detail={text.deleteVersionDetail}
        confirm={common.delete}
        destructive
        focusAfter={root}
        onConfirm={() => {
          const { id } = deleting.about!
          deleting.close()
          void deleteVersion(id)
        }}
        onClose={deleting.close}
      />
      <RestoreDialog
        open={isRestoring}
        target={restoring.about}
        meanwhile={meanwhile}
        othersHere={othersHere}
        onRestore={onRestore}
        onRestored={({ before, undo }, message, isOpen) => {
          const restored: Notice = { type: "restored", text: message }
          if (!isOpen) {
            // People do something else by now, and go on with that.
            undos.current.push({ undo, back: null })
            return setNotice(restored)
          }
          undos.current.push({ undo, back: { range, change: active } })
          restoring.close()
          setList({ type: "times" })
          setRow(undefined)
          show({ range: { from: before, to: null } })
          setScreen("changes")
          setNotice(restored)
        }}
        onLateProblem={showProblem}
        onClose={restoring.close}
        focusAfter={() =>
          root.current?.querySelector<HTMLElement>("[data-undo]") ?? null
        }
      />
    </HistoryProvider>
  )
}

/** The same functions each time, which do what the newest ones do. */
function useLatest(handlers: SourceActions): SourceActions {
  const latest = useRef(handlers)
  useLayoutEffect(() => {
    latest.current = handlers
  })
  return useMemo(
    () => ({
      onChoose: (...args) => latest.current.onChoose(...args),
      onRevert: (change) => latest.current.onRevert(change),
      onUndo: () => latest.current.onUndo(),
      onPassage: (change) => latest.current.onPassage(change),
      onCompareWithNow: () => latest.current.onCompareWithNow(),
      onOpenFile: (file) => latest.current.onOpenFile(file),
      onOnlyFile: (file) => latest.current.onOnlyFile(file),
      onRestoreFile: (file) => latest.current.onRestoreFile(file),
      canRestoreFile: (file) => latest.current.canRestoreFile(file),
    }),
    []
  )
}
