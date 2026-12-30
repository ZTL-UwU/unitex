import type { Comparison, Moment } from "@unitex/history"
import type { FileId } from "@unitex/project-model"
import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import { Separator } from "@unitex/ui/components/separator"
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
} from "lucide-react"
import { Fragment, useRef, useState } from "react"

import { IconButton } from "../icon-button.tsx"
import { Segmented } from "../segmented.tsx"
import { DayPopover } from "./day-picker.tsx"
import { useHistory } from "./history-context.ts"
import { orderedRange } from "./moments.ts"
import type { HistoryRange } from "./types.ts"

export type PanelView = "source" | "both" | "pages"

/** Above the comparison: from when to when, which files, and which change. */
export function ToolBar({
  range,
  onRangeChange,
  comparison,
  index,
  onStep,
  onChooseFile,
  isFull,
  onFullChange,
  view,
  onViewChange,
}: {
  range: HistoryRange
  onRangeChange: (range: HistoryRange) => void
  comparison: Comparison | null
  /** Of the chosen change, or -1. */
  index: number
  onStep: (by: 1 | -1) => void
  onChooseFile: (file: FileId) => void
  isFull: boolean
  onFullChange: (isFull: boolean) => void
  /** Null if there are no pages to switch to. */
  view: PanelView | null
  onViewChange: (view: PanelView) => void
}) {
  const { text, history } = useHistory()
  const files = comparison?.files ?? []
  const count = files.reduce((sum, { changes }) => sum + changes.length, 0)
  const { latest } = history
  return (
    <div
      data-region
      tabIndex={-1}
      role="toolbar"
      aria-label={text.tools}
      className="flex h-[37px] shrink-0 items-center gap-1 border-b pr-1.5 pl-1 outline-none"
    >
      <MomentMenu
        side="from"
        range={range}
        onChoose={(from) => {
          const { to } = range
          // A later one than the end is compared with now.
          const isBefore = to !== null && from !== null && from < to
          onRangeChange({ from: from ?? latest, to: isBefore ? to : null })
        }}
      />
      <ArrowRightIcon
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
      />
      <MomentMenu
        side="to"
        range={range}
        onChoose={(to) => onRangeChange(orderedRange(range.from, to, latest))}
      />
      <Separator
        orientation="vertical"
        className="mx-1 h-4 data-vertical:self-center"
      />
      {files.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="ghost" size="sm" className="px-2" />}
          >
            {text.files(files.length)}
            <ChevronDownIcon className="size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-auto max-w-80 min-w-52">
            <DropdownMenuGroup>
              {files.map(({ id, path, status, changes }) => (
                <DropdownMenuItem
                  key={id}
                  title={path}
                  onClick={() => onChooseFile(id)}
                >
                  <span className="mr-auto truncate">{path}</span>
                  <span className="pl-3 text-xs text-muted-foreground">
                    {status === "new"
                      ? text.newFile
                      : status === "deleted"
                        ? text.fileGone
                        : changes.length}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={isFull}
              onCheckedChange={onFullChange}
              closeOnClick
            >
              {text.showUnchanged}
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span className="px-2 text-sm whitespace-nowrap text-muted-foreground">
          {comparison ? text.noChanges : text.comparing}
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center">
        {count > 0 && (
          <>
            <IconButton
              label={text.previousChange}
              hint="K"
              onClick={() => onStep(-1)}
            >
              <ChevronUpIcon />
            </IconButton>
            <span className="min-w-14 text-center text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {index < 0
                ? text.changeCount(count)
                : text.countOf(index + 1, count)}
            </span>
            <IconButton
              label={text.nextChange}
              hint="J"
              onClick={() => onStep(1)}
            >
              <ChevronDownIcon />
            </IconButton>
          </>
        )}
        {view && (
          <Segmented
            aria-label={text.show}
            segments={[
              { value: "source", label: text.source },
              { value: "both", label: text.both },
              { value: "pages", label: text.pages },
            ]}
            value={view}
            onChange={onViewChange}
            className="ml-1.5 h-7"
          />
        )}
      </span>
    </div>
  )
}

type Choice = {
  label: string
  detail?: string
  moment: Moment | null
}

/** One end of the comparison. */
function MomentMenu({
  side,
  range,
  onChoose,
}: {
  side: "from" | "to"
  range: HistoryRange
  onChoose: (moment: Moment | null) => void
}) {
  const { text, history, timeline, canEdit, now } = useHistory()
  const button = useRef<HTMLButtonElement>(null)
  const [isPicking, setPicking] = useState(false)
  const current = range[side]
  const only = timeline.onlySitting(range)
  const name =
    side === "from" && only && !timeline.versionAt(range.from)
      ? text.justBefore
      : timeline.nameOf(current)

  const day = (time: number) => text.capital(text.day(new Date(time), now))
  const versions = history.versions
    .toSorted((a, b) => b.seq - a.seq)
    .map(({ name, seq, createdAt }): Choice => ({
      label: name,
      detail: day(timeline.timeOf(seq) ?? createdAt),
      moment: seq,
    }))
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const weekAgo = now.getTime() - 7 * 24 * 60 * 60_000
  const { lastVisit, sittings } = history
  const groups: Choice[][] =
    side === "to"
      ? [[{ label: text.now, moment: null }], versions]
      : [
          lastVisit && canEdit
            ? [
                {
                  label: text.yourLastVisit,
                  detail: text.capital(text.when(new Date(lastVisit.at), now)),
                  moment: lastVisit.seq,
                },
              ]
            : [],
          versions,
          canEdit
            ? [
                {
                  label: text.startOfToday,
                  moment: timeline.before(midnight.getTime()),
                },
                {
                  label: text.aWeekAgo,
                  detail: day(weekAgo),
                  moment: timeline.before(weekAgo),
                },
                {
                  label: text.beginning,
                  detail: sittings[0] && day(sittings[0].start),
                  moment: history.earliest,
                },
              ]
            : [],
        ]
  const shown = groups.filter((group) => group.length > 0)
  // Several can be the same moment, but only one has the mark.
  const chosen = shown.flat().find(({ moment }) => moment === current)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={button}
              variant="ghost"
              size="sm"
              aria-label={`${side === "from" ? text.from : text.to}: ${name}`}
              className="max-w-48 min-w-0 shrink px-2"
            />
          }
        >
          <span className="truncate">{name}</span>
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-auto max-w-80 min-w-56">
          {shown.map((group, index) => (
            <Fragment key={index}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuGroup>
                {group.map((choice, index) => (
                  <DropdownMenuItem
                    // Two versions can have the same name.
                    key={index}
                    aria-current={choice === chosen}
                    onClick={() => onChoose(choice.moment)}
                  >
                    <span className="mr-auto truncate">{choice.label}</span>
                    {choice.detail && (
                      <span className="pl-3 text-xs text-muted-foreground">
                        {choice.detail}
                      </span>
                    )}
                    {choice === chosen && <CheckIcon />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </Fragment>
          ))}
          {canEdit && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setPicking(true)}>
                {text.anotherDay}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <DayPopover
        open={isPicking}
        anchor={button}
        onClose={() => setPicking(false)}
        onChoose={(day) => {
          const time = day.getTime()
          if (side === "from") return onChoose(timeline.before(time))
          const next = new Date(
            day.getFullYear(),
            day.getMonth(),
            day.getDate() + 1
          ).getTime()
          onChoose(sittings.findLast(({ start }) => start < next)?.to ?? null)
        }}
      />
    </>
  )
}
