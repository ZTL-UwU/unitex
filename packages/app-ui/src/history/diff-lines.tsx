import type { Change, ChangeKind, DiffRow } from "@unitex/history"
import { cursorColor } from "@unitex/ui/lib/cursor-colors"
import { cn } from "@unitex/ui/lib/utils"
import { memo, useRef } from "react"

import { useHistory } from "./history-context.ts"
import { useIsNear } from "./near.ts"
import { hasMarks, stretches, wholeText } from "./rows.ts"
import type { ColouredPiece } from "./types.ts"

/** The colours of a line, or nothing while they are not there. */
export type ColourOf = (row: DiffRow) => readonly ColouredPiece[] | undefined

/** Both ways to draw lines need the same, so that they are equally high. */
const lineText =
  "font-mono text-[13px] leading-[21px] whitespace-pre-wrap wrap-anywhere pr-3 pl-[58px] in-data-phone:pr-2 in-data-phone:pl-[34px]"

const signs: Partial<Record<ChangeKind, string>> = {
  reworded: "±",
  "moved-here": "↕",
  "moved-away": "↕",
  reflowed: "↵",
}
function signOf(row: DiffRow, change: Change | undefined) {
  if (row.kind === "same") return ""
  const own = change && signs[change.kind]
  if (row.kind === "mixed" || own === "↕" || own === "↵")
    return own ?? (change?.kind === "removed" ? "−" : "+")
  return row.kind === "removed" ? "−" : "+"
}

/**
 * Some lines, one below the other. Far away from what is in view they are only
 * one piece of text, as high as the lines will be. So thousands of them cost
 * little, and the browser's search and screen readers still find them all.
 */
export const DiffLines = memo(function DiffLines({
  rows,
  start,
  end,
  changes,
  active,
  isWanted,
  colourOf,
}: {
  rows: readonly DiffRow[]
  start: number
  end: number
  changes: ReadonlyMap<string, Change>
  /** Only if one of these lines belongs to it. */
  active: string | null
  /** They are about to be scrolled to, so they are drawn at once. */
  isWanted: boolean
  colourOf: ColourOf
}) {
  const box = useRef<HTMLDivElement>(null)
  const isNear = useIsNear(box) || isWanted
  const lines = rows.slice(start, end)
  return (
    <div
      ref={box}
      data-lines={lines.filter(({ line }) => line !== null).length}
      data-from={lines.find(({ line }) => line !== null)?.line ?? undefined}
      className={isNear ? undefined : lineText}
    >
      {isNear
        ? lines.map((row, index) => (
            <Line
              key={start + index}
              index={start + index}
              row={row}
              change={row.change ? changes.get(row.change) : undefined}
              isActive={row.change !== null && row.change === active}
              colours={colourOf(row)}
            />
          ))
        : // The last line break ends the last line and adds none.
          lines.map((row) => `${wholeText(row)}\n`).join("")}
    </div>
  )
})

const Line = memo(function Line({
  index,
  row,
  change,
  isActive,
  colours,
}: {
  index: number
  row: DiffRow
  change: Change | undefined
  isActive: boolean
  colours: readonly ColouredPiece[] | undefined
}) {
  const { names } = useHistory()
  const isMoved = change?.kind === "moved-here" || change?.kind === "moved-away"
  const isMarked = hasMarks(row) && !isMoved
  const authors = change && names.isShown ? names.people(change.authors) : []
  const pieces = stretches(row, colours)
  return (
    <div
      data-index={index}
      data-line={row.line ?? undefined}
      data-change={row.change ?? undefined}
      // Not text, so that copying leaves it out.
      data-number={row.line ?? ""}
      data-sign={signOf(row, change)}
      className={cn(
        lineText,
        "relative min-h-[21px] before:absolute before:left-0 before:w-[34px] before:text-right before:text-muted-foreground before:content-[attr(data-number)] after:absolute after:top-0 after:left-[46px] after:text-muted-foreground after:content-[attr(data-sign)] in-data-phone:before:content-none in-data-phone:after:left-5",
        row.change && "cursor-pointer",
        row.kind === "mixed" || (isMoved && row.kind !== "same")
          ? "bg-muted/50"
          : row.kind === "added"
            ? "bg-inserted-line"
            : row.kind === "removed" && "bg-removed-line",
        isActive &&
          "shadow-[inset_0_0_0_100vmax_color-mix(in_oklab,var(--foreground)_4%,transparent)]"
      )}
    >
      {authors.length > 0 && (
        <span
          aria-hidden
          className="absolute inset-y-0 left-[39px] flex w-[3px] flex-col in-data-phone:left-3"
        >
          {authors.slice(0, 2).map(({ id, color }) => (
            <span
              key={id}
              className="flex-1"
              style={{ backgroundColor: cursorColor(color) }}
            />
          ))}
        </span>
      )}
      {pieces.map(({ text, state, color, isBold, isItalic }, index) => {
        const Piece =
          state === "added" ? "ins" : state === "removed" ? "del" : "span"
        if (Piece === "span" && !color && !isBold && !isItalic) return text
        return (
          <Piece
            key={index}
            className={cn(
              isBold && "font-bold",
              isItalic && "italic",
              state !== "same" &&
                (!isMarked
                  ? "no-underline"
                  : state === "added"
                    ? "mark-inserted"
                    : "mark-removed")
            )}
            style={color ? { color } : undefined}
          >
            {text}
          </Piece>
        )
      })}
    </div>
  )
})
