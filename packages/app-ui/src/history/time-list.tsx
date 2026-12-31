import type { DeletedPassage, Moment, Sitting, Wording } from "@unitex/history"
import type { FileId, NamedVersion } from "@unitex/project-model"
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
import { cn } from "@unitex/ui/lib/utils"
import {
  TagIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  HistoryIcon,
  ListFilterIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import {
  type ComponentProps,
  type ReactNode,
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
  | { type: "passage"; wordings: readonly Wording[] }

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

/** The left side: all the moments there are, and what was deleted. */
export function TimeList({
  isPhone,
  view,
  onViewChange,
  current,
  filter,
  onFilterChange,
  goTo,
  onRename,
  onDelete,
}: {
  isPhone: boolean
  view: ListView
  onViewChange: (view: "times" | "deleted") => void
  current: RowKey | null
  filter: TimeFilter
  onFilterChange: (filter: TimeFilter) => void
  goTo: GoTo
  onRename: (version: NamedVersion) => void
  onDelete: (version: NamedVersion) => void
}) {
  const { text, history, canEdit, now } = useHistory()
  /** Months that someone opened. */
  const [months, setMonths] = useState<ReadonlySet<string>>(new Set())
  const body = useRef<HTMLDivElement>(null)
  const isTimes = view.type === "times"
  // A new project has nothing to choose from yet.
  const hasFilters = history.files.length > 1 || history.people.length > 1
  const [first] = history.sittings
  const last = history.sittings.at(-1)
  const hasDays =
    !!first &&
    !!last &&
    daysAgo(new Date(first.start), new Date(last.start)) > 0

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
    onFilterChange(noFilter)
    setMonths(new Set([...months, monthKey(new Date(sitting.start))]))
    goTo(rangeOf(sitting, history.latest), { row: sittingRow(sitting.to) })
  }
  const title = {
    times: isPhone ? text.chooseTime : text.history,
    deleted: text.deletedText,
    passage: text.thisPassage,
  }[view.type]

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
        {canEdit && hasFilters && view.type !== "passage" && (
          <FilterMenu filter={filter} onChange={onFilterChange} />
        )}
        {isTimes && canEdit && hasDays && (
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
        <FilterChips filter={filter} onChange={onFilterChange} />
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
          <Passage wordings={view.wordings} current={current} goTo={goTo} />
        ) : view.type === "deleted" ? (
          <Deleted filter={filter} current={current} goTo={goTo} />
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

/** A row of two lines, with something at its start, or of only one. */
function TimeRow({
  lead,
  title,
  detail,
  aside,
  isCurrent = false,
  className,
  ...props
}: Omit<ComponentProps<"button">, "title"> & {
  lead?: ReactNode
  title: ReactNode
  detail?: ReactNode
  /** A few words at the end of the first line. */
  aside?: ReactNode
  isCurrent?: boolean
}) {
  return (
    <button
      type="button"
      data-row
      aria-current={isCurrent}
      className={cn(
        rowStyle,
        "group/row flex items-center gap-2.5 py-1",
        lead
          ? "min-h-11 in-data-phone:min-h-13"
          : "min-h-8 in-data-phone:min-h-10",
        className
      )}
      {...props}
    >
      {lead && (
        <span className="flex w-8 shrink-0 justify-center text-muted-foreground [&>svg]:size-4">
          {lead}
        </span>
      )}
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
      {aside && (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {aside}
        </span>
      )}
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
  const { text, history, canEdit, offline, names, timeline } = useHistory()
  const { lastVisit, versions } = history
  const isFiltered = filter.person !== null || filter.file !== null
  const groups = useMemo(
    () =>
      groupSittings(
        history.sittings.filter((sitting) => isFitting(sitting, filter)),
        now
      ),
    [history.sittings, filter, now]
  )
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
          {history.deletedPassages.some(({ replaced }) => !replaced) && (
            <TimeRow
              data-deleted-text
              lead={<Trash2Icon />}
              title={text.deletedText}
              onClick={onDeleted}
            />
          )}
        </>
      )}
      {!isFiltered && versions.length > 0 && (
        <>
          <GroupLabel>{text.tags}</GroupLabel>
          {newestFirst.map((version) => (
            <div key={version.id} className="group/version relative shrink-0">
              <TimeRow
                lead={<TagIcon />}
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
                    label={text.tagActions(version.name)}
                    items={[
                      {
                        label: common.rename,
                        disabled: offline,
                        onSelect: () => onRename(version),
                      },
                      {
                        label: common.delete,
                        disabled: offline,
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
  const row = {
    title: sitting.title ? text.sittingTitle(sitting.title) : text.nothingLeft,
    isCurrent,
    onClick: () =>
      goTo(rangeOf(sitting, history.latest), { row: sittingRow(sitting.to) }),
  }
  if (!names.isShown) {
    const day = text.capital(text.day(start, now))
    return <TimeRow {...row} aside={isDayShown ? day : text.clock(start)} />
  }
  return (
    <TimeRow
      {...row}
      lead={
        names.people(sitting.authors).length > 0 ? (
          <Authors authors={sitting.authors} />
        ) : (
          <HistoryIcon />
        )
      }
      detail={[
        text.capital(names.sayShort(sitting.authors)),
        isDayShown ? text.capital(text.when(start, now)) : text.clock(start),
      ].join(" · ")}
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
  filter,
  current,
  goTo,
}: {
  filter: TimeFilter
  current: RowKey | null
  goTo: GoTo
}) {
  const { text, history } = useHistory()
  // What was only reworded is not lost.
  const fitting = history.deletedPassages.filter(
    ({ replaced, author, file }) =>
      !replaced && isFitting({ authors: [author], files: [file] }, filter)
  )
  if (fitting.length === 0) {
    const isAll = filter.person === null && filter.file === null
    return <Quiet>{isAll ? text.noDeleted : text.noDeletedFits}</Quiet>
  }
  return fitting.map((passage) => (
    <DeletedRow
      key={passage.id}
      passage={passage}
      isCurrent={current === `deleted:${passage.id}`}
      goTo={goTo}
    />
  ))
}

function DeletedRow({
  passage,
  isCurrent,
  goTo,
}: {
  passage: DeletedPassage
  isCurrent: boolean
  goTo: GoTo
}) {
  const { text, now, timeline, history } = useHistory()
  const { at, author, path, wholeFile } = passage
  return (
    <TextRow
      isCurrent={isCurrent}
      detail={
        <>
          <Authors authors={[author]} isNamed />
          <span className="truncate">
            {text.deletedAt(new Date(at), now)}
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
      {passage.text.trim().slice(0, 220)}
    </TextRow>
  )
}

/** How one passage was worded over time. */
function Passage({
  wordings,
  current,
  goTo,
}: {
  wordings: readonly Wording[]
  current: RowKey | null
  goTo: GoTo
}) {
  const { text, now, names, timeline, history } = useHistory()
  return (
    <>
      {wordings.map(({ sitting: moment, change, at, authors, ...wording }) => {
        const key = wordingRow(moment)
        const sitting = timeline.sittingAt(moment)
        const day = text.day(new Date(at), now)
        const when = wording.isFirst ? `${text.wroteThis}, ${day}` : day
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
                  {names.isShown ? when : text.capital(when)}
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
          <IconButton label={text.filter}>
            <ListFilterIcon />
          </IconButton>
        }
      />
      <DropdownMenuContent
        align="end"
        className="max-h-[min(var(--available-height),28rem)] w-60"
      >
        {names.isShown && (
          <>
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
            <DropdownMenuSeparator />
          </>
        )}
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
    <div className="flex shrink-0 flex-wrap gap-1 px-2 pt-0.5 pb-2">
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
