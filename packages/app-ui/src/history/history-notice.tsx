import { Button } from "@unitex/ui/components/button"
import { cursorColor } from "@unitex/ui/lib/cursor-colors"

import { XIcon } from "lucide-react"
import { IconButton } from "../icon-button.tsx"
import { useText } from "../text.ts"
import { useNow } from "../use-now.ts"
import { shortNames } from "./moments.ts"
import { useHistoryText } from "./text.ts"
import type { HistoryPerson } from "./types.ts"

/**
 * Says in the editor who changed the project since the last visit, and opens
 * the history. Nothing if nobody did.
 *
 * - `button`: for the `status` of the `TopBar`.
 * - `bar`: a row of its own below it, for phones.
 */
export function HistoryNotice({
  layout = "button",
  people,
  since,
  onOpen,
  onDismiss,
}: {
  layout?: "button" | "bar"
  /** The others who changed something. */
  people: readonly HistoryPerson[]
  /** The end of the last visit. */
  since: Date
  onDismiss?: () => void
  onOpen: () => void
}) {
  const common = useText()
  const dismiss = onDismiss && (
    <IconButton label={common.close} onClick={onDismiss}>
      <XIcon />
    </IconButton>
  )
  const text = useHistoryText()
  const now = useNow()
  if (people.length === 0) return null
  const sentence = text.changedSince(
    people.map(
      people.length > 2 ? shortNames(people) : ({ name }) => name.trim()
    ),
    since,
    now
  )
  const dots = (
    <span aria-hidden className="flex shrink-0 gap-0.5">
      {people.slice(0, 3).map(({ id, color }) => (
        <span
          key={id}
          className="size-2 rounded-full"
          style={{ backgroundColor: cursorColor(color) }}
        />
      ))}
    </span>
  )
  if (layout === "bar") {
    return (
      <div className="flex shrink-0 items-center gap-2.5 border-t bg-background py-1.5 pr-2 pl-3.5 text-sm">
        {dots}
        <span className="min-w-0 flex-1">{sentence}</span>
        <Button variant="outline" size="sm" onClick={onOpen}>
          {text.showChanges}
        </Button>
        {dismiss}
      </div>
    )
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        title={sentence}
        className="max-w-72 min-w-0 gap-2"
        onClick={onOpen}
      >
        {dots}
        <span className="truncate">{sentence}</span>
      </Button>
      {dismiss}
    </>
  )
}
