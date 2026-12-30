import type {
  DeletedPassage,
  Moment,
  SearchResult,
  Sitting,
  Wording,
} from "@unitex/history"
import type { FileId, NamedVersion, ProjectPath } from "@unitex/project-model"
import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@unitex/ui/components/input-group"
import { cn } from "@unitex/ui/lib/utils"
import {
  BookmarkIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  HistoryIcon,
  ListFilterIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { baseName } from "../files/file-name.tsx"
import { IconButton } from "../icon-button.tsx"
import { MoreMenu } from "../menu.tsx"
import { moveRowFocus } from "../roving-focus.ts"
import { useText } from "../text.ts"
import { Authors } from "./authors.tsx"
import { DayButton } from "./day-picker.tsx"
import { useHistory } from "./history-context.ts"
import { groupSittings, monthKey, rangeOf } from "./moments.ts"
import { daysAgo } from "./text.ts"
import type { HistoryRange } from "./types.ts"

/** What the list is showing. */
export type ListView =
  | { type: "times" }
  | { type: "deleted" }
  | { type: "passage"; path: ProjectPath; wordings: readonly Wording[] }

export interface TimeFilter {
  person: string | null
  file: FileId | null
}
export const noFilter: TimeFilter = { person: null, file: null }

/** Names the row that was chosen, because several can lead to one range. */
export type RowKey = string
export const sinceRow: RowKey = "since"
export const versionRow = (id: string): RowKey => `version:${id}`
export const sittingRow = (to: Moment): RowKey => `sitting:${to}`

export type GoTo = (
  range: HistoryRange,
  /** Which row it was, and which change to show. */
  from: { row: RowKey; change?: string | null }
) => void

/** Results of one kind before someone asks for all. */
const FEW = 8

/** The left side: all the moments there are, and what was deleted. */
export function TimeList({
  isPhone,
  view,
  onViewChange,
  current,
  query,
  onQueryChange,
  result,
  filter,
  onFilterChange,
  goTo,
  onRename,
  onDelete,
  search,
}: {
  isPhone: boolean
  view: ListView
  onViewChange: (view: "times" | "deleted") => void
  current: RowKey | null
  query: string
  onQueryChange: (query: string) => void
  /** Null without a query. */
  result: SearchResult | null
  filter: TimeFilter
  onFilterChange: (filter: TimeFilter) => void
  goTo: GoTo
  onRename: (version: NamedVersion) => void
  onDelete: (version: NamedVersion) => void
  search: RefObject<HTMLInputElement | null>
}) {
  const { text, history, canEdit, now } = useHistory()
  /** Months that someone opened. */
  const [months, setMonths] = useState<ReadonlySet<string>>(new Set())
  const body = useRef<HTMLDivElement>(null)
  const isTimes = view.type === "times"
  const isSearching = query.trim() !== ""

  useEffect(() => {
    body.current
      ?.querySelector("[aria-current=true]")
      ?.scrollIntoView({ block: "nearest" })
  }, [current])

  const goToDay = (day: Date) => {
    const sitting = history.sittings.findLast(
      ({ start }) => daysAgo(new Date(start), day) >= 0
    )
    if (!sitting) return
    onQueryChange("")
    onFilterChange(noFilter)
    setMonths(new Set([...months, monthKey(new Date(sitting.start))]))
    goTo(rangeOf(sitting, history.latest), { row: sittingRow(sitting.to) })
  }
  const title = {
    times: isPhone ? text.chooseTime : text.history,
    deleted: text.deletedText,
    passage: text.thisPassage,
  }[view.type]
  const searchLabel = isTimes ? text.searchHistory : text.searchDeleted

  return (
    <div className="flex size-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 pr-1 pl-4">
        {isTimes ? (
          !isPhone && <HistoryIcon aria-hidden className="size-4 shrink-0" />
        ) : (
          <IconButton
            label={text.backToTimes}
            className="-ml-3"
            onClick={() => onViewChange("times")}
          >
            <ChevronLeftIcon />
          </IconButton>
        )}
        <h2 className="mr-auto truncate px-1 text-sm font-medium">{title}</h2>
        {isTimes && canEdit && (
          <DayButton
            selected={
              current?.startsWith("sitting:")
                ? dateOfRow(current, history.sittings)
                : undefined
            }
            onChoose={goToDay}
          />
        )}
      </div>

      {canEdit && view.type !== "passage" && (
        <div className="flex shrink-0 flex-col gap-1.5 px-2 pt-0.5 pb-2">
          <InputGroup className="bg-muted in-data-phone:h-10">
            <InputGroupInput
              ref={search}
              type="text"
              inputMode="search"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown") return
                const row = body.current?.querySelector<HTMLElement>(
                  "[data-row]:not(:disabled)"
                )
                if (!row) return
                event.preventDefault()
                row.focus()
              }}
            />
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupAddon align="inline-end">
              <FilterMenu filter={filter} onChange={onFilterChange} />
            </InputGroupAddon>
          </InputGroup>
          <FilterChips filter={filter} onChange={onFilterChange} />
        </div>
      )}

      <div
        ref={body}
        // Its rows have a mark around them when they have the focus.
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pt-0.5 pb-12"
        onKeyDown={(event) => {
          if (event.currentTarget.contains(event.target as Node))
            moveRowFocus(event)
        }}
      >
        {view.type === "passage" ? (
          <Passage
            path={view.path}
            wordings={view.wordings}
            current={current}
            goTo={goTo}
          />
        ) : view.type === "deleted" ? (
          <Deleted
            passages={result ? result.deleted : history.deletedPassages}
            query={query}
            filter={filter}
            current={current}
            goTo={goTo}
          />
        ) : isSearching ? (
          result && (
            <Results
              key={query}
              result={result}
              query={query}
              filter={filter}
              current={current}
              goTo={goTo}
            />
          )
        ) : (
          <Times
            filter={filter}
            current={current}
            goTo={goTo}
            months={months}
            onMonthsChange={setMonths}
            onDeleted={() => onViewChange("deleted")}
            onRename={onRename}
            onDelete={onDelete}
            now={now}
          />
        )}
      </div>
    </div>
  )
}

function dateOfRow(row: RowKey, sittings: readonly Sitting[]) {
  const sitting = sittings.find(({ to }) => sittingRow(to) === row)
  return sitting && new Date(sitting.start)
}

const rowStyle =
  "w-full shrink-0 cursor-default rounded-lg px-2 text-left text-sm outline-none select-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=true]:bg-muted"

/** A row of two lines, with something at its start. */
function TimeRow({
  lead,
  title,
  detail,
  isCurrent = false,
  className,
  ...props
}: Omit<ComponentProps<"button">, "title"> & {
  lead: ReactNode
  title: ReactNode
  detail?: ReactNode
  isCurrent?: boolean
}) {
  return (
    <button
      type="button"
      data-row
      aria-current={isCurrent}
      className={cn(
        rowStyle,
        "group/row flex min-h-11 items-center gap-2.5 py-1 in-data-phone:min-h-13",
        className
      )}
      {...props}
    >
      <span className="flex w-8 shrink-0 justify-center text-muted-foreground [&>svg]:size-4">
        {lead}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate group-aria-[current=true]/row:font-medium">
          {title}
        </span>
        {detail && (
          <span className="truncate text-xs text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
    </button>
  )
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <h3 className="shrink-0 px-2 pt-3 pb-1 text-xs text-muted-foreground">
      {children}
    </h3>
  )
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="px-2 py-2 text-sm text-muted-foreground">{children}</p>
}

function Times({
  filter,
  current,
  goTo,
  months,
  onMonthsChange,
  onDeleted,
  onRename,
  onDelete,
  now,
}: {
  filter: TimeFilter
  current: RowKey | null
  goTo: GoTo
  months: ReadonlySet<string>
  onMonthsChange: (months: ReadonlySet<string>) => void
  onDeleted: () => void
  onRename: (version: NamedVersion) => void
  onDelete: (version: NamedVersion) => void
  now: Date
}) {
  const common = useText()
  const { text, history, canEdit, names, timeline } = useHistory()
  const { lastVisit, versions, completeSince } = history
  const isFiltered = filter.person !== null || filter.file !== null
  const groups = useMemo(
    () =>
      groupSittings(
        history.sittings.filter((sitting) => isFitting(sitting, filter)),
        now
      ),
    [history.sittings, filter, now]
  )
  const lost = history.deletedPassages.filter(({ replaced }) => !replaced)
  const newestFirst = useMemo(
    () => versions.toSorted((a, b) => b.seq - a.seq),
    [versions]
  )

  return (
    <>
      {canEdit && !isFiltered && (
        <>
          {lastVisit && (
            <TimeRow
              lead={<HistoryIcon />}
              title={text.sinceLastVisit}
              detail={[
                text.daysAgo(new Date(lastVisit.at), now),
                ...(names.isShown
                  ? [
                      lastVisit.changedBy.length > 0
                        ? names.sayShort(lastVisit.changedBy)
                        : text.nobodyElse,
                    ]
                  : []),
              ].join(" · ")}
              isCurrent={current === sinceRow}
              onClick={() =>
                goTo({ from: lastVisit.seq, to: null }, { row: sinceRow })
              }
            />
          )}
          <TimeRow
            data-deleted-text
            lead={<Trash2Icon />}
            title={text.deletedText}
            detail={text.passages(lost.length)}
            onClick={onDeleted}
          />
        </>
      )}
      {!isFiltered && versions.length > 0 && (
        <>
          <GroupLabel>{text.namedVersions}</GroupLabel>
          {newestFirst.map((version) => (
            <div key={version.id} className="group/version relative shrink-0">
              <TimeRow
                lead={<BookmarkIcon />}
                title={version.name}
                detail={[
                  text.capital(text.day(dateOfVersion(version, timeline), now)),
                  ...(canEdit && names.isShown && version.createdBy
                    ? [text.capital(names.sayShort([version.createdBy]))]
                    : []),
                ].join(" · ")}
                className={canEdit ? "pr-10" : undefined}
                isCurrent={current === versionRow(version.id)}
                onClick={() =>
                  goTo(
                    { from: version.seq, to: null },
                    { row: versionRow(version.id) }
                  )
                }
              />
              {canEdit && (
                <span className="absolute top-1/2 right-1.5 -translate-y-1/2 opacity-0 group-focus-within/version:opacity-100 group-hover/version:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:opacity-100">
                  <MoreMenu
                    label={text.versionActions(version.name)}
                    items={[
                      {
                        label: common.rename,
                        onSelect: () => onRename(version),
                      },
                      {
                        label: common.delete,
                        destructive: true,
                        onSelect: () => onDelete(version),
                      },
                    ]}
                  />
                </span>
              )}
            </div>
          ))}
        </>
      )}
      {canEdit && groups.length === 0 && <Quiet>{text.noneFit}</Quiet>}
      {groups.map((group, index) => {
        const rows = () =>
          group.sittings.map((sitting) => (
            <SittingRow
              key={sitting.to}
              sitting={sitting}
              isDayShown={group.type === "month"}
              isCurrent={current === sittingRow(sitting.to)}
              goTo={goTo}
            />
          ))
        if (group.type === "day") {
          return (
            <section key={group.key} className="contents">
              <GroupLabel>{text.dayGroup(group.date, now)}</GroupLabel>
              {rows()}
            </section>
          )
        }
        const isOpen = isFiltered || months.has(group.key)
        const Chevron = isOpen ? ChevronDownIcon : ChevronRightIcon
        return (
          <section key={group.key} className="contents">
            <button
              type="button"
              data-row
              aria-expanded={isOpen}
              disabled={isFiltered}
              className={cn(
                rowStyle,
                "flex min-h-8 items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground in-data-phone:min-h-10",
                index > 0 && groups[index - 1]!.type === "day" && "mt-2"
              )}
              onClick={() => {
                const next = new Set(months)
                if (!next.delete(group.key)) next.add(group.key)
                onMonthsChange(next)
              }}
            >
              <Chevron className="size-3.5" />
              <span className="mr-auto">
                {text.month(
                  group.date,
                  now,
                  monthKey(group.date) === monthKey(now)
                )}
              </span>
              {group.sittings.length}
            </button>
            {isOpen && rows()}
          </section>
        )
      })}
      {completeSince && !isFiltered && (
        <p className="px-2 pt-4 text-xs text-muted-foreground">
          {text.completeSince(new Date(completeSince.at), now)}
        </p>
      )}
    </>
  )
}

/** When the project was so, which can be before it got the name. */
const dateOfVersion = (
  version: NamedVersion,
  timeline: ReturnType<typeof useHistory>["timeline"]
) => new Date(timeline.timeOf(version.seq) ?? version.createdAt)

const isFitting = (
  { authors, files }: Pick<Sitting, "authors" | "files">,
  { person, file }: TimeFilter
) =>
  (person === null || authors.includes(person)) &&
  (file === null || files.includes(file))

function SittingRow({
  sitting,
  isDayShown,
  isCurrent,
  goTo,
}: {
  sitting: Sitting
  isDayShown: boolean
  isCurrent: boolean
  goTo: GoTo
}) {
  const { text, history, names, now } = useHistory()
  const start = new Date(sitting.start)
  return (
    <TimeRow
      lead={
        names.isShown && names.people(sitting.authors).length > 0 ? (
          <Authors authors={sitting.authors} />
        ) : (
          <HistoryIcon />
        )
      }
      title={
        sitting.title ? text.sittingTitle(sitting.title) : text.nothingLeft
      }
      detail={[
        ...(names.isShown
          ? [text.capital(names.sayShort(sitting.authors))]
          : []),
        isDayShown ? text.capital(text.when(start, now)) : text.clock(start),
      ].join(" · ")}
      isCurrent={isCurrent}
      onClick={() =>
        goTo(rangeOf(sitting, history.latest), { row: sittingRow(sitting.to) })
      }
    />
  )
}

/** A row that quotes some text. */
function TextRow({
  isCurrent,
  children,
  detail,
  onClick,
}: {
  isCurrent: boolean
  children: ReactNode
  detail: ReactNode
  onClick: () => void
}) {
  return (
    <button
      type="button"
      data-row
      aria-current={isCurrent}
      className={cn(rowStyle, "flex flex-col gap-1 py-2.5")}
      onClick={onClick}
    >
      <span className="line-clamp-3 wrap-anywhere">{children}</span>
      <span className="flex max-w-full items-center gap-1.5 text-xs text-muted-foreground">
        {detail}
      </span>
    </button>
  )
}

function Deleted({
  passages,
  query,
  filter,
  current,
  goTo,
}: {
  passages: readonly DeletedPassage[]
  query: string
  filter: TimeFilter
  current: RowKey | null
  goTo: GoTo
}) {
  const { text } = useHistory()
  const isSearching = query.trim() !== ""
  const fitting = passages.filter((passage) =>
    isPassageFitting(passage, isSearching, filter)
  )
  if (fitting.length === 0) {
    const isAll = !isSearching && filter.person === null && filter.file === null
    return <Quiet>{isAll ? text.noDeleted : text.noDeletedFits}</Quiet>
  }
  return fitting.map((passage) => (
    <DeletedRow
      key={passage.id}
      passage={passage}
      query={query}
      isCurrent={current === `deleted:${passage.id}`}
      goTo={goTo}
    />
  ))
}

/** What was only reworded is not lost, but a search finds it. */
const isPassageFitting = (
  { replaced, author, file }: DeletedPassage,
  isSearching: boolean,
  filter: TimeFilter
) =>
  (isSearching || !replaced) &&
  isFitting({ authors: [author], files: [file] }, filter)

function DeletedRow({
  passage,
  query,
  isCurrent,
  goTo,
}: {
  passage: DeletedPassage
  query: string
  isCurrent: boolean
  goTo: GoTo
}) {
  const { text, now, timeline, history } = useHistory()
  const { at, author, path, replaced, wholeFile } = passage
  return (
    <TextRow
      isCurrent={isCurrent}
      detail={
        <>
          <Authors authors={[author]} isNamed />
          <span className="truncate">
            {text.deletedAt(new Date(at), now, replaced)}
            {!wholeFile && ` · ${baseName(path)}`}
          </span>
        </>
      }
      onClick={() => {
        // All since just before it went, so it is in its place in today's text.
        const from =
          timeline.sittingAt(passage.sitting)?.from ?? history.earliest
        goTo(
          { from, to: null },
          { row: `deleted:${passage.id}`, change: passage.change }
        )
      }}
    >
      {wholeFile && <span className="font-medium">{baseName(path)} </span>}
      <Found text={passage.text} query={query} />
    </TextRow>
  )
}

const wordsOf = (query: string) => query.trim().split(/\s+/).filter(Boolean)

/** A part of a text around the first word that was searched, with marks. */
function Found({ text, query }: { text: string; query: string }) {
  const words = wordsOf(query).map((word) => word.toLowerCase())
  const line = text.replace(/\s+/g, " ").trim()
  const first = words[0] ? line.toLowerCase().indexOf(words[0]) : -1
  let start = 0
  if (first > 60) {
    // Behind a space, if there is one before the word.
    const space = line.indexOf(" ", first - 40)
    start = space >= 0 && space < first ? space + 1 : first - 40
  }
  const shown = line.slice(start, start + 220)
  if (words.length === 0) return shown
  const pattern = words
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")
  return (
    <>
      {start > 0 && "… "}
      {shown.split(new RegExp(`(${pattern})`, "gi")).map((part, index) =>
        index % 2 === 0 ? (
          part
        ) : (
          <mark key={index} className="rounded-xs bg-found text-inherit">
            {part}
          </mark>
        )
      )}
    </>
  )
}

function Results({
  result,
  query,
  filter,
  current,
  goTo,
}: {
  result: SearchResult
  query: string
  filter: TimeFilter
  current: RowKey | null
  goTo: GoTo
}) {
  const { text, history, now, timeline } = useHistory()
  const [all, setAll] = useState<ReadonlySet<string>>(new Set())
  const isFiltered = filter.person !== null || filter.file !== null
  const words = wordsOf(query).map((word) => word.toLowerCase())

  const deleted = result.deleted
    .filter((passage) => isPassageFitting(passage, true, filter))
    .map((passage) => (
      <DeletedRow
        key={passage.id}
        passage={passage}
        query={query}
        isCurrent={current === `deleted:${passage.id}`}
        goTo={goTo}
      />
    ))
  const added = result.added
    .filter(({ authors, file }) =>
      isFitting({ authors, files: [file] }, filter)
    )
    .map((found) => {
      const key = `added:${found.sitting}:${found.change}`
      const sitting = timeline.sittingAt(found.sitting)
      return (
        <TextRow
          key={key}
          isCurrent={current === key}
          detail={
            <>
              <Authors authors={found.authors} isNamed />
              <span className="truncate">
                {text.addedAt(new Date(found.at), now)} · {baseName(found.path)}
              </span>
            </>
          }
          onClick={() =>
            sitting &&
            goTo(rangeOf(sitting, history.latest), {
              row: key,
              change: found.change,
            })
          }
        >
          <Found text={found.text} query={query} />
        </TextRow>
      )
    })
  const versions = isFiltered
    ? []
    : history.versions
        .filter(({ name }) =>
          words.every((word) => name.toLowerCase().includes(word))
        )
        .toReversed()
        .map((version) => (
          <TimeRow
            key={version.id}
            lead={<BookmarkIcon />}
            title={<Found text={version.name} query={query} />}
            detail={text.capital(
              text.day(dateOfVersion(version, timeline), now)
            )}
            isCurrent={current === versionRow(version.id)}
            onClick={() =>
              goTo(
                { from: version.seq, to: null },
                { row: versionRow(version.id) }
              )
            }
          />
        ))
  const sittings = result.sittings.flatMap((moment) => {
    const sitting = timeline.sittingAt(moment)
    if (!sitting || !isFitting(sitting, filter)) return []
    return (
      <SittingRow
        key={moment}
        sitting={sitting}
        isDayShown
        isCurrent={current === sittingRow(sitting.to)}
        goTo={goTo}
      />
    )
  })

  const parts = [
    { name: text.deletedText, rows: deleted },
    { name: text.addedText, rows: added },
    { name: text.times, rows: [...versions, ...sittings] },
  ].filter(({ rows }) => rows.length > 0)
  if (parts.length === 0)
    return <Quiet>{text.nothingFound(query.trim())}</Quiet>
  return parts.map(({ name, rows }) => (
    <section key={name} className="contents">
      <GroupLabel>{name}</GroupLabel>
      {all.has(name) ? rows : rows.slice(0, FEW)}
      {rows.length > FEW && !all.has(name) && (
        <button
          type="button"
          data-row
          className={cn(rowStyle, "min-h-8 text-xs text-muted-foreground")}
          onClick={(event) => {
            // The next row takes its place, and the focus.
            const { parentElement: section } = event.currentTarget
            const list = section!.parentElement!
            const index = [...list.querySelectorAll("[data-row]")].indexOf(
              event.currentTarget
            )
            setAll(new Set([...all, name]))
            requestAnimationFrame(() =>
              list.querySelectorAll<HTMLElement>("[data-row]")[index]?.focus()
            )
          }}
        >
          {text.showMore(rows.length - FEW)}
        </button>
      )}
    </section>
  ))
}

/** How one passage was worded over time. */
function Passage({
  path,
  wordings,
  current,
  goTo,
}: {
  path: ProjectPath
  wordings: readonly Wording[]
  current: RowKey | null
  goTo: GoTo
}) {
  const { text, now, names, timeline, history } = useHistory()
  return (
    <>
      <p className="px-2 pb-1 text-xs text-muted-foreground">
        {baseName(path)} · {text.changedTimes(Math.max(0, wordings.length - 1))}
      </p>
      {wordings.map(({ sitting: moment, change, at, authors, ...wording }) => {
        const key = wordingRow(moment)
        const sitting = timeline.sittingAt(moment)
        const when = text.day(new Date(at), now)
        return (
          <button
            key={key}
            type="button"
            data-row
            aria-current={current === key}
            className={cn(rowStyle, "flex flex-col gap-1.5 py-2.5")}
            onClick={() =>
              sitting &&
              goTo(rangeOf(sitting, history.latest), { row: key, change })
            }
          >
            <span className="flex max-w-full items-center gap-2">
              <Authors authors={authors} />
              <span className="truncate">
                {names.isShown && (
                  <span className="font-medium">
                    {text.capital(names.sayShort(authors))}{" "}
                  </span>
                )}
                <span className="text-xs text-muted-foreground">
                  {wording.isFirst && `${text.wroteThis}, `}
                  {when}
                </span>
              </span>
            </span>
            <span className="text-[13px] leading-5 wrap-anywhere">
              {wording.pieces.map(({ text, state }, index) => {
                if (state === "same" || wording.isFirst) return text
                return state === "added" ? (
                  <ins key={index} className="mark-inserted">
                    {text}
                  </ins>
                ) : (
                  <del key={index} className="mark-removed">
                    {text}
                  </del>
                )
              })}
            </span>
          </button>
        )
      })}
    </>
  )
}
export const wordingRow = (sitting: Moment): RowKey => `wording:${sitting}`

function FilterMenu({
  filter,
  onChange,
}: {
  filter: TimeFilter
  onChange: (filter: TimeFilter) => void
}) {
  const { text, history, names, me } = useHistory()
  const common = useText()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <IconButton label={text.filter} size="icon-xs">
            <ListFilterIcon className="size-4!" />
          </IconButton>
        }
      />
      <DropdownMenuContent
        align="end"
        className="max-h-[min(var(--available-height),28rem)] w-60"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>{common.files}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            aria-label={common.files}
            value={filter.file ?? ""}
            onValueChange={(file: string) =>
              onChange({ ...filter, file: (file as FileId) || null })
            }
          >
            <DropdownMenuRadioItem value="" closeOnClick>
              {text.allFiles}
            </DropdownMenuRadioItem>
            {history.files.map(({ id, path, exists }) => (
              <DropdownMenuRadioItem
                key={id}
                value={id}
                title={path}
                closeOnClick
              >
                <span className="truncate">{baseName(path)}</span>
                {!exists && (
                  <span className="ml-auto text-xs text-muted-foreground">
                    {text.fileGone}
                  </span>
                )}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {names.isShown && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>{text.people}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                aria-label={text.people}
                value={filter.person ?? ""}
                onValueChange={(person: string) =>
                  onChange({ ...filter, person: person || null })
                }
              >
                <DropdownMenuRadioItem value="" closeOnClick>
                  {text.everyone}
                </DropdownMenuRadioItem>
                {history.people.map(({ id, name }) => (
                  <DropdownMenuRadioItem key={id} value={id} closeOnClick>
                    <span className="truncate">
                      {id === me ? text.you : name}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function FilterChips({
  filter,
  onChange,
}: {
  filter: TimeFilter
  onChange: (filter: TimeFilter) => void
}) {
  const { text, history, me, files } = useHistory()
  const person = history.people.find(({ id }) => id === filter.person)
  const file = filter.file && files.get(filter.file)
  if (!person && !file) return null
  const chips = [
    ...(person
      ? [
          {
            key: "person",
            name: person.id === me ? text.you : person.name,
            without: { ...filter, person: null },
          },
        ]
      : []),
    ...(file
      ? [
          {
            key: "file",
            name: baseName(file.path),
            without: { ...filter, file: null },
          },
        ]
      : []),
  ]
  return (
    <div className="flex flex-wrap gap-1">
      {chips.map(({ key, name, without }) => (
        <Button
          key={key}
          variant="outline"
          size="xs"
          aria-label={text.removeFilter(name)}
          className="max-w-full"
          onClick={() => onChange(without)}
        >
          <span className="truncate">{name}</span>
          <XIcon data-icon="inline-end" />
        </Button>
      ))}
    </div>
  )
}
